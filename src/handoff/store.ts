// The stored handoffs. Every version is a row of its own, and the newest one is the current handoff.
import { INVISIBLE, now, utf8 } from "../core/encoding.ts";
import { authenticateGrant, changeSettings, commit, event, isIn, lock, logInvalid, read, recordUse, Refused, retry, subjectsOf, unlock } from "../core/index.ts";
import { MAIN_HANDOFF, type Env, type HandoffLimits, type Settings } from "../core/types.ts";

/** What the owner can choose, and what applies until then. */
export const CHOICES: Record<keyof HandoffLimits, readonly number[]> = { count: [10, 50, 200], versions: [10, 50, 200], days: [30, 90, 365, 0], size: [64, 256, 512] };
const DEFAULTS: HandoffLimits = { count: 50, versions: 50, days: 365, size: 256 };
export const limitsOf = (settings: Settings): HandoffLimits => ({ ...DEFAULTS, ...settings.handoff });

/** For all of them together. The free plan allows 500 MB for a database, and signing needs it as well. */
const SPACE = 200 * 1024 * 1024;
const DAY = 86400;

export type Version = { repositoryId: number; name: string; version: number; repository: string; client: string; paired: boolean; savedAt: number };
type Row = Version & { usedAt: number; size: number; iv: string; body: string };

const FACTS = "repository_id AS repositoryId, name, version, repository, client, paired = 1 AS paired, saved_at AS savedAt";
const about = ({ repositoryId, name, version, repository, client, paired, savedAt }: Version) =>
  ["agentkeystay/handoff/v1", repositoryId, version, repository, client, savedAt, ...(name === MAIN_HANDOFF && paired ? [] : [name]), ...(paired ? [] : [false])];

/** One version, or the current one. */
const load = (env: Env, repositoryId: number, name: string, version?: number) =>
  env.DB.prepare(`SELECT ${FACTS}, used_at AS usedAt, size, iv, body FROM handoffs WHERE repository_id = ?1 AND name = ?2 AND version = ifnull(?3, version) ORDER BY version DESC LIMIT 1`)
    .bind(repositoryId, name, version ?? null).first<Row>();

const versions = async (env: Env, repositoryId: number, name: string): Promise<Version[]> =>
  (await env.DB.prepare(`SELECT ${FACTS} FROM handoffs WHERE repository_id = ? AND name = ? ORDER BY version DESC`).bind(repositoryId, name).all<Version>()).results;

/** The current versions, the latest first. SQLite takes the other columns from the row with the highest version. */
const current = async (env: Env, repositoryId?: number): Promise<Version[]> =>
  (await env.DB.prepare(`SELECT ${FACTS.replace("version", "max(version) AS version")} FROM handoffs ${repositoryId === undefined ? "" : "WHERE repository_id = ?"} GROUP BY repository_id, name ORDER BY saved_at DESC, name`)
    .bind(...(repositoryId === undefined ? [] : [repositoryId])).all<Version>()).results;

/** Names work in every shell, and most names of branches can be used as well. */
function readName(value: unknown): string {
  if (value === undefined || value === null) return MAIN_HANDOFF;
  const name = typeof value === "string" ? value.normalize("NFC") : "";
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N}._/+#@-]{0,63}$/u.test(name) || name.replace(INVISIBLE, "") !== name) throw new Refused(400, "handoff_bad_name");
  return name;
}

async function open(env: Env, row: Row): Promise<string | null> {
  const text = await unlock(env, about(row), row);
  if (text === null) await logInvalid(env, "handoff", `${row.repositoryId}.${row.name}.${row.version}`);
  return text;
}

/** The grant behind the token, and the repository that it may be used for. */
async function authorize(env: Env, token: string | null, repository: unknown) {
  const grant = await authenticateGrant(env, token);
  const subject = subjectsOf(grant.value).find((one) => isIn(one, repository));
  if (!subject) throw new Refused(403, "target_mismatch");
  if (!subject.permissions.includes("handoff")) throw new Refused(403, "not_permitted");
  return { grant, subject };
}

const readVersion = (value: string | null): number | undefined => {
  if (value === null) return undefined;
  if (!/^[1-9]\d{0,8}$/.test(value)) throw new Refused(400, "invalid_input");
  return Number(value);
};

const facts = ({ version, client, paired, savedAt }: Version) => ({ version, client, paired: !!paired, savedAt });

/** For an agent. Version 0 means that there is none yet. The other handoffs are listed, so that none is overlooked. */
export async function readHandoff(env: Env, token: string | null, query: URLSearchParams) {
  const { subject: { repositoryId } } = await authorize(env, token, query.get("repository"));
  const [name, asked] = [readName(query.get("name")), readVersion(query.get("version"))];
  const [row, all, found] = await Promise.all([load(env, repositoryId, name, asked), versions(env, repositoryId, name), current(env, repositoryId)]);
  if (!row && asked) throw new Refused(404, "handoff_no_version");
  const others = found.filter((one) => one.name !== name).map((one) => ({ name: one.name, ...facts(one) }));
  if (!row) return { name, version: 0, versions: [], others };
  const text = await open(env, row);
  if (text === null) throw new Refused(409, "handoff_unreadable");
  // Reading counts as use. Once a day is enough.
  if (row.usedAt <= now() - DAY) await env.DB.prepare("UPDATE handoffs SET used_at = ? WHERE repository_id = ? AND name = ? AND version = ?").bind(now(), repositoryId, name, row.version).run();
  return { name, ...facts(row), text, others, versions: all.map(facts) };
}

// Forms that are certain to be a credential. Agents are told not to save any, and this catches a slip.
const secret = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[oprsu]_[A-Za-z0-9]{36}|github_pat_\w{50}|glpat-[\w-]{20}|npm_[A-Za-z0-9]{36}|aks_[\w-]{43}|sk-[\w-]{32}|xox[abeoprs]-[\w-]{20}|AKIA[A-Z0-9]{16}|AIza[\w-]{35})/;

function readText(value: unknown): string {
  if (typeof value !== "string" || !value.isWellFormed()) throw new Refused(400, "handoff_not_text");
  const text = value.replace(/\r\n?/g, "\n");
  if (/[^\P{Cc}\n\t]/u.test(text)) throw new Refused(400, "handoff_not_text");
  // An agent can read what the owner does not see on the page. Emoji and some scripts need a few of these characters.
  const hidden = /(?![\u061c\u200c-\u200f\ufe0e\ufe0f])\p{Default_Ignorable_Code_Point}|[\ufff9-\ufffb]/u.exec(text)?.[0];
  if (hidden) throw new Refused(400, "handoff_hidden", "U+" + hidden.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0"));
  if (!text.trim()) throw new Refused(400, "handoff_empty");
  if (secret.test(text)) throw new Refused(400, "handoff_secret");
  return text;
}

/**
 * Adds a version. `base` is the one that the agent has read: if there is a newer one, the agent has to read
 * that first. The same text again gives the first answer again.
 */
export async function saveHandoff(env: Env, token: string | null, input: Record<string, unknown>): Promise<{ name: string; version: number }> {
  const [name, text] = [readName(input.name), readText(input.text)];
  const size = utf8(text).length;
  return retry(async () => {
    const { grant, subject } = await authorize(env, token, input.repository);
    const { repositoryId, repository } = subject;
    const settings = await read<Settings>(env, "settings", "main");
    const limits = limitsOf(settings!.value);
    if (size > limits.size * 1024) throw new Refused(413, "handoff_too_large", `${limits.size} KB`);
    const last = await load(env, repositoryId, name);
    if (last?.size === size && (await open(env, last)) === text) return { name, version: last.version };
    if (last && last.version !== input.base) throw new Refused(409, "handoff_changed");
    const others = await env.DB.prepare(`SELECT count(*) FILTER (WHERE repository_id = ?1) AS here, ifnull(sum(size), 0) AS used FROM
      (SELECT repository_id, size, max(version) FROM handoffs WHERE repository_id <> ?1 OR name <> ?2 GROUP BY repository_id, name)`).bind(repositoryId, name).first<{ here: number; used: number }>();
    if (!last && others!.here >= limits.count) throw new Refused(409, "handoff_too_many", String(limits.count));
    if (others!.used + size > SPACE) throw new Refused(409, "handoff_no_space");

    const next: Version = { repositoryId, name, version: (last?.version ?? 0) + 1, repository, client: grant.value.client, paired: grant.value.deviceId !== null, savedAt: now() };
    const { iv, body } = await lock(env, about(next), text);
    const changes = [
      // Two agents that save at the same time get the same number, and only one of them can use it.
      env.DB.prepare("INSERT INTO handoffs (repository_id, name, version, repository, client, saved_at, used_at, size, iv, body, paired) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, ?8, ?9, ?10)")
        .bind(repositoryId, name, next.version, repository, next.client, next.savedAt, size, iv, body, Number(next.paired)),
      env.DB.prepare("DELETE FROM handoffs WHERE repository_id = ? AND name = ? AND version <= ?").bind(repositoryId, name, next.version - limits.versions),
      // The current versions stay and count first. What is left is for the others, and the oldest of them go.
      env.DB.prepare(`DELETE FROM handoffs WHERE (repository_id, name, version) IN (SELECT repository_id, name, version FROM
        (SELECT *, sum(size) OVER (ORDER BY version = newest DESC, saved_at DESC, version DESC) AS total FROM
          (SELECT repository_id, name, version, saved_at, size, max(version) OVER (PARTITION BY repository_id, name) AS newest FROM handoffs))
        WHERE version < newest AND total > ?)`).bind(SPACE),
    ];
    return (await recordUse(env, grant, "handoff.saved", { repository, branch: "", handoff: name }, changes)) ? { name, version: next.version } : null;
  });
}

/** Deletes what the owner does not want to keep any longer. Run this on a schedule. */
export async function tidy(env: Env): Promise<void> {
  const settings = await read<Settings>(env, "settings", "main");
  if (!settings) return; // The defaults could be shorter than what the owner chose.
  const { versions, days } = limitsOf(settings.value);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM handoffs WHERE version <= (SELECT max(version) FROM handoffs AS other WHERE other.repository_id = handoffs.repository_id AND other.name = handoffs.name) - ?").bind(versions),
    env.DB.prepare("DELETE FROM handoffs WHERE ?1 > 0 AND (repository_id, name) IN (SELECT repository_id, name FROM handoffs GROUP BY repository_id, name HAVING max(used_at) <= ?2 - ?1 * 86400)").bind(days, now()),
  ]);
}

/** All handoffs for the owner, by repository. The main one of each comes first, then the latest. */
export async function listHandoffs(env: Env): Promise<Version[]> {
  const repositories = new Map<number, Version[]>();
  for (const one of await current(env)) repositories.set(one.repositoryId, [...(repositories.get(one.repositoryId) ?? []), one]);
  // A repository that got another name is shown with the latest one.
  return [...repositories.values()].flatMap((all) => all.map((one) => ({ ...one, repository: all[0]!.repository }))
    .sort((a, b) => Number(b.name === MAIN_HANDOFF) - Number(a.name === MAIN_HANDOFF)));
}

/** One version with its text, for the owner. The text is null when it cannot be opened. */
export async function showHandoff(env: Env, repositoryId: number, name: string, version?: number): Promise<{ shown: Version; text: string | null; versions: Version[] } | null> {
  const [row, all] = await Promise.all([load(env, repositoryId, name, version), versions(env, repositoryId, name)]);
  return row && { shown: row, text: await open(env, row), versions: all };
}

/**
 * Deletes a handoff, or one earlier version of it. The current version cannot go alone: its number would be
 * used again, and an agent that has read it could overwrite a text it does not know.
 */
export async function removeHandoff(env: Env, { repository: id, name: given, version }: Record<string, unknown>): Promise<void> {
  const name = readName(given);
  const last = Number.isSafeInteger(id) ? await load(env, id as number, name) : null;
  const one = version !== undefined;
  const found = last && one ? Number.isSafeInteger(version) && (version as number) < last.version && (await load(env, last.repositoryId, name, version as number)) : last;
  if (!last || !found) throw new Refused(404, "not_found");
  await commit(env, [
    [env.DB.prepare("DELETE FROM handoffs WHERE repository_id = ?1 AND name = ?2 AND version = ifnull(?3, version)").bind(last.repositoryId, name, one ? found.version : null)],
    event(env, "handoff.removed", { repository: last.repository, handoff: name, ...(one && { version: found.version }) }),
  ]);
}

export async function changeLimit(env: Env, { name, value }: Record<string, unknown>): Promise<void> {
  if (typeof name !== "string" || !Object.hasOwn(CHOICES, name) || !CHOICES[name as keyof HandoffLimits].includes(value as number)) throw new Refused(400, "invalid_setting");
  await changeSettings(env, ({ handoff }) => ({ handoff: { ...handoff, [name]: value } }));
}
