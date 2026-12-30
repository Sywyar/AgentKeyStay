// Runs the test Worker in Miniflare and speaks to it like an agent, a browser or an attacker with database access.
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { authenticator, b64, sha256, type Authenticator, type Tweak } from "./authenticator.ts";

export const ORIGIN = "https://keys.example.com";
export const SETUP_CODE = randomBytes(24).toString("base64url");
const recordKey = randomBytes(32);

export type Row = { kind: string; id: string; version: number; lookup: string | null; expires_at: number | null; body: string; mac: string };
type Options = { method?: string; body?: unknown; token?: string; cookie?: string; origin?: string | null; type?: string; env?: Record<string, string> };
type Answer = { status: number; body: any; headers: Headers };

export const seconds = () => Math.floor(Date.now() / 1000);
export const newToken = () => "aks_" + randomBytes(32).toString("base64url");
export const digestOf = (token: string) => b64(sha256(token));

/** Independent of src/core/records.ts on purpose: it pins the stored format. */
export const macOf = (row: Omit<Row, "mac">, key = recordKey) =>
  createHmac("sha256", key)
    .update(JSON.stringify(["agentkeystay/record/v1", row.kind, row.id, row.version, row.lookup, row.expires_at, row.body]))
    .digest("base64url");

const sorted = (value: any): any =>
  Array.isArray(value) ? value.map(sorted)
    : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, sorted(value[k])])) : value;

export async function startSite() {
  const root = join(import.meta.dirname, "../../");
  const { outputFiles } = await build({
    entryPoints: [root + "test/helpers/worker.ts"], bundle: true, write: false, format: "esm", target: "es2022",
  });
  const mf = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1", port: 0, cf: false, modules: true, script: outputFiles[0]!.text, compatibilityDate: "2026-12-08", d1Databases: ["DB"],
    bindings: { ORIGIN, RECORD_KEY: b64(recordKey), SETUP_DIGEST: digestOf(SETUP_CODE), SETUP_EXPIRES: String(seconds() + 3600) },
    outboundService: async () => new Response(null, { status: 403 }),
  }));
  const db = await mf.getD1Database("DB");
  const sql = (await readFile(root + "migrations/0001.sql", "utf8")).replace(/^--.*$/gm, "");
  await db.batch(sql.split(";").filter((s) => s.trim()).map((s) => db.prepare(s)));

  async function call(path: string, options: Options = {}): Promise<Answer> {
    const headers: Record<string, string> = {};
    const method = options.method ?? (options.body === undefined ? "GET" : "POST");
    if (method === "POST") headers["Content-Type"] = options.type ?? "application/json";
    const origin = options.origin === undefined && path.startsWith("/api/") ? ORIGIN : options.origin;
    if (origin && method === "POST") headers.Origin = origin;
    if (options.token !== undefined) headers.Authorization = "Bearer " + options.token;
    if (options.cookie) headers.Cookie = options.cookie;
    if (options.env) headers["x-test-env"] = JSON.stringify(options.env);
    const body = options.body === undefined ? undefined : typeof options.body === "string" ? options.body : JSON.stringify(options.body);
    const response = await mf.dispatchFetch(ORIGIN + path, { method, headers, body });
    const text = await response.text();
    return { status: response.status, body: text.startsWith("{") ? JSON.parse(text) : text, headers: response.headers as unknown as Headers };
  }

  const refused = (answer: Answer, status: number, error: string) =>
    assert.deepEqual([answer.status, answer.body], [status, { error }]);
  const accepted = (answer: Answer, status = 200) => {
    assert.equal(answer.status, status, JSON.stringify(answer.body));
    return answer.body;
  };
  const cookieOf = (answer: Answer) => (answer.headers.get("set-cookie") ?? "").split(";")[0]!;
  const inspect = async (what: string, options: Options = {}) => accepted(await call("/test/" + what, options)).value;

  /** Starts an intent and answers it with a passkey. */
  async function confirm(intent: object, key: Authenticator, options: Options & { tweak?: Tweak } = {}): Promise<Answer> {
    const started = await call("/api/intents", { ...options, body: intent });
    if (started.status !== 200) return started;
    const { id, publicKey } = started.body;
    return call(`/api/intents/${id}/confirm`, { ...options, body: key.get(publicKey.challenge, options.tweak) });
  }

  async function register(started: { registrationId: string; publicKey: { challenge: string } }, key: Authenticator, options: Options = {}) {
    return call("/api/passkeys", { ...options, body: { registrationId: started.registrationId, name: "Test key", ...key.create(started.publicKey.challenge) } });
  }

  /** Empties the database and registers the first passkey. */
  async function setup(key = authenticator()) {
    await db.batch([db.prepare("DELETE FROM records"), db.prepare("DELETE FROM events")]);
    const done = await register(accepted(await call("/api/setup/start", { body: { code: SETUP_CODE } })), key);
    accepted(done);
    await inspect("seen");
    return { key, cookie: cookieOf(done) };
  }

  async function pair(key: Authenticator, name = "Study desktop") {
    const token = newToken();
    const { id } = accepted(await call("/v1/pairings", { body: { name, system: "Windows 11", tokenDigest: digestOf(token) } }), 201);
    accepted(await confirm({ kind: "device.pair", pairingId: id, name }, key));
    await inspect("seen");
    return { id: id as string, token };
  }

  /** Asks for a grant. Unpaired unless a device token is given. */
  async function ask(over: Record<string, unknown> = {}, options: Options = {}) {
    const token = newToken();
    const body = { type: "git.branch", repository: "lin/app", branch: "fix/login", permissions: ["sign"], tokenDigest: digestOf(token), client: "Agent", ...over };
    const answer = await call("/v1/requests", { ...options, body });
    return { token, answer, id: answer.body.id as string };
  }

  const row = (kind: string, id: string) => db.prepare("SELECT * FROM records WHERE kind = ? AND id = ?").bind(kind, id).first<Row>();
  const put = (r: Row) => db.prepare("INSERT OR REPLACE INTO records (kind, id, version, lookup, expires_at, body, mac) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(r.kind, r.id, r.version, r.lookup, r.expires_at, r.body, r.mac).run();

  /** Changes a stored record. With `forge` like an attacker, otherwise with a valid mac to reach a later state. */
  async function edit(kind: string, id: string, change: object, options: { forge?: boolean; expiresAt?: number } = {}) {
    const old = (await row(kind, id))!;
    const next = { ...old, body: JSON.stringify(sorted({ ...JSON.parse(old.body), ...change })), expires_at: options.expiresAt ?? old.expires_at };
    await put({ ...next, mac: options.forge ? old.mac : macOf(next) });
  }
  const invalid = async () => (await db.prepare("SELECT detail FROM events WHERE kind = 'record.invalid'").all<{ detail: string }>()).results.map((e) => JSON.parse(e.detail));

  return { mf, db, call, confirm, register, setup, pair, ask, row, put, edit, invalid, inspect, refused, accepted, cookieOf };
}

export type Site = Awaited<ReturnType<typeof startSite>>;
