import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { finishRegistration } from "../src/core/passkeys.ts";
import { authenticator, b64, type Authenticator } from "./helpers/authenticator.ts";
import { digestOf, macOf, newToken, seconds, startSite, unlimited, type Row, type Site } from "./helpers/site.ts";

let site: Site;
let key: Authenticator;
let cookie: string;

before(async () => void (site = await startSite()));
after(() => site.mf.dispose());
beforeEach(async () => void ({ key, cookie } = await site.setup()));

test("a passkey cannot be added with a session that has just ended", async () => {
  const start = async () => site.accepted(await site.confirm({ kind: "passkey.add", name: "Late" }, key, { cookie })).registration;
  const finish = async ({ registrationId, publicKey }: Awaited<ReturnType<typeof start>>, session: string) =>
    finishRegistration(site.env, { registrationId, ...authenticator().create(publicKey.challenge) }, session);
  const { id } = await site.inspect("session", { cookie });
  // The request has passed the first check of the session. Then the owner removes the passkey behind it.
  for (const gone of [["passkey", key.id], ["session", id]] as const) {
    const [started, row] = [await start(), (await site.row(gone[0], gone[1]))!];
    await site.db.prepare("DELETE FROM records WHERE kind = ? AND id = ?").bind(gone[0], gone[1]).run();
    await assert.rejects(finish(started, id), { code: "conflict" });
    await site.put(row);
  }
  await finish(await start(), id);
  assert.equal((await site.db.prepare("SELECT count(*) AS n FROM records WHERE kind = 'passkey'").first<{ n: number }>())!.n, 2);
});

const sign = (token: string) => site.call("/test/sign", { method: "POST", token });
const id = () => b64(randomBytes(16));
const forged = (kind: string, name: string, value: object, lookup: string | null = null, expires_at: number | null = null): Row => {
  const row = { kind, id: name, version: 1, lookup, expires_at, body: JSON.stringify(value) };
  return { ...row, mac: macOf(row, randomBytes(32)) };
};
const subject = { repository: "lin/app", repositoryId: 1, private: true, branch: "main", defaultBranch: true, head: null, permissions: ["sign"] };

test("a forged grant does not sign", async () => {
  const token = newToken();
  const name = id();
  const value = { id: name, type: "git.branch", subject, deviceId: null, client: "x", tokenDigest: digestOf(token), signed: 0, createdAt: seconds(), expiresAt: seconds() + 3600 };
  await site.put(forged("grant", name, value, digestOf(token), value.expiresAt));
  site.refused(await sign(token), 401, "invalid_token");
  assert.deepEqual((await site.inspect("dashboard")).grants, []);
  assert.deepEqual(await site.invalid(), [{ record: "grant", id: name }]);
});

test("an edited grant stops working instead of growing", async () => {
  const { id: request, token } = await site.ask();
  site.accepted(await site.confirm({ kind: "request.approve", requestId: request }, key));
  const good = (await site.row("grant", request))!;
  const edits: Partial<Row>[] = [
    { body: good.body.replace("fix/login", "main") }, { expires_at: good.expires_at! + 86400 }, { version: 2 }, { mac: "" }, { mac: good.mac.toLowerCase() }, { body: "not json" },
  ];
  for (const change of edits) {
    await site.put({ ...good, ...change });
    site.refused(await sign(token), 403, "grant_ended");
  }
  // Moving it to another token fails too.
  const other = newToken();
  await site.put({ ...good, lookup: digestOf(other) });
  site.refused(await sign(other), 401, "invalid_token");
  await site.put(good);
  site.accepted(await sign(token));
  assert.deepEqual(await site.invalid(), [{ record: "grant", id: request }], "logged once an hour, not once per try");
});

test("a forged passkey neither signs in nor approves", async () => {
  const mine = authenticator();
  const passkey = { id: mine.id, name: "x", publicKey: b64(mine.spki), algorithm: -7, signCount: 0, synced: false, createdAt: 1, lastUsedAt: 1 };
  await site.put(forged("passkey", mine.id, passkey));
  site.refused(await site.confirm({ kind: "sign_in" }, mine), 403, "unknown_passkey");
  const { id: request } = await site.ask();
  site.refused(await site.confirm({ kind: "request.approve", requestId: request }, mine), 403, "unknown_passkey");
  // Replacing the key inside a real passkey.
  await site.edit("passkey", key.id, { publicKey: b64(mine.spki) }, { forge: true });
  const signed = site.accepted(await site.call("/api/intents", { body: { kind: "sign_in" } }));
  const answer = { ...mine.get(signed.publicKey.challenge), id: key.id };
  site.refused(await site.call(`/api/intents/${signed.id}/confirm`, { body: answer }), 403, "unknown_passkey");
  assert.deepEqual((await site.invalid()).map((e) => e.id).sort(), [mine.id, key.id].sort());
});

test("a forged session does not open the management page", async () => {
  const token = b64(randomBytes(32));
  await site.put(forged("session", id(), { passkeyId: key.id, createdAt: seconds() }, digestOf(token), seconds() + 1800));
  assert.equal(await site.inspect("session", { cookie: "__Host-aks=" + token }), null);
});

test("a forged computer is not paired", async () => {
  const token = newToken();
  const name = id();
  await site.put(forged("device", name, { id: name, name: "x", system: "x", tokenDigest: digestOf(token), createdAt: 1, lastUsedAt: 1 }, digestOf(token)));
  site.refused((await site.ask({}, { token })).answer, 401, "unknown_device");
  assert.deepEqual((await site.inspect("dashboard")).devices, []);
  assert.deepEqual(await site.invalid(), [{ record: "device", id: name }]);
});

test("an edited rule cannot make anything looser", async () => {
  const { token } = await site.pair(key);
  await site.ask({}, { token });
  const set = async (action: string, mode: string) => site.accepted(await site.confirm({ kind: "rule.set", repositories: "all", modes: { [action]: mode } }, key, { cookie }));
  await set("branch", "ask");
  await site.edit("rules", "main", { modes: { branch: "auto", default_branch: "auto" } }, { forge: true });
  // The default for branches is automatic, so falling back to it would undo the owner's choice.
  for (const branch of ["fix/login", "main"]) assert.equal((await site.ask({ branch }, { token })).answer.body.status, "pending");
  assert.deepEqual(await site.invalid(), [{ record: "rules", id: "main" }]);
  // The owner can still change it afterwards.
  await set("branch", "auto");
  assert.equal((await site.ask({}, { token })).answer.body.status, "approved");
});

test("an edited request cannot be approved", async () => {
  const { id: request, token } = await site.ask();
  const started = site.accepted(await site.call("/api/intents", { body: { kind: "request.approve", requestId: request } }));
  await site.edit("request", request, { duration: 86400 }, { forge: true });
  site.refused(await site.call(`/api/intents/${started.id}/confirm`, { body: key.get(started.publicKey.challenge) }), 404, "not_found");
  assert.equal(await site.inspect("request/" + request), null);
  await site.edit("request", request, { status: "approved" }, { forge: true });
  site.refused(await sign(token), 401, "invalid_token");
});

test("a valid record copied to another kind or id is worthless", async () => {
  const { token: computer, id: device } = await site.pair(key);
  const { id: request, token } = await site.ask({ branch: "main" }, { token: computer });
  const asked = (await site.row("request", request))!;
  // The request has everything a grant needs, except approval.
  await site.put({ ...asked, kind: "grant" });
  site.refused(await sign(token), 403, "request_pending");
  await site.put({ ...asked, id: id(), lookup: null });

  site.accepted(await site.call(`/api/devices/${device}/remove`, { body: {}, cookie }));
  const pairing = (await site.row("pairing", device))!;
  await site.put({ ...pairing, kind: "device" });
  site.refused((await site.ask({}, { token: computer })).answer, 401, "unknown_device");

  // Settings copied over the rules count as invalid, and then everything asks.
  site.accepted(await site.confirm({ kind: "signing.resume" }, key, { cookie }));
  await site.put({ ...(await site.row("settings", "main"))!, kind: "rules" });
  assert.equal((await site.inspect("dashboard")).rules.modes.branch, "ask");
  const kinds = (await site.invalid()).map((e) => e.record).sort();
  assert.deepEqual(kinds, ["device", "grant", "request", "rules"]);
});

test("many forged rows do not flood the log", async () => {
  await site.db.batch(Array.from({ length: 40 }, () => {
    const row = forged("push", id(), {});
    return site.db.prepare("INSERT INTO records (kind, id, version, body, mac) VALUES (?, ?, 1, ?, ?)").bind(row.kind, row.id, row.body, row.mac);
  }));
  assert.deepEqual((await site.inspect("dashboard")).push, []);
  assert.equal((await site.invalid()).length, 5);
});

// Notifications.

const p256dh = () => b64(Buffer.concat([Buffer.of(4), ...["x", "y"].map((part) =>
  Buffer.from((generated ??= generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" }) as Record<string, string>)[part]!, "base64url"))]));
let generated: Record<string, string> | undefined;
const subscribe = async (name: string) => {
  const body = { name, endpoint: "https://fcm.googleapis.com/fcm/send/" + name, keys: { p256dh: p256dh(), auth: b64(randomBytes(16)) }, language: "en" };
  return site.accepted(await site.call("/api/push", { body, cookie })).id as string;
};
/** Waits for work that continues after the response. */
async function notices(count: number): Promise<{ notice: { kind: string; event?: string; requestId?: string }; to: string[] }[]> {
  const all = [];
  for (let i = 0; i < 40; i++) {
    all.push(...(await site.inspect("seen")).notices);
    if (all.length >= count) break;
    await new Promise((done) => setTimeout(done, 25));
  }
  await new Promise((done) => setTimeout(done, 150));
  return [...all, ...(await site.inspect("seen")).notices];
}

test("only a request from a paired computer that needs approval notifies, once", async () => {
  const [a, b] = [await subscribe("one"), await subscribe("two")];
  const { token } = await site.pair(key);
  await notices(0);
  site.accepted((await site.ask({ branch: "main" })).answer, 201);
  site.accepted((await site.ask({}, { token })).answer, 201);
  site.accepted(await site.call("/v1/pairings", { body: { tokenDigest: digestOf(newToken()) } }), 201);
  assert.deepEqual(await notices(0), []);
  const body = { branch: "main", tokenDigest: digestOf(newToken()) };
  const { id: request, answer } = await site.ask(body, { token });
  assert.equal((await site.ask(body, { token })).id, request);
  const sent = await notices(1);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]!.notice, { kind: "request", requestId: request, expiresAt: answer.body.expiresAt });
  assert.deepEqual(sent[0]!.to.sort(), [a, b].sort());
});

test("a request from elsewhere notifies only if the owner wants it, and once a minute", async () => {
  await subscribe("one");
  await notices(0);
  const turn = (on: unknown, options: object = { cookie }) => site.call("/api/push/unpaired", { body: { on }, ...options });
  site.refused(await turn(true, {}), 401, "no_session");
  site.refused(await turn("yes"), 400, "invalid_setting");
  site.accepted((await site.ask()).answer, 201);
  assert.deepEqual(await notices(0), []);
  // A workflow run that GitHub has confirmed counts like a paired computer.
  site.accepted((await site.ask({ type: "android.package", permissions: ["package"] })).answer, 201);
  assert.deepEqual((await notices(1)).map((n) => n.notice.kind), ["request"]);

  site.accepted(await turn(true));
  await site.db.prepare("DROP TRIGGER unlimited").run();
  const { id: first, answer } = await site.ask();
  site.accepted((await site.ask()).answer, 201);
  assert.deepEqual((await notices(1)).map((n) => n.notice), [{ kind: "unpaired", requestId: first, expiresAt: answer.body.expiresAt }]);
  // Paired computers are not held back by it.
  const { token } = await site.pair(key);
  await notices(0);
  site.accepted((await site.ask({ branch: "main" }, { token })).answer, 201);
  assert.deepEqual((await notices(1)).map((n) => n.notice.kind), ["request"]);
  await unlimited(site.db);

  // Pausing keeps the choice, and the choice keeps the pause.
  site.accepted(await site.call("/api/signing/pause", { body: {}, cookie }));
  site.accepted(await turn(false));
  site.accepted(await turn(true));
  const stored = async () => JSON.parse((await site.row("settings", "main"))!.body);
  const { pausedAt, ...rest } = await stored();
  assert.deepEqual(rest, { id: "main", paused: true, notifyUnpaired: true });
  assert.ok(pausedAt > 0);
  site.accepted(await site.confirm({ kind: "signing.resume" }, key, { cookie }));
  assert.deepEqual(await stored(), { id: "main", paused: false, notifyUnpaired: true });
  site.accepted(await turn(false));
  site.accepted((await site.ask()).answer, 201);
  assert.deepEqual(await notices(0), []);
  // A forged record counts as paused, and this is no way around it.
  await site.edit("settings", "main", { paused: false, pausedAt: 1 }, { forge: true });
  site.refused(await turn(true), 409, "conflict");
});

test("changes that matter send an alert, an invalid record only once", async () => {
  await subscribe("one");
  await site.ask();
  site.accepted(await site.confirm({ kind: "rule.set", repositories: "all", modes: { branch: "ask" } }, key, { cookie }));
  assert.deepEqual((await notices(1)).map((n) => n.notice), [{ kind: "alert", event: "rule.changed" }]);
  const added = site.accepted(await site.confirm({ kind: "passkey.add", name: "Phone" }, key, { cookie })).registration;
  site.accepted(await site.register(added, authenticator(), { cookie }));
  assert.deepEqual((await notices(1)).map((n) => n.notice), [{ kind: "alert", event: "passkey.added" }]);

  const token = newToken();
  await site.put(forged("device", id(), {}, digestOf(token)));
  for (let i = 0; i < 3; i++) site.refused((await site.ask({}, { token })).answer, 401, "unknown_device");
  assert.deepEqual((await notices(1)).map((n) => n.notice), [{ kind: "alert", event: "record.invalid" }]);
});

test("slow or failing notifications change nothing for the caller, gone ones are removed", async () => {
  const { token } = await site.pair(key);
  for (const name of ["slow", "throws"]) {
    const push = await subscribe(name);
    const from = Date.now();
    site.accepted((await site.ask({ branch: "main" }, { token })).answer, 201);
    assert.ok(Date.now() - from < 1000, name + " did not delay the answer");
    await new Promise((done) => setTimeout(done, name === "slow" ? 1700 : 100));
    site.accepted(await site.call(`/api/push/${push}/remove`, { body: {}, cookie }));
  }
  const [gone, stays, failed] = [await subscribe("gone"), await subscribe("stays"), await subscribe("failed")];
  site.accepted((await site.ask({ branch: "main" }, { token })).answer, 201);
  await notices(1);
  const { push, events } = await site.inspect("dashboard");
  assert.deepEqual(push.map((p: { id: string }) => p.id).sort(), [stays, failed].sort());
  assert.ok(push.find((p: { id: string }) => p.id === stays).lastSentAt);
  assert.equal(await site.row("push", gone), null);
  assert.ok(events.some((e: { kind: string; detail: { name: string } }) => e.kind === "push.removed" && e.detail.name === "gone"));
});

test("subscriptions: same address once, test shows its result", async () => {
  const [first, again] = [await subscribe("same"), await subscribe("same")];
  assert.equal(first, again);
  const run = (push: string) => site.call(`/api/push/${push}/test`, { body: {}, cookie });
  assert.deepEqual(site.accepted(await run(first)), { ok: true });
  assert.deepEqual((await notices(1))[0]!.notice, { kind: "test" });
  site.refused(await run(await subscribe("failed")), 502, "push_failed");
  const gone = await subscribe("gone");
  site.refused(await run(gone), 502, "push_gone");
  site.refused(await run(gone), 404, "not_found");
  const bad = { name: "x", endpoint: "https://example.com/x", keys: { p256dh: p256dh(), auth: b64(randomBytes(16)) } };
  site.refused(await site.call("/api/push", { body: bad, cookie }), 400, "invalid_subscription");
  site.refused(await site.call("/api/push/key", { cookie }), 404, "push_off");
});
