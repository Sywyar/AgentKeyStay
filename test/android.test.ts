// Signing Android packages for a workflow run, against a stand-in for GitHub.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { fakeGitHub } from "../scripts/fake-github.ts";
import { loadApps } from "../src/android/apps.ts";
import { androidKey, type AndroidKey, digests, manifestOf, sections, signedBy, toSign, unsignedApk, uploadOf, type Build } from "./helpers/apk.ts";
import type { Authenticator } from "./helpers/authenticator.ts";
import { digestOf, newToken, ORIGIN, startSite, unlimited, type Site } from "./helpers/site.ts";

const github = fakeGitHub();
const app = github.addRepository("weather-app");
const start = github.addCommit(app, "Start", []);
const head = github.addCommit(app, "Release 1.4.1", [start], "main");
const notes = github.addRepository("notes");
github.addCommit(notes, "Notes", [], "main");
const android = androidKey();
const settings = {
  ANDROID_APP: "com.example.weather", ANDROID_REPOSITORY: "lin/Weather-App", ANDROID_CERTIFICATE: android.certificate.toString("base64url"), ANDROID_JWK: android.jwk,
};
// Two more apps from one other repository, each with a key of its own. The owner adds them on the management page.
const garden = github.addRepository("garden");
const planted = github.addCommit(garden, "Plant", [], "main");
const more = ["com.example.garden", "com.example.pond"].map((id) => ({ id, key: androidKey() }));
let site: Site;
let key: Authenticator;
let cookie: string;
let device: { id: string; token: string };

before(async () => {
  site = await startSite(github, false, settings);
});
after(() => site.mf.dispose());

beforeEach(async () => {
  github.state.before = null;
  github.tokens.clear();
  for (const { tags } of [app, garden]) tags.clear();
  ({ key, cookie } = await site.setup());
  const page = (await site.call("/manage/github", { cookie })).body as string;
  const manifest = /name="manifest" value="([^"]*)"/.exec(page)![1]!.replaceAll("&quot;", '"');
  site.accepted(await site.confirm({ kind: "github.connect", code: github.createApp(manifest), state: /state=([\w.-]+)/.exec(page)![1]! }, key));
  device = await site.pair(key);
});

async function rule(mode: string, over: object = { repositories: "all" }) {
  site.accepted(await site.confirm({ kind: "rule.set", modes: { package: mode }, ...over }, key, { cookie }));
}
/** Has the service sign a tag, as the owner does before a release. */
async function publish(tag: string, commit = head, repository = "lin/weather-app"): Promise<void> {
  const { token, id } = await site.ask({ type: "git.tag", repository, tag, commit }, { token: device.token });
  site.accepted(await site.confirm({ kind: "request.approve", requestId: id }, key));
  site.accepted(await site.call("/v1/tag", { token, body: {} }));
}
async function send(apk: Buffer, { tag = "android-v1.4.1", claims = {}, over = {}, identity, from = app }: { tag?: string; claims?: object; over?: Record<string, string | Buffer>; identity?: string; from?: typeof app } = {}) {
  const token = newToken();
  const answer = await site.call("/v1/packages", { token: identity ?? github.statement(from, tag, { aud: ORIGIN, ...claims }), body: uploadOf(apk, digestOf(token), over) });
  return { token, answer, id: answer.body.id as string };
}
/** What the browser does with an opened keystore: the service encrypts the key, then the owner confirms the change. */
async function seal(app: string, { certificate, pkcs8 }: Pick<AndroidKey, "certificate" | "pkcs8">) {
  const part = { app, certificate: certificate.toString("base64url") };
  const { iv, body } = site.accepted(await site.call("/api/android/seal", { cookie, body: { ...part, key: pkcs8.toString("base64url") } }));
  return { ...part, iv, key: body };
}
const at = ({ id, name }: typeof app) => ({ repository: name.includes("/") ? name : "lin/" + name, repositoryId: String(id) });
const change = (kind: string, input: object, options = { cookie }) => site.confirm({ kind: "android." + kind, ...input }, key, options);
const add = async (id: string, own: AndroidKey, repository = garden) => site.accepted(await change("add", { ...(await seal(id, own)), ...at(repository) }));
const signed = (token: string) => site.call("/v1/packages/sign", { token, body: {} });
const events = async (kind: string) =>
  (await site.db.prepare("SELECT detail FROM events WHERE kind = ? ORDER BY id").bind(kind).all<{ detail: string }>()).results.map((e) => JSON.parse(e.detail));

test("a package is signed after the owner has approved exactly this one", async () => {
  await publish("android-v1.4.1");
  const apk = unsignedApk();
  const { token, answer, id } = await send(apk);
  assert.equal(site.accepted(answer, 201).status, "pending");
  assert.equal(github.tokens.size, 0, "every token was given back");
  site.refused(await signed(token), 403, "request_pending");

  const { subject, ...request } = JSON.parse((await site.row("request", id))!.body);
  assert.deepEqual([request.type, request.action, request.deviceId, request.run, request.client], ["android.package", "package", null, "18273645501", "GitHub Actions"]);
  const { digest, ...build } = subject.app;
  assert.deepEqual(build, { id: "com.example.weather", version: "1.4.1", build: 27 });
  assert.deepEqual([subject.repository, subject.tag, subject.head, subject.headTitle, subject.branch], ["lin/weather-app", "android-v1.4.1", head, "Release 1.4.1", "main"]);
  // The page needs no session: GitHub has confirmed who asks.
  const page = (await site.call("/r/" + id)).body as string;
  for (const part of ["com.example.weather", "1.4.1", "android-v1.4.1", "Release 1.4.1", "https://github.com/lin/weather-app/actions/runs/18273645501"]) assert.ok(page.includes(part), part);
  assert.ok(!page.includes(request.code), "there is no code to compare");

  site.accepted(await site.confirm({ kind: "request.approve", requestId: id }, key));
  const body = site.accepted(await signed(token));
  const data = toSign(apk, android);
  assert.ok(signedBy(android, data, Buffer.from(body.signature, "base64url")));
  assert.equal(body.certificate, settings.ANDROID_CERTIFICATE);
  assert.ok(data.includes(Buffer.from(digest, "base64url")));
  assert.deepEqual(site.accepted(await signed(token)), body, "a repeated call gives the same signature");
  const [event, ...more] = await events("package.signed");
  assert.deepEqual([event.app, event.version, event.build, event.tag, event.commit, event.digest, more.length], ["com.example.weather", "1.4.1", 27, "android-v1.4.1", head, digest, 0]);

  // The grant is for this and nothing else.
  site.refused(await site.call("/v1/sign", { token, body: { repository: "lin/weather-app", branch: "main", commit: "" } }), 403, "not_permitted");
  site.refused(await site.call("/v1/token", { token, body: { access: "push" } }), 403, "not_permitted");
  site.refused(await site.call("/v1/tag", { token, body: {} }), 403, "not_permitted");
  site.accepted(await site.call("/v1/grants/end", { token, body: {} }));
  site.refused(await signed(token), 403, "grant_ended");
});

test("each app is signed with its own key, and only for its own repository", async () => {
  await rule("auto");
  for (const { id, key: own } of more) await add(id, own);
  await publish("v1.4.1");
  await publish("v1.4.1", planted, "lin/garden");
  const used = async () => ((await site.call("/manage/keys", { cookie })).body as string).split('class="row"').filter((row) => row.includes("data-app=\"{&quot;id"))
    .map((row) => [/<b>(.*?)<\/b>/.exec(row)![1], row.includes("Last used")]);
  await site.db.prepare("DELETE FROM events WHERE kind = 'package.signed'").run();
  assert.deepEqual(await used(), [["com.example.garden", false], ["com.example.pond", false], ["com.example.weather", false]]);
  for (const { id, key: own } of more) {
    const apk = unsignedApk({ id });
    const { token, answer } = await send(apk, { tag: "v1.4.1", from: garden });
    assert.equal(site.accepted(answer, 201).status, "approved");
    const body = site.accepted(await signed(token));
    assert.equal(body.certificate, own.certificate.toString("base64url"));
    assert.ok(signedBy(own, toSign(apk, own), Buffer.from(body.signature, "base64url")), id);
    // Its own tag and run do not help another repository to the key of this app.
    site.refused((await send(apk, { tag: "v1.4.1" })).answer, 400, "wrong_app");
  }
  site.refused((await send(unsignedApk(), { tag: "v1.4.1", from: garden })).answer, 400, "wrong_app");
  assert.deepEqual((await events("package.signed")).map((event) => event.app), more.map(({ id }) => id));

  // The page has the time for each app, and an unreadable entry in the log does no harm.
  await site.db.prepare("INSERT INTO events (at, kind, detail) VALUES (1, 'package.signed', 'x')").run();
  assert.deepEqual(await used(), [["com.example.garden", true], ["com.example.pond", true], ["com.example.weather", false]]);
});

test("a key is stored encrypted, and only for its own app and certificate", async () => {
  const [{ id, key: own }, { key: other }] = more as [typeof more[0] & {}, typeof more[0] & {}];
  await add(id, own);
  // Neither the record, nor what waited for the passkey, nor the log has the key in it.
  const { results } = await site.db.prepare("SELECT body FROM records UNION ALL SELECT detail FROM events").all<{ body: string }>();
  const all = results.map(({ body }) => body).join("\n");
  for (const secret of [own.pkcs8.toString("base64url"), own.pkcs8.toString("base64"), JSON.parse(own.jwk).d]) assert.ok(!all.includes(secret.slice(100, 180)));
  assert.ok(all.includes(own.certificate.toString("base64url")));

  await rule("auto");
  await publish("v1.4.1", planted, "lin/garden");
  const attempt = async (app = id) => {
    const { token, answer } = await send(unsignedApk({ id: app }), { tag: "v1.4.1", from: garden });
    return answer.status === 201 ? signed(token) : answer;
  };
  site.accepted(await attempt());
  // Someone who can write to the database cannot put the key under another name or change a record.
  const row = (await site.row("app", id))!;
  await site.put({ ...row, id: "com.example.pond" });
  site.refused(await attempt("com.example.pond"), 400, "wrong_app");
  await site.edit("app", id, { repositoryId: app.id }, { forge: true });
  site.refused(await attempt(), 403, "wrong_repository");
  // Even with a valid record, the key does not open with another certificate.
  await site.edit("app", id, { certificate: other.certificate.toString("base64url"), repositoryId: garden.id });
  await site.edit("app", id, {});
  const asked = async () => (await site.db.prepare("SELECT count(*) AS n FROM records WHERE kind = 'request'").first<{ n: number }>())!.n;
  const before = await asked();
  site.refused(await attempt(), 503, "android_not_configured");
  assert.equal(await asked(), before, "the owner is not asked for something that then fails");
});

test("an opened key is used again, but only as long as its record is the same", async (t) => {
  const [{ id, key: own }, { id: second, key: other }] = more as [typeof more[0] & {}, typeof more[0] & {}];
  await add(id, own);
  await add(second, other);
  const unwrap = t.mock.method(crypto.subtle, "unwrapKey");
  const { env } = site;
  const get = async (name = id) => (await loadApps(env)).find((one) => one.id === name)!.key();
  const works = async (key: CryptoKey, { spki }: AndroidKey) => signedBy({ spki } as AndroidKey, Buffer.from("x"), Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, Buffer.from("x"))));
  const first = await get();
  assert.equal(await get(), first);
  assert.ok(await works(first, own) && (await works(await get(second), other)));
  assert.equal(unwrap.mock.callCount(), 2, "once for each app");
  assert.equal(first.extractable, false);

  site.accepted(await change("replace", { ...(await seal(id, other)), ...at(garden) }));
  assert.ok(await works(await get(), other));
  assert.equal(unwrap.mock.callCount(), 3);
  // Nothing that is removed can be used, and adding it again starts anew.
  site.accepted(await change("remove", { app: id }));
  assert.deepEqual((await loadApps(env)).map((one) => one.id), [second]);
  await add(id, own);
  assert.ok(await works(await get(), own));
  assert.equal(unwrap.mock.callCount(), 4);
});

test("changing a key needs the session and the passkey", async () => {
  const [{ id, key: own }] = more as [typeof more[0] & {}];
  const target = { ...(await seal(id, own)), ...at(garden) };
  site.refused(await site.call("/api/android/seal", { body: { app: id } }), 401, "no_session");
  for (const kind of ["add", "replace", "move", "remove"]) site.refused(await change(kind, target, {} as { cookie: string }), 401, "no_session");
  site.refused(await site.confirm({ kind: "android.add", ...target }, key, { cookie, tweak: { flags: 1 } }), 403, "user_not_verified");
  assert.equal(await site.row("app", id), null);

  // Another session cannot finish what this one has started.
  const started = site.accepted(await site.call("/api/intents", { cookie, body: { kind: "android.add", ...target } }));
  const second = site.cookieOf(await site.confirm({ kind: "sign_in" }, key));
  const answer = key.get(started.publicKey.challenge);
  for (const other of [undefined, second]) assert.notEqual((await site.call(`/api/intents/${started.id}/confirm`, { cookie: other, body: answer })).status, 200);
  assert.equal(await site.row("app", id), null);
});

test("an app is added once, replaced, moved and removed", async () => {
  const [{ id, key: own }, { key: other }] = more as [typeof more[0] & {}, typeof more[0] & {}];
  const target = { ...(await seal(id, own)), ...at(garden) };
  site.refused(await change("replace", target), 404, "not_found");
  site.refused(await change("move", { app: id, ...at(garden) }), 404, "not_found");
  site.refused(await change("remove", { app: id }), 404, "not_found");
  site.accepted(await change("add", target));
  site.refused(await change("add", target), 409, "app_exists");

  await rule("auto");
  await publish("v1.4.1");
  await publish("v1.4.1", planted, "lin/garden");
  const build = async (from: typeof app) => (await send(unsignedApk({ id }), { tag: "v1.4.1", from }));
  const certificate = async (from: typeof app) => site.accepted(await signed((await build(from)).token)).certificate;
  assert.equal(await certificate(garden), own.certificate.toString("base64url"));
  site.accepted(await change("replace", { ...(await seal(id, other)), ...at(garden) }));
  assert.equal(await certificate(garden), other.certificate.toString("base64url"));

  // A grant ends its use when the app belongs to another repository.
  const { token } = await build(garden);
  site.accepted(await change("move", { app: id, ...at(app) }));
  site.refused(await signed(token), 403, "not_permitted");
  site.refused((await build(garden)).answer, 403, "wrong_repository");
  assert.equal(await certificate(app), other.certificate.toString("base64url"));
  site.accepted(await change("remove", { app: id }));
  site.refused((await build(app)).answer, 400, "wrong_app");
  assert.equal(await site.row("app", id), null);

  const log = [];
  for (const kind of ["app.added", "app.changed", "app.removed"]) log.push((await events(kind)).map((event) => [event.app, event.repository]));
  assert.deepEqual(log, [[[id, "lin/garden"]], [[id, "lin/garden"], [id, "lin/weather-app"]], [[id, "lin/weather-app"]]]);
});

test("a key from the variables works until it is replaced, and cannot come back unnoticed", async () => {
  const id = settings.ANDROID_APP;
  const fresh = androidKey();
  const target = { ...(await seal(id, fresh)), ...at(app) };
  site.refused(await change("add", target), 409, "app_exists");
  site.refused(await change("move", { app: id, ...at(garden) }), 404, "not_found");
  site.refused(await change("remove", { app: id }), 404, "not_found");
  site.accepted(await change("replace", target));
  await rule("auto");
  await publish("v1.4.1");
  const { token } = await send(unsignedApk(), { tag: "v1.4.1" });
  assert.equal(site.accepted(await signed(token)).certificate, fresh.certificate.toString("base64url"));
  // Without the new key, the service would sign with the old one again.
  site.refused(await change("remove", { app: id }), 409, "old_key_left");
});

test("a key that cannot be used is refused before anyone is asked", async () => {
  const [{ id, key: own }, { key: other }] = more as [typeof more[0] & {}, typeof more[0] & {}];
  const body = { app: id, certificate: own.certificate.toString("base64url"), key: own.pkcs8.toString("base64url") };
  const curve = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url");
  const short = generateKeyPairSync("rsa", { modulusLength: 1024 }).privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url");
  const cases: [object, string][] = [
    [{ app: "weather" }, "invalid_input"], [{ app: "com.example.<b>" }, "invalid_input"], [{ app: undefined }, "invalid_input"], [{ key: "a+b" }, "invalid_input"], [{ certificate: 7 }, "invalid_input"],
    [{ certificate: other.certificate.toString("base64url") }, "invalid_key"], [{ certificate: "MAMCAQE" }, "invalid_key"], [{ certificate: "" }, "invalid_key"], [{ key: curve }, "invalid_key"], [{ key: short }, "invalid_key"], [{ key: "AAAA" }, "invalid_key"],
  ];
  for (const [over, code] of cases) site.refused(await site.call("/api/android/seal", { cookie, body: { ...body, ...over } }), 400, code);

  const target = { ...(await seal(id, own)), ...at(garden) };
  for (const over of [{ app: "com.example.pond" }, { certificate: other.certificate.toString("base64url") }, { key: body.key }, { iv: "AAAAAAAAAAAAAAAA" }, { repository: "garden" }, { repositoryId: "0" }, { repositoryId: "x" }, { key: "" }])
    site.refused(await change("add", { ...target, ...over }), 400, "invalid_input");
  // Large keys fit, and nothing larger than that.
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 4096 });
  assert.ok(privateKey.export({ type: "pkcs8", format: "der" }).length * 4 / 3 < 12_000);
  site.refused(await change("add", { ...target, key: "A".repeat(12_001) }), 400, "invalid_input");
});

test("only grants for a package can sign one", async () => {
  const { token, answer } = await site.ask({ repository: "lin/weather-app" }, { token: device.token });
  assert.equal(site.accepted(answer, 201).status, "approved");
  site.refused(await signed(token), 403, "not_permitted");
  site.refused(await site.call("/v1/packages/sign", { body: {} }), 401, "invalid_token");
  const direct = await site.ask({ type: "android.package", repository: "lin/weather-app" }, { token: device.token });
  site.refused(direct.answer, 400, "invalid_type");
});

test("the rule for packages can allow or refuse them", async () => {
  await publish("android-v1.4.1");
  await rule("auto");
  const { token, answer } = await send(unsignedApk());
  assert.equal(site.accepted(answer, 201).status, "approved");
  site.accepted(await signed(token));
  await rule("never", { repositories: [{ id: String(app.id), name: app.name }] });
  site.refused((await send(unsignedApk())).answer, 403, "refused_by_rule");
  // What applies to strangers does not apply here.
  await rule("auto", { repositories: [{ id: String(app.id), name: app.name }] });
  site.accepted(await site.confirm({ kind: "rule.set", repositories: "all", modes: { temporary: "never" } }, key, { cookie }));
  assert.equal(site.accepted((await send(unsignedApk())).answer, 201).status, "approved");
});

test("the same request again gives the first answer, another package does not", async () => {
  await publish("android-v1.4.1");
  const { token, id } = await send(unsignedApk());
  const again = (apk: Buffer) => site.call("/v1/packages", { token: github.statement(app, "android-v1.4.1", { aud: ORIGIN }), body: uploadOf(apk, digestOf(token)) });
  assert.equal(site.accepted(await again(unsignedApk()), 201).id, id);
  site.refused(await again(unsignedApk({ after: 101 })), 409, "token_reused");
});

test("GitHub has to confirm the run, for this service and this tag", async () => {
  await publish("android-v1.4.1");
  const apk = unsignedApk();
  const at = Math.floor(Date.now() / 1000);
  const invalid: [string, object][] = [
    ["another service", { aud: "https://other.example.com" }], ["another issuer", { iss: "https://example.com" }], ["expired", { exp: at - 1 }], ["not valid yet", { nbf: at + 600 }],
    ["no run", { run_id: undefined }], ["a strange run", { run_id: '1"><script>' }], ["no commit", { sha: "main" }], ["no repository number", { repository_id: 7 }],
  ];
  for (const [what, claims] of invalid) {
    const { answer } = await send(apk, { claims });
    assert.deepEqual([answer.status, answer.body.error], [401, "invalid_job"], what);
  }
  const outside: [string, object][] = [
    ["a branch", { ref: "refs/heads/main", ref_type: "branch" }], ["a pull request", { ref: "refs/pull/7/merge", ref_type: "branch" }],
    ["a workflow from another commit", { workflow_sha: start }], ["a workflow that it calls elsewhere", { job_workflow_sha: "d".repeat(40) }], ["an own machine", { runner_environment: "self-hosted" }],
  ];
  for (const [what, claims] of outside) {
    const { answer } = await send(apk, { claims });
    assert.deepEqual([answer.status, answer.body.error], [403, "tag_run_only"], what);
  }
  const good = github.statement(app, "android-v1.4.1", { aud: ORIGIN });
  const [header, body, signature] = good.split(".") as [string, string, string];
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const none = Buffer.from(JSON.stringify({ alg: "none", kid: "actions-1" })).toString("base64url");
  const unknown = Buffer.from(JSON.stringify({ alg: "RS256", kid: "someone" })).toString("base64url");
  for (const identity of ["", "x", "a.b", `${good}.x`, `${header}.${body}.`, `${none}.${body}.`, `${unknown}.${body}.${signature}`, github.statement(app, "android-v1.4.1", { aud: ORIGIN }, other), github.statement(app, "android-v1.4.1", { aud: ORIGIN }, undefined, "RS512"), device.token, newToken()]) {
    const { answer } = await send(apk, { identity });
    assert.deepEqual([answer.status, answer.body.error], [401, "invalid_job"], identity.slice(0, 20));
  }
  site.refused((await send(apk, { claims: { repository: "lin/notes", repository_id: String(notes.id) } })).answer, 403, "wrong_repository");
  site.refused((await send(apk, { claims: { repository_id: "999" } })).answer, 404, "repository_not_available");
  github.state.before = (call) => (call === "GET /.well-known/jwks" ? new Response("{}") : null);
  site.refused((await send(apk)).answer, 502, "github_unavailable");
  assert.equal((await site.db.prepare("SELECT count(*) AS n FROM records WHERE kind = 'request' AND body LIKE '%android.package%'").first<{ n: number }>())!.n, 0);
});

test("the tag has to be signed by the owner's key, for the commit that was built", async () => {
  const apk = unsignedApk();
  site.refused((await send(apk, { claims: { sha: head, workflow_sha: head } })).answer, 409, "tag_not_signed");
  await publish("android-v1.4.1", start);
  site.refused((await send(apk, { claims: { sha: head, workflow_sha: head } })).answer, 409, "tag_not_signed");
  await publish("v1.4.1");
  app.tags.set("android-v1.4.1", app.tags.get("v1.4.1")!); // The signed object of another tag.
  site.refused((await send(apk)).answer, 409, "tag_not_signed");
  site.accepted((await send(apk, { tag: "v1.4.1" })).answer, 201);

  const object = github.tagObjects.get(app.tags.get("v1.4.1")!)!;
  const { content } = object;
  object.content = content.replace(/(BEGIN SSH SIGNATURE-----\n[^]{150})./, "$1!");
  site.refused((await send(apk, { tag: "v1.4.1" })).answer, 409, "tag_not_signed");
  object.content = content.slice(0, content.indexOf("-----BEGIN"));
  site.refused((await send(apk, { tag: "v1.4.1" })).answer, 409, "tag_not_signed");
  object.content = content.replace(" +0000", " +0100");
  site.refused((await send(apk, { tag: "v1.4.1" })).answer, 409, "tag_not_signed");
  object.content = content;
  site.accepted((await send(apk, { tag: "v1.4.1" })).answer, 201);
  // The branch was reset, so the commit is gone.
  app.branches.set("main", start);
  site.refused((await send(apk, { tag: "v1.4.1" })).answer, 409, "commit_not_on_github");
  app.branches.set("main", head);
});

test("a tag that was approved for another repository does not count", async () => {
  await rule("auto");
  // The same commit in both of them, as after a push.
  notes.commits.set(head, app.commits.get(head)!);
  notes.branches.set("release", head);
  await publish("android-v1.4.1", head, "lin/notes");
  app.tags.set("android-v1.4.1", notes.tags.get("android-v1.4.1")!);
  site.refused((await send(unsignedApk())).answer, 409, "tag_not_signed");
  notes.tags.clear();
  notes.branches.delete("release");
  app.tags.clear();
  await publish("android-v1.4.1");
  site.accepted((await send(unsignedApk())).answer, 201);
});

test("the whole version of the tag counts", async () => {
  const cases: [tag: string, right: string[], wrong: string[]][] = [
    ["v1.4.0-rc2", ["1.4.0-rc2"], ["2", "rc2", "0-rc2", "1.4.0"]], ["v11.2.0", ["11.2.0"], ["1.2.0", "2.0"]], ["1.2.0", ["1.2.0"], ["2.0"]],
    ["app2-V3.0", ["3.0"], ["2-V3.0", "0"]], ["release/v7", ["7"], ["v7"]], ["beta", ["beta"], ["a"]],
  ];
  for (const [tag, right, wrong] of cases) {
    await publish(tag);
    for (const version of right) site.accepted((await send(unsignedApk({ version }), { tag })).answer, 201);
    for (const version of wrong) site.refused((await send(unsignedApk({ version }), { tag })).answer, 400, "wrong_version");
  }
});

test("the package has to be the right app in the right version", async () => {
  await publish("android-v1.4.1");
  const cases: [Partial<Build>, string][] = [
    [{ id: "com.example.other" }, "wrong_app"], [{ version: "1.4.2" }, "wrong_version"], [{ version: "4.1" }, "wrong_version"], [{ version: ".4.1" }, "wrong_version"],
    [{ minSdk: 27 }, "package_min_sdk"], [{ debuggable: true }, "debug_package"], [{ build: 0 }, "invalid_package"], [{ twice: true }, "invalid_package"], [{ version: "1.4.1 " }, "invalid_package"], [{ id: "weather" }, "invalid_package"],
  ];
  for (const [over, code] of cases) site.refused((await send(unsignedApk(over))).answer, 400, code);
});

test("the manifest is found in packages of any size and form", async () => {
  await publish("android-v1.4.1");
  await rule("auto");
  const MB = 1024 * 1024;
  const forms: Partial<Build>[] = [{ stored: true }, { before: MB - 200, stored: true, after: 0 }, { before: 2 * MB + 5, after: 3 * MB }, { before: MB - 80 - 17, after: 0 }, { after: MB }];
  for (const form of forms) {
    const apk = unsignedApk(form);
    const { entries } = sections(apk);
    // The manifest can lie across two chunks.
    const at = entries.indexOf("AndroidManifest.xml") - 30;
    const [first, last] = [Math.floor(at / MB), Math.min(entries.length, (Math.floor(at / MB) + 2) * MB)];
    const { token, answer } = await send(apk, { over: { chunks: entries.subarray(first * MB, last) } });
    site.accepted(answer, 201);
    assert.ok(signedBy(android, toSign(apk, android), Buffer.from(site.accepted(await signed(token)).signature, "base64url")), JSON.stringify(form));
  }
});

test("what the service gets has to fit together", async () => {
  await publish("android-v1.4.1");
  await rule("auto");
  const MB = 1024 * 1024;
  const apk = unsignedApk({ after: 3 * MB });
  const { entries, directory, end } = sections(apk);
  const other = sections(unsignedApk({ after: 3 * MB, build: 99 }));
  const changed = (bytes: Buffer, at: number, value: number) => {
    const copy = Buffer.from(bytes);
    copy[at < 0 ? copy.length + at : at] = value;
    return copy;
  };
  const wrong: [string, Record<string, string | Buffer>][] = [
    ["a manifest from another build", { chunks: other.entries.subarray(0, MB) }], ["a shorter chunk", { chunks: entries.subarray(0, MB - 1) }], ["no chunk", { chunks: Buffer.alloc(0) }],
    ["the wrong chunk", { first: "1" }], ["a chunk without the manifest", { first: "1", chunks: entries.subarray(MB, 2 * MB) }], ["no number", { first: "x" }], ["a negative number", { first: "-1" }], ["half a number", { first: "0.5" }],
    ["too few digests", { digests: digests(entries).subarray(0, -64) }], ["too many digests", { digests: Buffer.concat([digests(entries), Buffer.alloc(64)]) }], ["a directory that ends early", { directory: directory.subarray(0, -1) }],
    ["a longer end", { end: Buffer.concat([end, Buffer.alloc(1)]) }], ["no end", { end: Buffer.alloc(0) }], ["another count", { end: changed(end, 8, 1) }], ["another total", { end: changed(end, 10, 1) }], ["an entry that is not counted", { end: changed(changed(end, 8, 1), 10, 1) }], ["a comment", { end: changed(end, 20, 1) }], ["the count of a longer form", { end: changed(changed(changed(changed(end, 8, 255), 9, 255), 10, 255), 11, 255) }],
    ["a manifest that is encrypted", { directory: changed(directory, 8, 1) }], ["an unknown packing", { directory: changed(directory, 10, 12) }], ["a size that is too small", { directory: changed(directory, 24, 1) }], ["a size that is too large", { directory: changed(directory, 25, 200) }],
    ["a file that is not a form", { digests: "text" }],
  ];
  for (const [what, over] of wrong) {
    const { answer } = await send(apk, { over });
    assert.deepEqual([answer.status, answer.body.error], [400, "invalid_package"], what);
  }
  for (const [what, bad] of [
    ["two manifests", unsignedApk({ more: ["AndroidManifest.xml"] })], ["no manifest", unsignedApk({ spoil: () => Buffer.alloc(0) })],
    ["a local header with another name", (() => { const copy = Buffer.from(unsignedApk()); copy[30] = 66; return copy; })()],
  ] as [string, Buffer][]) {
    const { answer } = await send(bad);
    assert.deepEqual([answer.status, answer.body.error], [400, "invalid_package"], what);
  }
  const stored = unsignedApk({ stored: true });
  site.refused((await send(stored, { over: { directory: changed(sections(stored).directory, 24, 1) } })).answer, 400, "invalid_package");
  assert.ok((await send(unsignedApk({ more: ["assets/AndroidManifest.xml", "androidmanifest.xml"] }))).answer.status === 201);
});

test("a manifest with an unusual structure is refused", async () => {
  await publish("android-v1.4.1");
  await rule("auto");
  const plain = manifestOf();
  const at = (number: number, from = 0) => plain.indexOf(Buffer.from(Uint32Array.of(number).buffer), from);
  const map = at(0x00080180);
  const put = (offset: number, value: number) => (manifest: Buffer) => {
    const copy = Buffer.from(manifest);
    copy.writeUInt32LE(value >>> 0, offset);
    return copy;
  };
  const root = map + 24;
  const attribute = (n: number) => root + 36 + 20 * n;
  /** Turns "debuggable" into an attribute that Android does not know, with this number. */
  const rename = (number: number) => (manifest: Buffer) => {
    const copy = put(map + 20, number)(manifest);
    copy.write("x", copy.indexOf(Buffer.from("debuggable", "utf16le")), "utf16le");
    return copy;
  };
  const cases: [string, (manifest: Buffer) => Buffer][] = [
    ["a wrong length", put(4, plain.length + 4)], ["strings in UTF-8", put(24, 0x100)], ["a hidden name for the version", put(map + 8, 0x01010003)], ["a second name for debuggable", put(map + 20, 0x0101021b)],
    ["a version without its namespace", put(attribute(1), 0xffffffff)], ["a version from the resources", put(attribute(1) + 12, 0x01000008)], ["a version of another type", put(attribute(0) + 12, 0x03000008)],
    ["another application ID as text", put(attribute(2) + 8, 9)], ["another version as text", put(attribute(1) + 8, 10)],
    ["a number that the package could give a meaning", rename(0x0501000f)], ["a number of the app itself", rename(0x7f010001)], ["a negative version of Android", put(at(0x00080180) + 24 + 96 + 36 + 16, 0xffffffff)],
    ["two versions", put(attribute(1) + 4, 0)], ["an application ID with a namespace", put(attribute(2), 5)], ["a string that does not exist", put(attribute(1) + 16, 99)],
    ["an unknown node", put(root, 0x00100104)], ["a node of no length", put(root + 4, 0)], ["a node past the end", put(root + 4, 0x10000)], ["a name that is not closed", (manifest) => { const cut = manifest.subarray(0, -24); return put(4, cut.length)(cut); }],
    ["nothing after the strings", (manifest) => { const cut = manifest.subarray(0, map + 24); return put(4, cut.length)(cut); }], ["only a few bytes", (manifest) => manifest.subarray(0, 20)], ["an end in the middle of a number", (manifest) => put(4, 20)(manifest.subarray(0, 20))],
  ];
  for (const [what, spoil] of cases) {
    const { answer } = await send(unsignedApk({ spoil }));
    assert.deepEqual([answer.status, answer.body.error], [400, "invalid_package"], what);
  }
  for (const spoil of [(manifest: Buffer) => manifest, rename(0), rename(0x0101ffff), put(attribute(2) + 8, 0xffffffff)]) site.accepted((await send(unsignedApk({ spoil }))).answer, 201);
});

test("a large or strange upload is refused before it is read", async () => {
  await publish("android-v1.4.1");
  const identity = github.statement(app, "android-v1.4.1", { aud: ORIGIN });
  site.refused(await site.call("/v1/packages", { token: identity, body: { first: 0 } }), 415, "form_required");
  site.refused((await send(unsignedApk(), { over: { chunks: Buffer.alloc(4 * 1024 * 1024) } })).answer, 413, "too_large");
  site.refused(await site.call("/v1/packages", { token: identity, body: "x", type: "multipart/form-data; boundary=y" }), 400, "invalid_form");
  site.refused(await site.call("/v1/packages", { method: "GET" }), 405, "method_not_allowed");
});

test("attempts from one address are limited, and a package is one attempt whatever its size", async (t) => {
  await publish("android-v1.4.1");
  await site.db.prepare("DROP TRIGGER unlimited").run();
  t.after(async () => {
    await site.db.prepare("DELETE FROM attempts").run();
    await unlimited(site.db);
  });
  const guess = () => site.call("/v1/packages", { token: "x", body: uploadOf(unsignedApk(), digestOf(newToken())), address: "203.0.113.9" });
  for (let i = 0; i < 20; i++) site.refused(await guess(), 401, "invalid_job");
  site.refused(await guess(), 429, "too_many_attempts");

  // Waiting for the owner, signing and ending are not counted.
  await site.db.prepare("DELETE FROM attempts").run();
  const { token, id } = await send(unsignedApk({ before: 5e6, after: 5e6 }));
  for (let i = 0; i < 30; i++) assert.equal(site.accepted(await site.call("/v1/requests/" + id, { token })).status, "pending");
  site.accepted(await site.confirm({ kind: "request.approve", requestId: id }, key, { cookie }));
  for (let i = 0; i < 3; i++) site.accepted(await signed(token));
  site.accepted(await site.call("/v1/grants/end", { token, body: {} }));
  assert.deepEqual((await site.db.prepare("SELECT count FROM attempts").all<{ count: number }>()).results, [{ count: 1 }]);
});

test("pages mention Android only when there is an app", async () => {
  const rules = (await site.call("/manage/rules", { cookie })).body as string;
  assert.ok(rules.includes('data-action="package"'));
  assert.ok(((await site.call("/manage/keys", { cookie })).body as string).includes("com.example.weather"));
});
