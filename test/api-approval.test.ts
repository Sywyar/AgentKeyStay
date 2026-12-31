import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { authenticator, b64, type Authenticator, type Tweak } from "./helpers/authenticator.ts";
import { digestOf, newToken, ORIGIN, seconds, SETUP_CODE, startSite, type Site } from "./helpers/site.ts";

let site: Site;
let key: Authenticator;
let cookie: string;

before(async () => void (site = await startSite()));
after(() => site.mf.dispose());
beforeEach(async () => void ({ key, cookie } = await site.setup()));

const approve = (requestId: string) => ({ kind: "request.approve", requestId });
const start = async (intent: object) => site.accepted(await site.call("/api/intents", { body: intent }));
const answer = (id: string, body: object, options = {}) => site.call(`/api/intents/${id}/confirm`, { body, ...options });
const status = async (id: string) => (await site.inspect("request/" + id)).status;

test("the setup code registers one passkey, once", async () => {
  await site.db.prepare("DELETE FROM records").run();
  assert.equal(await site.inspect("needs-setup"), true);
  const begin = (code: unknown, env?: Record<string, string>) => site.call("/api/setup/start", { body: { code }, env });
  for (const code of ["", "wrong", SETUP_CODE + "x", null, 5]) site.refused(await begin(code), 403, "invalid_setup_code");
  site.refused(await begin(SETUP_CODE, { SETUP_EXPIRES: String(seconds() - 1) }), 403, "setup_closed");
  site.refused(await begin(SETUP_CODE, { SETUP_EXPIRES: "" }), 403, "setup_closed");
  site.refused(await begin(SETUP_CODE, { SETUP_DIGEST: "" }), 403, "setup_closed");

  const [first, second] = [site.accepted(await begin(SETUP_CODE)), site.accepted(await begin(SETUP_CODE))];
  assert.deepEqual(first.publicKey.rp, { id: "keys.example.com", name: "AgentKeyStay" });
  assert.notEqual(first.publicKey.user.id, second.publicKey.user.id, "the second passkey would replace the first");
  assert.notEqual(first.publicKey.challenge, second.publicKey.challenge);

  // The window closes for a started registration too.
  const late = { registrationId: first.registrationId, ...key.create(first.publicKey.challenge) };
  site.refused(await site.call("/api/passkeys", { body: late, env: { SETUP_EXPIRES: String(seconds() - 1) } }), 403, "setup_closed");

  // Two registrations race for one code.
  const answers = await Promise.all([site.register(first, authenticator()), site.register(second, authenticator())]);
  assert.deepEqual(answers.map((a) => a.status).sort((a, b) => a - b).at(0), 200);
  assert.equal(answers.filter((a) => a.status === 200).length, 1);
  const dashboard = await site.inspect("dashboard");
  assert.equal(dashboard.passkeys.length, 1);
  assert.equal(dashboard.settings.paused, false);
  const session = site.cookieOf(answers.find((a) => a.status === 200)!);
  assert.match(session, /^__Host-aks=[\w-]{43}$/);
  assert.ok(await site.inspect("session", { cookie: session }));
  site.refused(await begin(SETUP_CODE), 403, "setup_closed");
});

test("deleting every passkey does not reopen setup, a new code does", async () => {
  await site.db.prepare("DELETE FROM records WHERE kind = 'passkey'").run();
  assert.equal(await site.inspect("needs-setup"), false);
  site.refused(await site.call("/api/setup/start", { body: { code: SETUP_CODE } }), 403, "setup_closed");
  // Editing the marker closes setup as well.
  await site.edit("settings", "setup", { digest: "x" }, { forge: true });
  site.refused(await site.call("/api/setup/start", { body: { code: SETUP_CODE } }), 403, "setup_closed");
  assert.equal(await site.inspect("needs-setup", { env: { SETUP_DIGEST: "" } }), false);

  await site.setup();
  await site.db.prepare("DELETE FROM records WHERE kind = 'passkey'").run();
  const env = { SETUP_DIGEST: digestOf("recovery code") };
  assert.equal(await site.inspect("needs-setup", { env }), true);
  const started = site.accepted(await site.call("/api/setup/start", { body: { code: "recovery code" }, env }));
  site.accepted(await site.register(started, authenticator(), { env }));
  site.refused(await site.call("/api/setup/start", { body: { code: "recovery code" }, env }), 403, "setup_closed");
});

test("signing in needs a known passkey", async () => {
  const signedIn = await site.confirm({ kind: "sign_in" }, key);
  assert.match(signedIn.headers.get("set-cookie")!, /^__Host-aks=[\w-]{43}; Path=\/; Max-Age=1800; HttpOnly; SameSite=Strict; Secure$/);
  assert.deepEqual(signedIn.body, { ok: true });
  site.refused(await site.confirm({ kind: "sign_in" }, authenticator()), 403, "unknown_passkey");

  const local = await site.confirm({ kind: "sign_in" }, key, { origin: "http://localhost:8787", env: { ORIGIN: "http://localhost:8787" }, tweak: { origin: "http://localhost:8787", rpId: "localhost" } });
  assert.match(local.headers.get("set-cookie")!, /^aks=[\w-]{43}; Path=\/; Max-Age=1800; HttpOnly; SameSite=Strict$/);
});

test("approving creates the grant that was shown", async () => {
  const { id, token, answer: asked } = await site.ask({ branch: "main", duration: 7200, reason: "Fix\nthe login" });
  assert.deepEqual(Object.keys(site.accepted(asked, 201)).sort(), ["code", "expiresAt", "id", "status", "url"]);
  assert.equal(asked.body.url, `${ORIGIN}/r/${id}`);
  const shown = await site.inspect("request/" + id);
  assert.deepEqual([shown.action, shown.client, shown.reason, shown.deviceId], ["temporary", "Agent", "Fix the login", null]);

  const { publicKey, id: intent } = await start(approve(id));
  assert.deepEqual(Object.keys(publicKey).sort(), ["challenge", "rpId", "timeout", "userVerification"]);
  const done = site.accepted(await answer(intent, key.get(publicKey.challenge)));
  assert.ok(Math.abs(done.grant.expiresAt - seconds() - 7200) < 5);
  assert.deepEqual(site.accepted(await site.call("/v1/requests/" + id, { token })), { id, status: "approved", expiresAt: shown.expiresAt, grant: done.grant });
  const { grant } = await site.inspect("sign", { method: "POST", token });
  assert.deepEqual(grant.subject, shown.subject);
  const { events } = await site.inspect("dashboard");
  assert.deepEqual(events[1].detail, { repository: "lin/app", branch: "main", client: "Agent", paired: false, action: "temporary", auto: false });
});

const wrong: [string, Tweak, string][] = [
  ["wrong origin", { origin: "https://evil.example.com" }, "wrong_origin"],
  ["wrong RP ID", { rpId: "evil.example.com" }, "wrong_rp_id"],
  ["missing user verification", { flags: 0x01 }, "user_not_verified"],
  ["bad signature", { corrupt: true }, "bad_signature"],
  ["another challenge", { challenge: b64(randomBytes(32)) }, "wrong_challenge"],
];
test("a wrong passkey answer approves nothing", async () => {
  const { id, token } = await site.ask();
  for (const [name, tweak, code] of wrong) {
    site.refused(await site.confirm(approve(id), key, { tweak }), 403, code);
    assert.equal(await status(id), "pending", name);
  }
  site.refused(await site.confirm(approve(id), authenticator()), 403, "unknown_passkey");
  assert.equal(await status(id), "pending");
  site.refused(await site.call("/test/sign", { method: "POST", token }), 403, "request_pending");
});

test("a sign counter that goes back is refused", async () => {
  const counting = authenticator({ counter: 10 });
  ({ key, cookie } = await site.setup(counting));
  site.accepted(await site.confirm({ kind: "sign_in" }, counting));
  assert.equal((await site.inspect("dashboard")).passkeys[0].signCount, 11);
  const { id } = await site.ask();
  for (const counter of [11, 3, 0]) site.refused(await site.confirm(approve(id), counting, { tweak: { counter } }), 403, "sign_count");
  site.accepted(await site.confirm(approve(id), counting, { tweak: { counter: 12 } }));
});

test("a request that changed after the page was shown needs a new approval", async () => {
  const { id } = await site.ask();
  const stored = JSON.parse((await site.row("request", id))!.body);
  for (const change of [{ duration: 86400 }, { code: "AAA-AAA" }, { client: "Someone" }, { action: "tag" }, { subject: { ...stored.subject, branch: "main" } }]) {
    const { id: intent, publicKey } = await start(approve(id));
    await site.edit("request", id, change);
    site.refused(await answer(intent, key.get(publicKey.challenge)), 409, "changed");
    await site.edit("request", id, stored);
  }
  assert.equal(await status(id), "pending");

  const { id: intent, publicKey } = await start(approve(id));
  site.accepted(await site.call(`/api/requests/${id}/reject`, { body: {} }));
  site.refused(await answer(intent, key.get(publicKey.challenge)), 409, "not_pending");
  assert.equal(await status(id), "rejected");
});

test("an answer only fits its own intent, once and in time", async () => {
  const [one, two] = [await site.ask(), await site.ask()];
  const [a, b] = [await start(approve(one.id)), await start(approve(two.id))];
  site.refused(await answer(b.id, key.get(a.publicKey.challenge)), 403, "wrong_challenge");
  // The same request, but another intent.
  const again = await start(approve(one.id));
  site.refused(await answer(again.id, key.get(a.publicKey.challenge)), 403, "wrong_challenge");

  const signed = key.get(a.publicKey.challenge);
  site.accepted(await answer(a.id, signed));
  site.refused(await answer(a.id, signed), 404, "intent_not_found");
  assert.equal(await status(two.id), "pending");

  await site.edit("intent", b.id, {}, { expiresAt: seconds() - 1 });
  site.refused(await answer(b.id, key.get(b.publicKey.challenge)), 410, "intent_expired");
  site.refused(await answer("A".repeat(22), key.get(b.publicKey.challenge)), 404, "intent_not_found");

  const signIn = await start({ kind: "sign_in" });
  const [first, second] = await Promise.all([answer(signIn.id, key.get(signIn.publicKey.challenge)), answer(signIn.id, key.get(signIn.publicKey.challenge))]);
  assert.equal([first, second].filter((r) => r.status === 200).length, 1);
});

test("two confirmations racing for one request produce one grant", async () => {
  const other = authenticator();
  const added = site.accepted(await site.confirm({ kind: "passkey.add", name: "Phone" }, key, { cookie }));
  site.accepted(await site.register(added.registration, other, { cookie }));
  for (let round = 0; round < 5; round++) {
    const { id, token } = await site.ask();
    const [a, b] = [await start(approve(id)), await start(approve(id))];
    const results = await Promise.all([answer(a.id, key.get(a.publicKey.challenge)), answer(b.id, other.get(b.publicKey.challenge))]);
    assert.equal(results.filter((r) => r.status === 200).length, 1, JSON.stringify(results.map((r) => r.body)));
    assert.equal((await site.inspect("sign", { method: "POST", token })).recorded[0], true);
  }
  const { grants, events } = await site.inspect("dashboard");
  assert.equal(grants.length, 5);
  assert.equal(events.filter((e: { kind: string }) => e.kind === "request.approved").length, 5);
});

test("a request cannot be approved after its time", async () => {
  const { id } = await site.ask();
  const started = await start(approve(id));
  await site.edit("request", id, { expiresAt: seconds() - 1 });
  assert.equal(await status(id), "expired");
  site.refused(await answer(started.id, key.get(started.publicKey.challenge)), 409, "not_pending");
  site.refused(await site.confirm(approve(id), key), 409, "not_pending");
  site.refused(await site.call(`/api/requests/${id}/reject`, { body: {} }), 409, "not_pending");
  await site.edit("request", id, { expiresAt: seconds() - 86401 });
  assert.equal(await site.inspect("request/" + id), null);
});

test("passkeys: adding needs the same session, the last one stays, removal ends its sessions", async () => {
  site.refused(await site.confirm({ kind: "passkey.remove", passkeyId: key.id }, key, { cookie }), 409, "last_passkey");
  const added = site.accepted(await site.confirm({ kind: "passkey.add", name: "Phone" }, key, { cookie })).registration;
  assert.deepEqual(added.publicKey.excludeCredentials, [{ type: "public-key", id: key.id }]);
  const phone = authenticator({ algorithm: -8 });
  site.refused(await site.register(added, phone), 401, "no_session");
  site.refused(await site.register(added, phone, { cookie: site.cookieOf(await site.confirm({ kind: "sign_in" }, key)) }), 401, "no_session");
  site.accepted(await site.register(added, phone, { cookie }));
  site.refused(await site.register(added, authenticator(), { cookie }), 404, "intent_not_found");
  const names = async () => (await site.inspect("dashboard")).passkeys.map((p: { name: string }) => p.name).sort();
  assert.deepEqual(await names(), ["Phone", "Test key"]);

  // A name only changes what the lists show, so the session is enough. It stays unique.
  const rename = (id: unknown, name: unknown, options: object = { cookie }) => site.call("/api/passkeys/rename", { body: { id, name }, ...options });
  site.accepted(await rename(phone.id, " Pocket\nphone "));
  assert.deepEqual(await names(), ["Pocket phone", "Test key"]);
  site.accepted(await rename(phone.id, "test KEY"));
  assert.deepEqual(await names(), ["Test key", "test KEY 2"]);
  site.accepted(await rename(phone.id, "x".repeat(80)));
  site.accepted(await rename(key.id, "x".repeat(80)));
  assert.deepEqual(await names(), ["x".repeat(58) + " 2", "x".repeat(60)]);
  site.accepted(await rename(key.id, "Test key"));
  for (const name of ["", "  ", undefined, 5]) site.refused(await rename(key.id, name), 400, "invalid_input");
  for (const id of [undefined, "x", 5]) site.refused(await rename(id, "x"), 404, "not_found");
  site.refused(await rename(key.id, "x", {}), 401, "no_session");
  const renamed = (await site.inspect("dashboard")).events.filter((e: { kind: string }) => e.kind === "passkey.renamed");
  assert.ok(renamed.some((e: { detail: { name: string } }) => e.detail.name === "Phone → Pocket phone"));

  // A registration is not an intent, and an intent is not a registration.
  const [registration, intent] = [site.accepted(await site.confirm({ kind: "passkey.add", name: "x" }, key, { cookie })).registration, await start({ kind: "sign_in" })];
  site.refused(await answer(registration.registrationId, key.get(registration.publicKey.challenge)), 404, "intent_not_found");
  site.refused(await site.register({ registrationId: intent.id, publicKey: intent.publicKey }, authenticator(), { cookie }), 404, "intent_not_found");

  // The passkey may approve its own removal.
  site.accepted(await site.confirm({ kind: "passkey.remove", passkeyId: key.id }, key, { cookie }));
  assert.equal(await site.inspect("session", { cookie }), null);
  site.refused(await site.confirm({ kind: "sign_in" }, key), 403, "unknown_passkey");
  site.accepted(await site.confirm({ kind: "sign_in" }, phone));
});

test("pairing is approved on its content and gives the computer its token", async () => {
  const token = newToken();
  const body = { name: "PC", system: "Linux", tokenDigest: digestOf(token) };
  const { id, url } = site.accepted(await site.call("/v1/pairings", { body }), 201);
  assert.equal(url, `${ORIGIN}/p/${id}`);
  site.refused(await site.ask({}, { token }).then((r) => r.answer), 401, "unknown_device");
  site.refused(await site.call("/v1/pairings/" + id, { token: newToken() }), 401, "invalid_token");

  const started = await start({ kind: "device.pair", pairingId: id, name: "Study desktop" });
  await site.edit("pairing", id, { name: "Changed" });
  site.refused(await answer(started.id, key.get(started.publicKey.challenge)), 409, "changed");
  site.accepted(await site.confirm({ kind: "device.pair", pairingId: id, name: "Study desktop" }, key));
  site.refused(await site.confirm({ kind: "device.pair", pairingId: id, name: "Again" }, key), 409, "not_pending");
  assert.equal(site.accepted(await site.call("/v1/pairings/" + id, { token })).status, "approved");
  const asked = await site.ask({ client: "Pretends" }, { token });
  assert.equal(site.accepted(asked.answer, 201).status, "approved");
  assert.equal((await site.inspect("request/" + asked.id)).client, "Study desktop");

  const refused = site.accepted(await site.call("/v1/pairings", { body: { ...body, tokenDigest: digestOf(newToken()) } }), 201);
  site.accepted(await site.call(`/api/pairings/${refused.id}/reject`, { body: {} }));
  site.refused(await site.confirm({ kind: "device.pair", pairingId: refused.id, name: "x" }, key), 409, "not_pending");
});
