// Adding another device: a link from a signed-in page, an answer from the new device, and the owner's passkey.
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { finishRegistration } from "../src/core/passkeys.ts";
import { LIMITS } from "../src/core/types.ts";
import { authenticator, b64, type Authenticator } from "./helpers/authenticator.ts";
import { newToken, ORIGIN, seconds, startSite, type Site } from "./helpers/site.ts";

let site: Site;
let owner: Authenticator;
let cookie: string;

before(async () => void (site = await startSite()));
after(() => site.mf.dispose());
beforeEach(async () => void ({ key: owner, cookie } = await site.setup()));

const invite = async () => {
  const { id, link, qr, expiresAt } = site.accepted(await site.call("/api/invites", { body: {}, cookie }), 201);
  return { id: id as string, code: new URL(link).hash.slice(1), link, qr, expiresAt };
};
const start = (code: unknown, name = "Phone") => site.call("/api/invites/start", { body: { code, name } });
const finish = ({ registrationId, publicKey }: any, key: Authenticator) =>
  site.call("/api/invites/finish", { body: { registrationId, ...key.create(publicKey.challenge) } });
const answer = async (code: string, key = authenticator()) => ({ key, ...site.accepted(await finish(site.accepted(await start(code)), key)) });
const seen = (id: string, as = cookie) => site.call("/api/invites/" + id, { cookie: as });
const own = (id: string, token: string) => site.call("/v1/invites/" + id, { token });
const accept = (id: string, key = owner, as = cookie, name?: string) => site.confirm({ kind: "passkey.accept", inviteId: id, name }, key, { cookie: as });
const call = (id: string, name: unknown, as = cookie) => site.call(`/api/invites/${id}/name`, { body: { name }, cookie: as });
const names = async () => (await site.inspect("dashboard")).passkeys.map((one: { name: string }) => one.name).sort();
const enter = (id: string, token: unknown) => site.call(`/api/invites/${id}/enter`, { body: { token } });
const count = async (kind: string) => (await site.db.prepare("SELECT count(*) AS n FROM records WHERE kind = ?").bind(kind).first<{ n: number }>())!.n;

test("a new device gets a passkey of its own after the owner has confirmed it", async () => {
  const { id, code, link, qr, expiresAt } = await invite();
  assert.ok(link.startsWith(ORIGIN + "/device#"));
  assert.ok(qr.size >= 21 && /^M0 0h7v1h-7z/.test(qr.path));
  assert.ok(Math.abs(expiresAt - seconds() - LIMITS.inviteLifetime) < 5);
  assert.deepEqual(site.accepted(await seen(id)), { status: "open" });

  const phone = await answer(code);
  assert.equal(phone.id, id);
  assert.deepEqual(site.accepted(await seen(id)), { status: "waiting", code: phone.code, name: "Phone", device: "Phone" }, "both devices show the same code");
  assert.deepEqual(site.accepted(await own(id, phone.token)), { status: "waiting" });

  // Until then the new passkey can do nothing at all.
  site.refused(await site.confirm({ kind: "sign_in" }, phone.key), 403, "unknown_passkey");
  site.refused(await accept(id, phone.key), 403, "unknown_passkey");
  site.refused(await enter(id, phone.token), 409, "not_pending");
  assert.equal(await count("passkey"), 1);

  const keys = { p256dh: b64(createECDH("prime256v1").generateKeys()), auth: b64(randomBytes(16)) };
  site.accepted(await site.call("/api/push", { body: { name: "Tablet", language: "en", endpoint: "https://fcm.googleapis.com/fcm/send/x", keys }, cookie }));
  site.accepted(await accept(id));
  let notices: { notice: object }[] = [];
  for (let i = 0; i < 40 && !notices.length; i++) notices = (await site.inspect("seen")).notices; // It is sent after the answer.
  assert.deepEqual(notices.map(({ notice }) => notice), [{ kind: "alert", event: "passkey.added" }]);
  assert.deepEqual(site.accepted(await own(id, phone.token)), { status: "added" });
  const entered = await enter(id, phone.token);
  site.accepted(entered);
  site.accepted(await site.call("/api/signing/pause", { body: {}, cookie: site.cookieOf(entered) }));
  site.accepted(await site.confirm({ kind: "sign_in" }, phone.key));
  const { events } = await site.inspect("dashboard");
  assert.deepEqual(await names(), ["Phone", "Test key"]);
  assert.ok(events.some((one: { kind: string; detail: { name?: string } }) => one.kind === "passkey.added" && one.detail.name === "Phone"));
  // The token has signed in once, and that was all.
  site.refused(await enter(id, phone.token), 404, "not_found");
  assert.equal(await count("invite"), 0);
});

test("a link works for one device and only for a while", async () => {
  const { id, code } = await invite();
  // Two devices have opened it. The first answer counts, and the owner sees that one.
  const [first, second] = [site.accepted(await start(code, "First")), site.accepted(await start(code, "Second"))];
  const done = site.accepted(await finish(first, authenticator()));
  site.refused(await finish(second, authenticator()), 403, "invite_closed");
  site.refused(await start(code), 403, "invite_closed");
  assert.deepEqual(site.accepted(await seen(id)), { status: "waiting", code: done.code, name: "First", device: "First" });
  site.refused(await finish(first, authenticator()), 404, "intent_not_found");

  for (const wrong of ["", "x", code + "x", null, 5, id]) site.refused(await start(wrong), 403, "invite_closed");
  // A new link ends the one before, also one that waits for the owner.
  const next = await invite();
  site.refused(await accept(id), 404, "not_found");
  site.refused(await own(id, done.token), 404, "not_found");
  const late = site.accepted(await start(next.code));
  await site.edit("invite", next.id, {}, { expiresAt: seconds() - 1 });
  site.refused(await start(next.code), 403, "invite_closed");
  site.refused(await finish(late, authenticator()), 403, "invite_closed");
  site.refused(await seen(next.id), 404, "not_found");
  await site.inspect("cleanup");
  assert.equal(await count("invite"), 0);
});

test("only the session that shows the link can confirm or end it", async () => {
  site.refused(await site.call("/api/invites", { body: {} }), 401, "no_session");
  site.refused(await site.call("/api/invites", { body: {}, cookie, origin: "https://evil.example.com" }), 403, "wrong_origin");
  const { id, code } = await invite();
  const phone = await answer(code);
  const other = site.cookieOf(await site.confirm({ kind: "sign_in" }, owner));
  site.refused(await seen(id, other), 404, "not_found");
  site.refused(await accept(id, owner, other), 404, "not_found");
  site.refused(await site.call(`/api/invites/${id}/cancel`, { body: {}, cookie: other }), 404, "not_found");
  site.refused(await site.confirm({ kind: "passkey.accept", inviteId: id }, owner), 401, "no_session");
  // Knowing the link is not enough to follow it or to sign in with it.
  for (const token of [newToken(), "x", code]) {
    site.refused(await own(id, token), 404, "not_found");
    site.refused(await enter(id, token), 404, "not_found");
  }
  site.refused(await enter(id, undefined), 404, "not_found");
  site.accepted(await site.call(`/api/invites/${id}/cancel`, { body: {}, cookie }));
  site.refused(await own(id, phone.token), 404, "not_found");
  site.refused(await accept(id), 404, "not_found");
  assert.equal(await count("passkey"), 1);
});

test("an answer cannot be used as a passkey of its own, or changed before it is confirmed", async () => {
  const { id, code } = await invite();
  const key = authenticator();
  const { registrationId, publicKey } = site.accepted(await start(code));
  // The way in which a signed-in owner registers a passkey does not take it.
  for (const as of [undefined, cookie])
    site.refused(await site.call("/api/passkeys", { body: { registrationId, name: "x", ...key.create(publicKey.challenge) }, cookie: as }), 404, "intent_not_found");
  await assert.rejects(finishRegistration(site.env, { registrationId, ...key.create(publicKey.challenge) }, null), { code: "intent_not_found" });
  // And the other way round.
  const { registration } = site.accepted(await site.confirm({ kind: "passkey.add", name: "x" }, owner, { cookie }));
  site.refused(await finish(registration, key), 404, "intent_not_found");
  site.refused(await finish({ registrationId, publicKey: { challenge: "x" } }, key), 403, "wrong_challenge");

  site.refused(await accept(id), 409, "not_pending");
  site.accepted(await finish({ registrationId, publicKey }, key));
  // Someone with access to the database puts in another passkey.
  const attacker = authenticator();
  const before = (await site.row("invite", id))!;
  const { passkey } = JSON.parse(before.body);
  await site.edit("invite", id, { passkey: { ...passkey, id: attacker.id } }, { forge: true });
  site.refused(await accept(id), 404, "not_found");
  await site.put(before);
  // The content changes between the question and the answer.
  const { id: intent, publicKey: question } = site.accepted(await site.call("/api/intents", { body: { kind: "passkey.accept", inviteId: id }, cookie }));
  await site.edit("invite", id, { code: "AAA-AAA" });
  site.refused(await site.call(`/api/intents/${intent}/confirm`, { body: owner.get(question.challenge), cookie }), 409, "changed");
  assert.equal(await count("passkey"), 1);
});

test("nothing is added once the passkey behind the session is gone", async () => {
  const { id, code } = await invite();
  const phone = await answer(code);
  const second = site.accepted(await site.confirm({ kind: "passkey.add", name: "Second" }, owner, { cookie })).registration;
  const spare = authenticator();
  site.accepted(await site.register(second, spare, { cookie }));
  const other = site.cookieOf(await site.confirm({ kind: "sign_in" }, spare));
  site.accepted(await site.confirm({ kind: "passkey.remove", passkeyId: owner.id }, spare, { cookie: other }));
  site.refused(await accept(id, spare), 401, "no_session");
  site.refused(await enter(id, phone.token), 409, "not_pending");
  site.refused(await site.confirm({ kind: "sign_in" }, phone.key), 403, "unknown_passkey");
});

test("the owner names the device next to the link, or when confirming it", async () => {
  // Typed before the new device starts: its password manager shows the name as well.
  const first = await invite();
  site.accepted(await call(first.id, "Think"));
  site.accepted(await call(first.id, " ThinkBook\u202e "));
  const started = site.accepted(await start(first.code, "Chrome on Windows"));
  assert.deepEqual([started.publicKey.user.name, started.publicKey.user.displayName], ["ThinkBook", "ThinkBook"]);
  // Typing goes on while the new device makes its passkey. That must not close the link.
  const [renamed, finished] = await Promise.all([call(first.id, "ThinkBook 14"), finish(started, authenticator())]);
  site.accepted(finished);
  site.accepted(renamed);
  assert.deepEqual(site.accepted(await seen(first.id)), { status: "waiting", code: finished.body.code, name: "ThinkBook", device: "Chrome on Windows" });
  site.accepted(await call(first.id, "Too late"));
  site.accepted(await accept(first.id, owner, cookie, "ThinkBook 14"));
  assert.deepEqual(await names(), ["Test key", "ThinkBook 14"]);

  // Without a name of one's own, devices of the same kind are numbered.
  for (const name of ["Chrome on Windows", "Chrome on Windows 2", "Chrome on Windows 3"]) {
    const next = await invite();
    const options = site.accepted(await start(next.code, "Chrome on Windows"));
    assert.equal(options.publicKey.user.name, name);
    site.accepted(await finish(options, authenticator()));
    site.accepted(await accept(next.id, owner, cookie, "  "));
  }
  assert.deepEqual(await names(), ["Chrome on Windows", "Chrome on Windows 2", "Chrome on Windows 3", "Test key", "ThinkBook 14"]);

  const last = await invite();
  site.refused(await call(last.id, "x", site.cookieOf(await site.confirm({ kind: "sign_in" }, owner))), 404, "not_found");
  site.refused(await call(last.id, 5), 400, "invalid_input");
  site.refused(await site.call(`/api/invites/${last.id}/name`, { body: { name: "x" } }), 401, "no_session");
});
