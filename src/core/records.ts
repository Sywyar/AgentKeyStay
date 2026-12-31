import { canonical, decode, encode, equal, now, utf8 } from "./encoding.ts";
import { Refused } from "./errors.ts";
import { logInvalid } from "./events.ts";
import type { Env } from "./types.ts";

export type Kind = "request" | "grant" | "pairing" | "device" | "passkey" | "rules" | "settings" | "push" | "intent" | "session" | "invite" | "connection" | "signature" | "app";

type Row = { kind: Kind; id: string; version: number; lookup: string | null; expires_at: number | null; body: string; mac: string };

/** A stored record that passed authentication. */
export type Sealed<T> = {
  kind: Kind;
  id: string;
  version: number;
  lookup: string | null;
  expiresAt: number | null;
  mac: string;
  value: T;
};

/** A stored row that failed it. Only its place is known. */
export type Broken = { broken: true; mac: string };

export type Statements = D1PreparedStatement[];

let cached: { secret: string; key: CryptoKey } | undefined;

/** HMAC with the record key. Also derives stable values that need no storage. */
export async function keyed(env: Env, text: string): Promise<Uint8Array> {
  if (cached?.secret !== env.RECORD_KEY) {
    const raw = decode(env.RECORD_KEY);
    if (raw?.length !== 32) throw new Error("RECORD_KEY must be 32 bytes in base64url");
    const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    cached = { secret: env.RECORD_KEY, key };
  }
  return new Uint8Array(await crypto.subtle.sign("HMAC", cached.key, utf8(text)));
}

async function mac(env: Env, row: Omit<Row, "mac">): Promise<string> {
  const { kind, id, version, lookup, expires_at, body } = row;
  return encode(await keyed(env, JSON.stringify(["agentkeystay/record/v1", kind, id, version, lookup, expires_at, body])));
}

async function unseal<T>(env: Env, row: Row): Promise<Sealed<T> | Broken> {
  if (!equal(await mac(env, row), row.mac)) return { broken: true, mac: row.mac };
  const { kind, id, version, lookup, expires_at: expiresAt } = row;
  return { kind, id, version, lookup, expiresAt, mac: row.mac, value: JSON.parse(row.body) as T };
}

/** Reads a record and tells an invalid one from a missing one. Most callers want `read`. */
export async function open<T>(env: Env, kind: Kind, id: string): Promise<Sealed<T> | Broken | null> {
  const row = await env.DB.prepare("SELECT * FROM records WHERE kind = ? AND id = ?").bind(kind, id).first<Row>();
  if (!row) return null;
  const record = await unseal<T>(env, row);
  if ("broken" in record) await logInvalid(env, kind, id);
  return record;
}

export async function read<T>(env: Env, kind: Kind, id: string): Promise<Sealed<T> | null> {
  const record = await open<T>(env, kind, id);
  return record && "broken" in record ? null : record;
}

/** Finds a record by its token digest. */
export async function find<T>(env: Env, kind: Kind, lookup: string): Promise<Sealed<T> | null> {
  const row = await env.DB.prepare("SELECT * FROM records WHERE kind = ? AND lookup = ?").bind(kind, lookup).first<Row>();
  if (!row) return null;
  const record = await unseal<T>(env, row);
  if (!("broken" in record)) return record;
  await logInvalid(env, kind, row.id);
  return null;
}

/** All valid records of a kind that have not expired. */
export async function list<T>(env: Env, kind: Kind): Promise<Sealed<T>[]> {
  const { results } = await env.DB.prepare("SELECT * FROM records WHERE kind = ? AND (expires_at IS NULL OR expires_at > ?)")
    .bind(kind, now()).all<Row>();
  const records = await Promise.all(results.map((row) => unseal<T>(env, row)));
  const invalid = results.filter((_, i) => "broken" in records[i]!);
  // Someone who can fill the table must not be able to make each read write much.
  for (const row of invalid.slice(0, 5)) await logInvalid(env, kind, row.id);
  return records.filter((record): record is Sealed<T> => !("broken" in record));
}

/** Makes `commit` fail and roll back when the condition is true: the NULLs violate the table's constraints. */
export function failIf(env: Env, condition: string, ...values: unknown[]): Statements {
  return [env.DB.prepare("INSERT INTO events (at, kind, detail) SELECT NULL, NULL, NULL WHERE " + condition).bind(...values)];
}

/** Makes `commit` fail unless the record is still exactly the one that was read. */
export function unchanged(env: Env, record: Sealed<unknown>): Statements {
  return failIf(env, "NOT EXISTS (SELECT 1 FROM records WHERE kind = ? AND id = ? AND version = ? AND mac = ?)",
    record.kind, record.id, record.version, record.mac);
}

export async function insert(
  env: Env, kind: Kind, id: string, value: unknown, options: { lookup?: string; expiresAt?: number } = {},
): Promise<Statements> {
  const row = { kind, id, version: 1, lookup: options.lookup ?? null, expires_at: options.expiresAt ?? null, body: canonical(value) };
  return [env.DB.prepare("INSERT INTO records (kind, id, version, lookup, expires_at, body, mac) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(kind, id, row.version, row.lookup, row.expires_at, row.body, await mac(env, row))];
}

export async function update(env: Env, record: Sealed<unknown>, value: unknown): Promise<Statements> {
  const { kind, id, lookup, expiresAt: expires_at } = record;
  const row = { kind, id, version: record.version + 1, lookup, expires_at, body: canonical(value) };
  return [...unchanged(env, record), env.DB.prepare("UPDATE records SET version = ?, body = ?, mac = ? WHERE kind = ? AND id = ?")
    .bind(row.version, row.body, await mac(env, row), kind, id)];
}

export function remove(env: Env, record: Sealed<unknown>): Statements {
  return [...unchanged(env, record), env.DB.prepare("DELETE FROM records WHERE kind = ? AND id = ?").bind(record.kind, record.id)];
}

/** Stores a value over whatever `open` returned, including a row that failed authentication. */
export async function store(env: Env, kind: Kind, id: string, found: Sealed<unknown> | Broken | null, value: unknown): Promise<Statements> {
  if (found && !("broken" in found)) return update(env, found, value);
  const added = await insert(env, kind, id, value);
  if (!found) return added;
  return [env.DB.prepare("DELETE FROM records WHERE kind = ? AND id = ? AND mac = ?").bind(kind, id, found.mac), ...added];
}

/** Applies all changes in one transaction, or none. False when a record changed or already exists. */
export async function commit(env: Env, changes: (Statements | Promise<Statements>)[]): Promise<boolean> {
  const statements = (await Promise.all(changes)).flat();
  try {
    await env.DB.batch(statements);
    return true;
  } catch (error) {
    if (error instanceof Error && /constraint failed/i.test(error.message)) return false;
    throw error;
  }
}

/** Repeats a read and commit that lost a race. The action returns null to try again. */
export async function retry<T>(action: () => Promise<T | null>): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const result = await action();
    if (result !== null) return result;
  }
  throw new Refused(409, "conflict");
}
