import { Refused } from "./errors.ts";
import { listed } from "./events.ts";
import { commit, open, store, type Broken, type Sealed } from "./records.ts";
import { DEFAULTS, MODES, type Action, type Env, type Mode, type Modes, type RuleChange, type Rules, type Subject } from "./types.ts";

export const isAction = (value: unknown): value is Action => typeof value === "string" && Object.hasOwn(DEFAULTS, value);

const isMode = (value: unknown): value is Mode => MODES.includes(value as Mode);

/** What was chosen for this repository only. */
export const ownModes = (rules: Rules, repositoryId: number | string): Modes =>
  Object.hasOwn(rules.repositories, repositoryId) ? rules.repositories[repositoryId]!.modes : {};

export function modeOf(rules: Rules, action: Action, repositoryId: number | string): Mode {
  const mode = ownModes(rules, repositoryId)[action] ?? rules.modes[action] ?? DEFAULTS[action];
  return isMode(mode) ? mode : "ask";
}

/** An invalid record becomes "ask" everywhere: the default could be looser than what the owner chose. */
export async function loadRules(env: Env): Promise<{ found: Sealed<Rules> | Broken | null; rules: Rules }> {
  const found = await open<Rules>(env, "rules", "main");
  if (found && "value" in found) return { found, rules: found.value };
  const modes: Modes = found ? Object.fromEntries(Object.keys(DEFAULTS).map((action) => [action, "ask"])) : {};
  return { found, rules: { id: "main", modes, repositories: {} } };
}

const MAX_REPOSITORIES = 1000;

export function readRuleChange({ repositories, modes }: Record<string, unknown>): RuleChange {
  const named = (one: unknown): one is { id: string; name: string } => {
    const { id, name } = (one ?? {}) as Record<string, unknown>;
    return typeof id === "string" && /^\d{1,16}$/.test(id) && typeof name === "string" && /^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(name);
  };
  const all = repositories === "all";
  if (!all && !(Array.isArray(repositories) && repositories.length > 0 && repositories.length <= MAX_REPOSITORIES && repositories.every(named)))
    throw new Refused(400, "invalid_input");
  const some = all ? [] : repositories.map(({ id, name }: { id: string; name: string }) => ({ id, name }));
  if (modes === null && !all) return { repositories: some, modes };
  const chosen = Object.entries(typeof modes === "object" && modes !== null ? modes : {});
  if (!chosen.length || !chosen.every(([action, mode]) => isAction(action) && isMode(mode))) throw new Refused(400, "invalid_rule");
  return { repositories: all ? "all" : some, modes: Object.fromEntries(chosen) as Modes };
}

export function changeRules(rules: Rules, { repositories, modes }: RuleChange): Rules {
  if (repositories === "all") return { ...rules, modes: { ...rules.modes, ...modes } };
  const own = { ...rules.repositories };
  for (const { id, name } of repositories) {
    if (modes) own[id] = { name, modes: { ...ownModes(rules, id), ...modes } };
    else delete own[id];
  }
  return { ...rules, repositories: own };
}

/** One entry in the log for each rule, however many repositories it is for. */
export function describeRuleChange({ repositories, modes }: RuleChange): Record<string, string | boolean>[] {
  const where: Record<string, string | boolean> = repositories === "all" ? { all: true } : { repository: listed(repositories.map(({ name }) => name)) };
  return modes ? Object.entries(modes).map(([action, mode]) => ({ ...where, action, mode })) : [{ ...where, mode: "follow" }];
}

/** For branches, an environment that is not paired has a rule of its own. */
export const restrict = (action: Action, paired: boolean): Action =>
  !paired && (action === "branch" || action === "default_branch") ? "temporary" : action;

/**
 * Every rule that a request falls under. A workflow change or a temporary environment does not get
 * around what the owner chose for the branch itself.
 */
export function covering(action: Action, subject: Pick<Subject, "defaultBranch" | "permissions">, paired: boolean): Action[] {
  const actions = new Set<Action>([action]);
  if (!paired) actions.add("temporary");
  if (subject.permissions.includes("handoff")) actions.add("handoff");
  if (action === "workflow" || action === "temporary") actions.add(subject.defaultBranch ? "default_branch" : "branch");
  return [...actions];
}

/** Applies the strictest of the rules to everything that was asked for together. */
export async function decide(env: Env, asked: { subject: Subject; covered: Action[] }[]): Promise<"auto" | "ask"> {
  const { found, rules } = await loadRules(env);
  const renamed = asked.map(({ subject }) => subject)
    .filter(({ repositoryId: id, repository }) => Object.hasOwn(rules.repositories, id) && rules.repositories[id]!.name !== repository);
  for (const { repositoryId: id, repository: name } of renamed) rules.repositories[id] = { name, modes: ownModes(rules, id) };
  // Losing a race here is harmless: another request stored the same thing, or the owner has just changed the rules.
  if (renamed.length || (found && "broken" in found)) await commit(env, [store(env, "rules", "main", found, rules)]);
  let mode: "auto" | "ask" = "auto";
  for (const { subject, covered } of asked) {
    const chosen = covered.map((action) => modeOf(rules, action, subject.repositoryId));
    if (chosen.includes("never")) throw new Refused(403, "refused_by_rule", asked.length > 1 ? subject.repository : undefined);
    if (chosen.includes("ask")) mode = "ask";
  }
  return mode;
}
