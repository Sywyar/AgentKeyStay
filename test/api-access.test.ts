import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULTS, type Action } from "../src/core/types.ts";
import type { Authenticator } from "./helpers/authenticator.ts";
import { digestOf, newToken, seconds, startSite, type Site } from "./helpers/site.ts";

let site: Site;
let key: Authenticator;
let cookie: string;

before(async () => void (site = await startSite()));
after(() => site.mf.dispose());
beforeEach(async () => void ({ key, cookie } = await site.setup()));

const post = (path: string, options = {}) => site.call(path, { body: {}, cookie, ...options });
const sign = (token: string, env?: Record<string, string>) => site.call("/test/sign", { method: "POST", token, env });
const approve = async (id: string) => site.accepted(await site.confirm({ kind: "request.approve", requestId: id }, key));
const setRules = (repositories: unknown, modes: unknown) => site.confirm({ kind: "rule.set", repositories, modes }, key, { cookie });
const [app, other] = [{ id: "1", name: "lin/app" }, { id: "2", name: "lin/other" }];
const setRule = (action: string, mode: string) => setRules([app], { [action]: mode });

test("a request token only works while its grant is live", async () => {
  const { id, token } = await site.ask();
  site.refused(await sign(token), 403, "request_pending");
  site.refused(await sign(newToken()), 401, "invalid_token");
  site.refused(await sign("nonsense"), 401, "invalid_token");
  await approve(id);
  site.accepted(await sign(token));
  site.refused(await site.call("/v1/requests/" + id, { token: newToken() }), 401, "invalid_token");
  site.refused(await site.call("/v1/requests/" + id), 401, "invalid_token");

  site.accepted(await post(`/api/grants/${id}/revoke`));
  site.accepted(await post(`/api/grants/${id}/revoke`));
  site.refused(await sign(token), 403, "grant_ended");
  assert.equal(site.accepted(await site.call("/v1/requests/" + id, { token })).grant, undefined);

  const late = await site.ask();
  await approve(late.id);
  await site.edit("grant", late.id, { expiresAt: seconds() - 1 }, { expiresAt: seconds() - 1 });
  site.refused(await sign(late.token), 403, "grant_expired");
  assert.deepEqual((await site.inspect("dashboard")).grants, []);

  const rejected = await site.ask();
  site.accepted(await site.call(`/api/requests/${rejected.id}/reject`, { body: {} }));
  site.refused(await sign(rejected.token), 403, "request_rejected");
  const expired = await site.ask();
  await site.edit("request", expired.id, { expiresAt: seconds() - 1 });
  site.refused(await sign(expired.token), 403, "request_expired");
});

test("workflow changes and temporary environments respect the rule of the branch itself", async () => {
  const device = await site.pair(key);
  await site.ask({}, { token: device.token });
  const outcome = async (over: Record<string, unknown>, token?: string) => {
    const { answer } = await site.ask(over, token ? { token } : {});
    return answer.body.status ?? answer.body.error;
  };
  const workflow = { permissions: ["sign", "push", "workflow"] };
  site.accepted(await setRule("default_branch", "never"));
  assert.equal(await outcome({ branch: "main" }), "refused_by_rule");
  assert.equal(await outcome({ branch: "main", ...workflow }, device.token), "refused_by_rule");
  assert.equal(await outcome({}), "pending");
  assert.equal(await outcome(workflow, device.token), "pending");
  assert.equal(await outcome({}, device.token), "approved");

  site.accepted(await setRule("default_branch", "auto"));
  assert.equal(await outcome({ branch: "main" }, device.token), "approved");
  assert.equal(await outcome({ branch: "main" }), "pending");
  site.accepted(await setRule("temporary", "never"));
  assert.equal(await outcome({ type: "git.tag", tag: "v1.0.0", permissions: ["tag"] }), "refused_by_rule");
  assert.equal(await outcome({ type: "git.tag", tag: "v1.0.0", permissions: ["tag"] }, device.token), "pending");
});

test("the client can end its grant or withdraw its request", async () => {
  const [one, two] = [await site.ask(), await site.ask()];
  await approve(one.id);
  for (const { token } of [one, one, two]) assert.deepEqual(site.accepted(await site.call("/v1/grants/end", { method: "POST", token })), { ended: true });
  site.refused(await sign(one.token), 403, "grant_ended");
  site.refused(await sign(two.token), 403, "request_rejected");
  site.refused(await site.confirm({ kind: "request.approve", requestId: two.id }, key), 409, "not_pending");
  site.refused(await site.call("/v1/grants/end", { method: "POST", token: newToken() }), 401, "invalid_token");
  site.refused(await site.call("/v1/grants/end", { method: "POST" }), 401, "invalid_token");
  const { events } = await site.inspect("dashboard");
  assert.equal(events.filter((e: { kind: string }) => e.kind === "grant.ended").length, 1);
});

test("signatures are counted one at a time", async () => {
  const { id, token } = await site.ask();
  await approve(id);
  assert.deepEqual((await site.inspect("sign/1", { method: "POST", token })).recorded, [true]);
  const { recorded } = await site.inspect("sign/4", { method: "POST", token });
  assert.equal(recorded.filter(Boolean).length, 1);
  const { grants, events } = await site.inspect("dashboard");
  assert.equal(grants[0].signed, 2);
  const signed = events.filter((e: { kind: string }) => e.kind === "commit.signed");
  assert.deepEqual(signed.map((e: { detail: object }) => e.detail), Array(2).fill({ repository: "lin/app", branch: "fix/login", client: "Agent", paired: false, commit: "b".repeat(40) }));
});

test("removing a computer stops its token, its grants and its waiting requests", async () => {
  const device = await site.pair(key);
  const [auto, waiting, foreign] = [await site.ask({}, { token: device.token }), await site.ask({ branch: "main" }, { token: device.token }), await site.ask()];
  await approve(foreign.id);
  assert.equal(auto.answer.body.status, "approved");
  site.accepted(await sign(auto.token));
  const started = site.accepted(await site.call("/api/intents", { body: { kind: "request.approve", requestId: waiting.id } }));

  site.accepted(await post(`/api/devices/${device.id}/remove`));
  site.refused(await sign(auto.token), 403, "grant_ended");
  assert.ok(JSON.parse((await site.row("grant", auto.id))!.body).endedAt);
  site.refused((await site.ask({}, { token: device.token })).answer, 401, "unknown_device");
  site.refused(await site.call(`/api/intents/${started.id}/confirm`, { body: key.get(started.publicKey.challenge) }), 409, "device_removed");
  site.accepted(await sign(foreign.token));
  site.refused(await post(`/api/devices/${device.id}/remove`), 404, "not_found");
  const { grants, pending, devices } = await site.inspect("dashboard");
  assert.deepEqual([grants.map((g: { id: string }) => g.id), pending, devices], [[foreign.id], [], []]);
});

test("a computer can end its own access, and nothing else can do it with a token", async () => {
  const [device, other] = [await site.pair(key), await site.pair(key)];
  const [mine, foreign] = [await site.ask({}, { token: device.token }), await site.ask({}, { token: other.token })];
  const leave = (token?: string) => site.call("/v1/unpair", { body: {}, token });
  for (const token of [undefined, newToken(), mine.token]) site.refused(await leave(token), 401, "unknown_device");
  assert.equal((await site.inspect("dashboard")).devices.length, 2);
  site.accepted(await leave(device.token));
  site.refused(await sign(mine.token), 403, "grant_ended");
  site.accepted(await sign(foreign.token));
  site.refused(await leave(device.token), 401, "unknown_device");
  const { devices, events } = await site.inspect("dashboard");
  assert.deepEqual(devices.map((d: { id: string }) => d.id), [other.id]);
  assert.ok(events.some((e: { kind: string }) => e.kind === "device.removed"));
});

test("a grant without its computer is dead even if nothing ended it", async () => {
  const device = await site.pair(key);
  const { token, id } = await site.ask({}, { token: device.token });
  await site.db.prepare("DELETE FROM records WHERE kind = 'device'").run();
  site.refused(await sign(token), 403, "device_removed");
  assert.equal(site.accepted(await site.call("/v1/requests/" + id, { token })).grant, undefined);
  assert.deepEqual((await site.inspect("dashboard")).grants, []);
});

test("rules decide what a paired computer may do", async () => {
  const { token } = await site.pair(key);
  const outcome = async (over: Record<string, unknown>, options: object = { token }) => {
    const { answer } = await site.ask(over, options);
    return answer.body.status ?? answer.body.error;
  };
  const main = { branch: "main" };
  assert.equal(await outcome({}), "approved");
  assert.equal(await outcome(main), "pending");
  site.accepted(await setRule("default_branch", "auto"));
  site.accepted(await setRule("branch", "never"));
  assert.equal(await outcome(main), "approved");
  assert.equal(await outcome({}), "refused_by_rule");
  assert.equal(await outcome({ ...main, repository: "lin/other" }), "pending"); // only for the chosen repository
  assert.equal(await outcome(main, {}), "pending"); // not paired
  assert.equal(await outcome({ ...main, permissions: ["sign", "workflow"] }), "pending");
  assert.equal(await outcome({ ...main, type: "git.tag", tag: "v1" }), "pending");
  assert.equal(await outcome({ ...main, type: "git.initial" }), "pending");
  site.accepted(await setRule("tag", "never"));
  assert.equal(await outcome({ type: "git.tag", tag: "v1" }), "refused_by_rule");
  const { rules, events } = await site.inspect("dashboard");
  assert.deepEqual(rules, { id: "main", modes: {}, repositories: { 1: { name: "lin/app", modes: { branch: "never", default_branch: "auto", tag: "never" } } } });
  assert.deepEqual(events.find((e: { kind: string }) => e.kind === "rule.changed").detail, { repository: "lin/app", action: "tag", mode: "never" });
});

test("one check changes the rules for all repositories or for several", async () => {
  const { token } = await site.pair(key);
  const outcome = async (repository: string, branch = "main") => {
    const { answer } = await site.ask({ repository, branch }, { token });
    return answer.body.status ?? answer.body.error;
  };
  const both = async (branch?: string) => [await outcome("lin/app", branch), await outcome("lin/other", branch)];
  // For all of them, including those that never asked for anything.
  site.accepted(await setRules("all", { default_branch: "auto", tag: "never" }));
  assert.deepEqual(await both(), ["approved", "approved"]);
  // What is chosen for some counts more, in both directions.
  site.accepted(await setRules([app, other], { default_branch: "ask", branch: "never" }));
  assert.deepEqual([await both(), await both("fix/login")], [["pending", "pending"], ["refused_by_rule", "refused_by_rule"]]);
  site.accepted(await setRules("all", { default_branch: "never", branch: "auto" }));
  assert.deepEqual(await both(), ["pending", "pending"]);
  // A later change keeps the other choices, and following all removes them.
  site.accepted(await setRules([other], { branch: "auto" }));
  assert.deepEqual(await both("fix/login"), ["refused_by_rule", "approved"]);
  site.accepted(await setRules([other], null));
  assert.deepEqual(await both(), ["pending", "refused_by_rule"]);
  const { rules, events } = await site.inspect("dashboard");
  assert.deepEqual(rules, { id: "main", modes: { branch: "auto", default_branch: "never", tag: "never" }, repositories: { 1: { name: "lin/app", modes: { branch: "never", default_branch: "ask" } } } });
  const log = events.filter((e: { kind: string }) => e.kind === "rule.changed").map((e: { detail: object }) => e.detail);
  assert.equal(log.length, 8);
  assert.deepEqual(log[0], { repository: "lin/other", mode: "follow" });
  const logged = (action: string, mode: string) => log.filter((d: { action?: string; mode: string }) => d.action === action && d.mode === mode);
  assert.deepEqual(logged("branch", "never"), [{ repository: "lin/app, lin/other", action: "branch", mode: "never" }]);
  assert.deepEqual(logged("tag", "never"), [{ all: true, action: "tag", mode: "never" }]);

  const many = Array.from({ length: 1000 }, (_, i) => ({ id: String(i + 10), name: `lin/${"r".repeat(20)}-${i}` }));
  site.accepted(await setRules(many, { branch: "ask" }));
  assert.equal(Object.keys((await site.inspect("dashboard")).rules.repositories).length, 1001);
  for (const wrong of [[], many.concat(app), "1", null, undefined, [{ id: "1" }], [{ id: 1, name: "lin/app" }], [{ id: "x", name: "lin/app" }], [{ id: "1", name: "<b>" }], [null]]) site.refused(await setRules(wrong, { branch: "ask" }), 400, "invalid_input");
  for (const wrong of [{}, undefined, "ask", [], { branch: "ask", tag: "always" }]) site.refused(await setRules([app], wrong), 400, "invalid_rule");
  site.refused(await setRules("all", null), 400, "invalid_rule");
});

test("rules follow a repository that gets a new name", async () => {
  const { token } = await site.pair(key);
  site.accepted(await setRules([{ id: "1", name: "lin/earlier-name" }], { branch: "ask" }));
  assert.equal((await site.ask({}, { token })).answer.body.status, "pending");
  assert.deepEqual((await site.inspect("dashboard")).rules.repositories, { 1: { name: "lin/app", modes: { branch: "ask" } } });
});

test("rules that changed after they were shown are not overwritten", async () => {
  const started = site.accepted(await site.call("/api/intents", { body: { kind: "rule.set", repositories: "all", modes: { branch: "auto" } }, cookie }));
  site.accepted(await setRules("all", { branch: "never" }));
  site.refused(await site.call(`/api/intents/${started.id}/confirm`, { body: key.get(started.publicKey.challenge), cookie }), 409, "changed");
  assert.deepEqual((await site.inspect("dashboard")).rules.modes, { branch: "never" });
});

test("a rule that does not exist is refused", async () => {
  await site.ask();
  for (const action of Object.keys(DEFAULTS) as Action[]) {
    for (const mode of ["auto", "never", "ask"]) site.accepted(await setRule(action, mode));
    site.refused(await setRule(action, "always"), 400, "invalid_rule");
  }
  for (const action of ["anything", "constructor", "__proto__"]) site.refused(await setRules([app], JSON.parse(`{"${action}":"ask"}`)), 400, "invalid_rule");
});

test("an environment that is not paired always uses the rule for temporary ones", async () => {
  const expected = [[{}, "temporary"], [{ branch: "main" }, "temporary"], [{ permissions: ["sign", "workflow"] }, "workflow"], [{ type: "git.tag", tag: "v1" }, "tag"], [{ type: "git.initial" }, "initial"]] as const;
  await site.ask();
  site.accepted(await setRule("branch", "auto"));
  site.accepted(await setRule("default_branch", "auto"));
  for (const [over, action] of expected) {
    const { id, answer } = await site.ask(over);
    assert.equal(site.accepted(answer, 201).status, "pending");
    assert.equal((await site.inspect("request/" + id)).action, action);
  }
  site.accepted(await setRule("temporary", "never"));
  site.refused((await site.ask()).answer, 403, "refused_by_rule");
});

test("what is automatic for a paired computer stays a question for others until that is opened too", async () => {
  const { token } = await site.pair(key);
  await site.ask();
  const kinds = { workflow: { permissions: ["sign", "push", "workflow"] }, tag: { type: "git.tag", tag: "v1" }, initial: { type: "git.initial" } };
  const outcome = async (over: Record<string, unknown>, options = {}) => site.accepted((await site.ask(over, options)).answer, 201).status;
  for (const [action, over] of Object.entries(kinds)) {
    assert.equal(await outcome(over, { token }), "pending", action);
    site.accepted(await setRule(action, "auto"));
    assert.equal(await outcome(over, { token }), "approved", action);
    assert.equal(await outcome(over), "pending", action);
  }
  site.accepted(await setRule("temporary", "auto"));
  for (const over of [{}, ...Object.values(kinds)]) assert.equal(await outcome(over), "approved");
  // The rule for the branch still counts, and so does each of the others.
  assert.equal(await outcome({ branch: "main" }), "pending");
  site.accepted(await setRule("tag", "ask"));
  assert.equal(await outcome(kinds.tag), "pending");
  assert.equal(await outcome({ repository: "lin/other" }), "pending");
  const { events } = await site.inspect("dashboard");
  assert.ok(events.some(({ kind, detail }: { kind: string; detail: Record<string, unknown> }) => kind === "request.approved" && detail.auto && detail.action === "temporary"));
});

test("pausing needs a session and stops everything, resuming needs a passkey", async () => {
  const { token: device } = await site.pair(key);
  const [live, waiting] = [await site.ask({}, { token: device }), await site.ask()];
  const started = site.accepted(await site.call("/api/intents", { body: { kind: "request.approve", requestId: waiting.id } }));
  site.refused(await post("/api/signing/pause", { cookie: undefined }), 401, "no_session");
  site.accepted(await post("/api/signing/pause"));

  site.refused(await sign(live.token), 403, "signing_paused");
  site.refused((await site.ask({}, { token: device })).answer, 403, "signing_paused");
  site.refused((await site.ask()).answer, 403, "signing_paused");
  site.refused(await site.confirm({ kind: "request.approve", requestId: waiting.id }, key), 403, "signing_paused");
  site.refused(await site.call(`/api/intents/${started.id}/confirm`, { body: key.get(started.publicKey.challenge) }), 403, "signing_paused");
  site.refused(await site.call("/api/signing/resume", { body: {}, cookie }).then((r) => ({ ...r, body: { error: r.body } })), 404, "page");
  site.refused(await site.confirm({ kind: "signing.resume" }, key), 401, "no_session");
  site.refused(await site.confirm({ kind: "signing.resume" }, key, { cookie, tweak: { corrupt: true } }), 403, "bad_signature");
  site.refused(await sign(live.token), 403, "signing_paused");
  // Neither deleting nor editing the record lifts the pause.
  await site.edit("settings", "main", { paused: false }, { forge: true });
  site.refused(await sign(live.token), 403, "signing_paused");
  await site.db.prepare("DELETE FROM records WHERE kind = 'settings' AND id = 'main'").run();
  site.refused(await sign(live.token), 403, "signing_paused");
  assert.equal((await site.inspect("dashboard")).settings.paused, true);

  site.accepted(await site.confirm({ kind: "signing.resume" }, key, { cookie }));
  site.accepted(await sign(live.token));
  assert.equal((await site.inspect("dashboard")).settings.paused, false);
});

test("SIGNING=off cannot be overridden from the database", async () => {
  const { token: device } = await site.pair(key);
  const [live, waiting] = [await site.ask({}, { token: device }), await site.ask()];
  for (const SIGNING of ["off", " OFF "]) {
    const env = { SIGNING };
    site.refused(await sign(live.token, env), 403, "signing_off");
    site.refused((await site.ask({}, { token: device, env })).answer, 403, "signing_off");
    site.refused(await site.confirm({ kind: "request.approve", requestId: waiting.id }, key, { env }), 403, "signing_off");
    site.refused(await site.confirm({ kind: "signing.resume" }, key, { cookie, env }), 403, "signing_off");
  }
  await site.edit("settings", "main", { paused: false, signing: "on", SIGNING: "on" });
  site.refused(await sign(live.token, { SIGNING: "off" }), 403, "signing_off");
  site.accepted(await sign(live.token));
});

const management = ["/api/grants/" + "A".repeat(22) + "/revoke", "/api/devices/" + "A".repeat(22) + "/remove", "/api/signing/pause", "/api/session/end",
  "/api/push", "/api/push/" + "A".repeat(22) + "/remove", "/api/push/" + "A".repeat(22) + "/test"];

test("management needs a valid session from this site", async () => {
  const intents = [{ kind: "rule.set", repositories: "all", modes: { branch: "ask" } }, { kind: "passkey.add", name: "x" }, { kind: "passkey.remove", passkeyId: key.id }, { kind: "signing.resume" }];
  const denied = async (as: string | undefined) => {
    for (const path of management) site.refused(await post(path, { cookie: as }), 401, "no_session");
    site.refused(await site.call("/api/push/key", { cookie: as }), 401, "no_session");
    for (const body of intents) site.refused(await site.call("/api/intents", { body, cookie: as }), 401, "no_session");
    assert.equal(await site.inspect("session", { cookie: as }), null);
  };
  await denied(undefined);
  await denied("__Host-aks=" + "A".repeat(43));
  await denied(cookie.replace("__Host-aks", "aks"));

  for (const origin of [null, "null", "https://evil.example.com", "http://keys.example.com", "https://keys.example.com:8443"])
    for (const path of [...management, "/api/intents", "/api/setup/start", "/api/passkeys", `/api/requests/${"A".repeat(22)}/reject`])
      site.refused(await post(path, { origin }), 403, "wrong_origin");
  assert.equal((await site.inspect("dashboard")).settings.paused, false);

  const started = site.accepted(await site.call("/api/intents", { body: intents[1], cookie }));
  site.refused(await site.call(`/api/intents/${started.id}/confirm`, { body: key.get(started.publicKey.challenge) }), 401, "no_session");
  const { id } = await site.inspect("session", { cookie });
  await site.edit("session", id, {}, { expiresAt: seconds() - 1 });
  await denied(cookie);
});

test("signing out ends the session", async () => {
  const out = await post("/api/session/end");
  assert.match(out.headers.get("set-cookie")!, /^__Host-aks=; Path=\/; Max-Age=0;/);
  site.refused(await post("/api/signing/pause"), 401, "no_session");
});

test("requests that are not paired cannot pile up", async () => {
  const { token: device } = await site.pair(key);
  const before = (await site.inspect("seen")).resolved;
  const answers = await Promise.all(Array.from({ length: 26 }, () => site.ask()));
  assert.equal(answers.filter((r) => r.answer.status === 201).length, 20);
  for (const { answer } of answers.filter((r) => r.answer.status !== 201)) site.refused(answer, 429, "too_many_pending");
  const during = (await site.inspect("seen")).resolved;
  assert.ok(during - before <= 26);
  site.refused((await site.ask()).answer, 429, "too_many_pending");
  assert.equal((await site.inspect("seen")).resolved, during, "refused before any outside check");
  site.accepted((await site.ask({ branch: "main" }, { token: device })).answer, 201);
  site.accepted(await site.call(`/api/requests/${answers.find((r) => r.id)!.id}/reject`, { body: {} }));
  site.accepted((await site.ask()).answer, 201);

  const pairings = await Promise.all(Array.from({ length: 22 }, () => site.call("/v1/pairings", { body: { tokenDigest: digestOf(newToken()) } })));
  assert.equal(pairings.filter((r) => r.status === 201).length, 20);
});

test("a request that is sent again gets the first answer", async () => {
  const token = newToken();
  const body = { tokenDigest: digestOf(token), branch: "main" };
  const [first, second] = [site.accepted((await site.ask(body)).answer, 201), site.accepted((await site.ask(body)).answer, 201)];
  assert.deepEqual(second, first);
  // Anything else needs its own token, also when it only asks for more.
  for (const over of [{ branch: "next" }, { duration: 86400 }, { reason: "Another one" }, { permissions: ["sign", "push", "workflow"] }])
    site.refused((await site.ask({ ...body, ...over })).answer, 409, "token_reused");
  const pairing = { name: "desk", system: "Linux", tokenDigest: digestOf(newToken()) };
  const [one, two] = [await site.call("/v1/pairings", { body: pairing }), await site.call("/v1/pairings", { body: pairing })];
  assert.deepEqual(site.accepted(two, 201), site.accepted(one, 201));
  site.refused(await site.call("/v1/pairings", { body: { ...pairing, name: "other" } }), 409, "token_reused");
});

test("one answer can be for several repositories", async () => {
  const { token: device } = await site.pair(key);
  const both = (branch = "fix/login", other = branch) => [{ repository: "lin/app", branch }, { repository: "lin/other", branch: other }];
  const status = async (targets: object[], options = { token: device }) => (await site.ask({ targets }, options)).answer.body;
  assert.equal((await status(both())).status, "approved");
  // The strictest rule of any of them counts for the whole request.
  assert.equal((await status(both("fix/login", "main"))).status, "pending");
  assert.equal((await status(both("main", "fix/login"))).status, "pending");
  site.accepted(await setRules([other], { branch: "ask" }));
  assert.equal((await status(both())).status, "pending");
  assert.equal((await status(both().slice(0, 1))).status, "approved");
  site.accepted(await setRules([other], { branch: "never" }));
  const refused = await site.ask({ targets: both() }, { token: device });
  assert.deepEqual([refused.answer.status, refused.answer.body], [403, { error: "refused_by_rule", about: "lin/other" }]);
  site.accepted(await setRules([other], null));

  // One check gives one grant, and it ends for all of them.
  const { token, answer, id } = await site.ask({ targets: both("task/one", "main") });
  assert.equal(answer.body.status, "pending");
  site.accepted(await site.confirm({ kind: "request.approve", requestId: id }, key));
  const { grants, events } = await site.inspect("dashboard");
  const mine = grants.find((g: { id: string }) => g.id === id);
  assert.deepEqual([mine.subject, ...mine.others].map((s: { repository: string; branch: string }) => [s.repository, s.branch]), [["lin/other", "main"], ["lin/app", "task/one"]]);
  assert.deepEqual(events[0].detail, { repository: "lin/other, lin/app", branch: "main, task/one", client: "Agent", paired: false, action: "temporary", auto: false });
  site.accepted(await site.call("/v1/grants/end", { method: "POST", token }));
  assert.ok(!(await site.inspect("dashboard")).grants.some((g: { id: string }) => g.id === id));
});

test("a repeated request has to be for the same repositories", async () => {
  const first = await site.ask({ targets: [{ repository: "lin/app", branch: "a" }, { repository: "lin/other", branch: "a" }] });
  const again = (targets: object[]) => site.call("/v1/requests", { body: { type: "git.branch", targets, permissions: ["sign"], tokenDigest: digestOf(first.token), client: "Agent" } });
  assert.equal(site.accepted(await again([{ repository: "lin/app", branch: "a" }, { repository: "lin/other", branch: "a" }]), 201).id, first.id);
  for (const targets of [[{ repository: "lin/app", branch: "a" }], [{ repository: "lin/app", branch: "a" }, { repository: "lin/other", branch: "b" }]]) site.refused(await again(targets), 409, "token_reused");
});

test("invalid input is refused with a code and nothing else", async () => {
  const codes: [Record<string, unknown>, number, string][] = [
    [{ type: "git.push" }, 400, "invalid_type"], [{ type: undefined }, 400, "invalid_type"],
    [{ tokenDigest: "short" }, 400, "invalid_token_digest"], [{ tokenDigest: undefined }, 400, "invalid_token_digest"],
    [{ duration: 86401 }, 400, "invalid_duration"], [{ duration: 0 }, 400, "invalid_duration"], [{ duration: "3600" }, 400, "invalid_duration"], [{ duration: 90.5 }, 400, "invalid_duration"],
    [{ reason: {} }, 400, "invalid_input"], [{ client: 5 }, 400, "invalid_input"],
    [{ repository: "lin/missing" }, 404, "repository_not_available"], [{ repository: "lin/broken" }, 500, "internal_error"],
  ];
  for (const [over, status, code] of codes) site.refused((await site.ask(over)).answer, status, code);
  const { token } = await site.ask();
  site.refused((await site.ask({ tokenDigest: digestOf(token), branch: "other" })).answer, 409, "token_reused");

  const raw = (body: string, type?: string) => site.call("/v1/requests", { body, type });
  site.refused(await raw("{}", "text/plain"), 415, "json_required");
  for (const body of ["{", "[]", "null", '"x"']) site.refused(await raw(body), 400, "invalid_json");
  site.refused(await raw(JSON.stringify({ reason: "x".repeat(17000) })), 413, "too_large");
  for (const body of [{}, { kind: "other" }, { kind: "request.approve" }, { kind: "request.approve", requestId: 5 }]) site.refused(await site.call("/api/intents", { body }), 400, "invalid_input");
  site.refused(await site.call("/api/intents", { body: { kind: "request.approve", requestId: "A".repeat(22) } }), 404, "not_found");
  site.refused(await site.call("/v1/requests"), 405, "method_not_allowed");
  assert.equal((await site.call("/v1/other")).body, "page");
});

test("cleanup removes what is over and keeps the rest", async () => {
  const { token } = await site.pair(key);
  const [old, recent, live] = [await site.ask(), await site.ask(), await site.ask({}, { token })];
  await site.call("/api/intents", { body: { kind: "sign_in" } });
  await site.edit("request", old.id, {}, { expiresAt: seconds() - 86401 });
  await site.edit("request", recent.id, {}, { expiresAt: seconds() - 3600 });
  await site.db.prepare("UPDATE records SET expires_at = 1 WHERE kind = 'intent'").run();
  await site.db.prepare("INSERT INTO events (at, kind, detail) VALUES (1, 'signing.paused', '{}')").run();
  await site.inspect("cleanup");
  assert.equal(await site.row("request", old.id), null);
  assert.ok(await site.row("request", recent.id));
  site.accepted(await sign(live.token));
  const counts = await site.db.prepare("SELECT (SELECT count(*) FROM records WHERE kind = 'intent') AS intents, (SELECT count(*) FROM events WHERE at = 1) AS events").first();
  assert.deepEqual(counts, { intents: 0, events: 0 });
  assert.ok(await site.inspect("session", { cookie }));
});
