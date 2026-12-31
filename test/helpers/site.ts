// Runs the test Worker in Miniflare and speaks to it like an agent, a browser or an attacker with database access.
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { bundle } from "../../scripts/build.mjs";
import { migrate, outside, secrets } from "../../scripts/dev.mjs";
import type { FakeGitHub } from "../../scripts/fake-github.ts";
import type { Env } from "../../src/core/types.ts";
import { authenticator, b64, sha256, type Authenticator, type Tweak } from "./authenticator.ts";

export const ORIGIN = "https://keys.example.com";
export const SETUP_CODE = randomBytes(24).toString("base64url");
const recordKey = randomBytes(32);

export type Row = { kind: string; id: string; version: number; lookup: string | null; expires_at: number | null; body: string; mac: string };
type Options = { method?: string; body?: unknown; token?: string; cookie?: string; address?: string; origin?: string | null; type?: string; env?: Record<string, string> };
type Answer = { status: number; body: any; headers: Headers };

export const seconds = () => Math.floor(Date.now() / 1000);
export const newToken = () => "aks_" + randomBytes(32).toString("base64url");
export const digestOf = (token: string) => b64(sha256(token));

/** Independent of src/core/records.ts on purpose: it pins the stored format. */
export const macOf = (row: Omit<Row, "mac">, key = recordKey) =>
  createHmac("sha256", key)
    .update(JSON.stringify(["agentkeystay/record/v1", row.kind, row.id, row.version, row.lookup, row.expires_at, row.body]))
    .digest("base64url");

/** The value that a signed-in owner gets for connecting GitHub, for a chosen time. */
export const connectionState = (expires: number) =>
  `${expires}.${createHmac("sha256", recordKey).update("agentkeystay/github-state/v1:" + expires).digest("base64url")}`;

const sorted = (value: any): any =>
  Array.isArray(value) ? value.map(sorted)
    : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, sorted(value[k])])) : value;

/** Most tests send more in a minute than strangers may. With this, every attempt counts as the first. */
export const unlimited = (db: D1Database) => db.prepare("CREATE TRIGGER unlimited AFTER INSERT ON attempts BEGIN DELETE FROM attempts; END").run();

/** The API with invented request kinds, or the whole service when a stand-in for GitHub is given. */
export async function startSite(github?: FakeGitHub, limited = false, extra: Record<string, string> = {}) {
  const { outputFiles } = await bundle({ entryPoints: [github ? "scripts/dev-worker.ts" : "test/helpers/worker.ts"], write: false });
  const own = await secrets();
  const mf = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1", port: 0, cf: false, modules: true, script: outputFiles![0]!.text, compatibilityDate: "2026-12-08", d1Databases: ["DB"],
    bindings: {
      ...(github && own), ORIGIN, RECORD_KEY: b64(recordKey), SETUP_DIGEST: digestOf(SETUP_CODE), SETUP_EXPIRES: String(seconds() + 3600), ...extra,
    },
    outboundService: github ? outside(github) : async () => new Response(null, { status: 403 }),
  }));
  const db = await mf.getD1Database("DB");
  /** For calling a part of the service directly. */
  const env = { ...own, ORIGIN, RECORD_KEY: b64(recordKey), DB: db } as unknown as Env;
  await migrate(db);
  if (!limited) await unlimited(db);

  async function call(path: string, options: Options = {}): Promise<Answer> {
    const headers: Record<string, string> = {};
    const method = options.method ?? (options.body === undefined ? "GET" : "POST");
    const form = options.body instanceof FormData ? new Response(options.body) : null;
    if (method === "POST") headers["Content-Type"] = options.type ?? form?.headers.get("Content-Type") ?? "application/json";
    const origin = options.origin === undefined && path.startsWith("/api/") ? ORIGIN : options.origin;
    if (origin && method === "POST") headers.Origin = origin;
    if (options.token !== undefined) headers.Authorization = "Bearer " + options.token;
    if (options.cookie) headers.Cookie = options.cookie;
    if (options.address) headers["CF-Connecting-IP"] = options.address;
    if (options.env) headers["x-test-env"] = JSON.stringify(options.env);
    const body = form ? Buffer.from(await form.arrayBuffer()) : options.body === undefined ? undefined : typeof options.body === "string" ? options.body : JSON.stringify(options.body);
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
  const inspect = async (what: string, options: Options = {}) => (github ? undefined : accepted(await call("/test/" + what, options)).value);

  /** Starts an intent and answers it with a passkey. */
  async function confirm(intent: object, key: Authenticator, options: Options & { tweak?: Tweak } = {}): Promise<Answer> {
    const started = await call("/api/intents", { ...options, body: intent });
    if (started.status !== 200) return started;
    const { id, publicKey } = started.body;
    return call(`/api/intents/${id}/confirm`, { ...options, body: key.get(publicKey.challenge, options.tweak) });
  }

  async function register(started: { registrationId: string; publicKey: { challenge: string } }, key: Authenticator, options: Options = {}) {
    return call("/api/passkeys", { ...options, body: { registrationId: started.registrationId, ...key.create(started.publicKey.challenge) } });
  }

  /** Empties the database and registers the first passkey. */
  async function setup(key = authenticator()) {
    await db.batch([db.prepare("DELETE FROM records"), db.prepare("DELETE FROM events")]);
    const done = await register(accepted(await call("/api/setup/start", { body: { code: SETUP_CODE, name: "Test key" } })), key);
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

  return { mf, db, env, publicKey: own.SIGNING_PUBLIC_KEY!, call, confirm, register, setup, pair, ask, row, put, edit, invalid, inspect, refused, accepted, cookieOf };
}

export type Site = Awaited<ReturnType<typeof startSite>>;
