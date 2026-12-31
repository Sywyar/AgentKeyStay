import { canonical, now } from "./encoding.ts";
import type { Env, EventKind, LogEvent } from "./types.ts";

export function event(env: Env, kind: EventKind, detail: Record<string, string | number | boolean | undefined>): D1PreparedStatement[] {
  return [env.DB.prepare("INSERT INTO events (at, kind, detail) VALUES (?, ?, ?)").bind(now(), kind, canonical(detail))];
}

/** Names for one line of text. */
export const listed = (names: string[], most = 5) => names.slice(0, most).join(", ") + (names.length > most ? ` +${names.length - most}` : "");

let unreported = false;

/** True once after a new "record.invalid" entry, so that the owner can be alerted. */
export function takeInvalid(): boolean {
  const found = unreported;
  unreported = false;
  return found;
}

/** Logs a record that failed authentication, at most once an hour for each record. */
export async function logInvalid(env: Env, kind: string, id: string): Promise<void> {
  const { meta } = await env.DB.prepare(
    `INSERT INTO events (at, kind, detail) SELECT ?1, 'record.invalid', ?2 WHERE NOT EXISTS
     (SELECT 1 FROM events WHERE at > ?1 - 3600 AND kind = 'record.invalid' AND detail = ?2)`,
  ).bind(now(), canonical({ record: kind, id: id.slice(0, 100) })).run();
  if (meta.changes > 0) unreported = true;
}

export async function latestEvents(env: Env, count: number): Promise<LogEvent[]> {
  const { results } = await env.DB.prepare("SELECT id, at, kind, detail FROM events ORDER BY id DESC LIMIT ?")
    .bind(count).all<{ id: number; at: number; kind: EventKind; detail: string }>();
  return results.map((row) => ({ ...row, detail: facts(row.detail) }));
}

/** Whether the log still has an entry of this kind. */
export const isLogged = async (env: Env, kind: EventKind): Promise<boolean> =>
  (await env.DB.prepare("SELECT 1 FROM events WHERE kind = ? LIMIT 1").bind(kind).first()) !== null;

/** The log is not authenticated, so its content is checked before it reaches a page. */
function facts(text: string): LogEvent["detail"] {
  try {
    const entries = Object.entries(JSON.parse(text) as object).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v));
    return Object.fromEntries(entries);
  } catch {
    return {};
  }
}
