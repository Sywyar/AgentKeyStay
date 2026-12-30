import { commit, open, store } from "./records.ts";
import { RULES, type Action, type Env, type Mode, type Rules, type Subject } from "./types.ts";

export const isAction = (value: unknown): value is Action => typeof value === "string" && Object.hasOwn(RULES, value);

export const allows = (action: Action, mode: unknown): mode is Mode => RULES[action].choices.includes(mode as Mode);

export function modeOf(rules: Rules | null, action: Action): Mode {
  const mode = rules?.modes[action] ?? RULES[action].default;
  return allows(action, mode) ? mode : "ask";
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

/**
 * Applies the strictest of the rules. Keeps one record per repository, so that the owner can change it later.
 * An invalid record becomes "ask" everywhere: the default could be looser than what the owner chose.
 */
export async function decide(env: Env, subject: Subject, covered: Action[]): Promise<Mode> {
  const id = String(subject.repositoryId);
  const found = await open<Rules>(env, "rules", id);
  const valid = found && "value" in found ? found.value : null;
  const actions = Object.keys(RULES) as Action[];
  const modes = valid?.modes ?? (found ? Object.fromEntries(actions.map((a) => [a, "ask"])) : {});
  const rules: Rules = { id, repository: subject.repository, modes };
  // Losing a race here is harmless: another request stored the same thing.
  if (valid?.repository !== subject.repository) await commit(env, [store(env, "rules", id, found, rules)]);
  const chosen = covered.map((action) => modeOf(rules, action));
  return chosen.includes("never") ? "never" : chosen.includes("ask") ? "ask" : "auto";
}
