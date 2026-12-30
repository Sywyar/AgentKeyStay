import { Refused } from "./errors.ts";
import { commit, open, store, type Broken, type Sealed } from "./records.ts";
import { RULES, type Action, type Env, type Mode, type Modes, type RuleChange, type Rules, type Subject } from "./types.ts";

export const isAction = (value: unknown): value is Action => typeof value === "string" && Object.hasOwn(RULES, value);

export const allows = (action: Action, mode: unknown): mode is Mode => RULES[action].choices.includes(mode as Mode);

/** What was chosen for this repository only. */
export const ownModes = (rules: Rules, repositoryId: number | string): Modes =>
  Object.hasOwn(rules.repositories, repositoryId) ? rules.repositories[repositoryId]!.modes : {};

export function modeOf(rules: Rules, action: Action, repositoryId: number | string): Mode {
  const mode = ownModes(rules, repositoryId)[action] ?? rules.modes[action] ?? RULES[action].default;
  return allows(action, mode) ? mode : "ask";
}

/** An invalid record becomes "ask" everywhere: the default could be looser than what the owner chose. */
export async function loadRules(env: Env): Promise<{ found: Sealed<Rules> | Broken | null; rules: Rules }> {
  const found = await open<Rules>(env, "rules", "main");
  if (found && "value" in found) return { found, rules: found.value };
  const modes: Modes = found ? Object.fromEntries(Object.keys(RULES).map((action) => [action, "ask"])) : {};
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
  if (!chosen.length || !chosen.every(([action, mode]) => isAction(action) && allows(action, mode))) throw new Refused(400, "invalid_rule");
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
  const more = repositories.length - 5;
  const where: Record<string, string | boolean> = repositories === "all" ? { all: true } : { repository: repositories.slice(0, 5).map(({ name }) => name).join(", ") + (more > 0 ? ` +${more}` : "") };
  return modes ? Object.entries(modes).map(([action, mode]) => ({ ...where, action, mode })) : [{ ...where, mode: "follow" }];
}

/** An environment that is not paired never gets an action that a rule could make automatic. */
export const restrict = (action: Action, paired: boolean): Action =>
  !paired && RULES[action].choices.includes("auto") ? "temporary" : action;

/**
 * Every rule that a request falls under. A workflow change or a temporary environment does not get
 * around what the owner chose for the branch itself.
 */
export function covering(action: Action, subject: Pick<Subject, "defaultBranch">, paired: boolean): Action[] {
  const actions = new Set<Action>([action]);
  if (!paired) actions.add("temporary");
  if (action === "workflow" || action === "temporary") actions.add(subject.defaultBranch ? "default_branch" : "branch");
  return [...actions];
}

/** Applies the strictest of the rules. */
export async function decide(env: Env, subject: Subject, covered: Action[]): Promise<Mode> {
  const { found, rules } = await loadRules(env);
  const id = String(subject.repositoryId);
  const renamed = Object.hasOwn(rules.repositories, id) && rules.repositories[id]!.name !== subject.repository;
  if (renamed) rules.repositories[id] = { name: subject.repository, modes: ownModes(rules, id) };
  // Losing a race here is harmless: another request stored the same thing, or the owner has just changed the rules.
  if (renamed || (found && "broken" in found)) await commit(env, [store(env, "rules", "main", found, rules)]);
  const chosen = covered.map((action) => modeOf(rules, action, id));
  return chosen.includes("never") ? "never" : chosen.includes("ask") ? "ask" : "auto";
}
