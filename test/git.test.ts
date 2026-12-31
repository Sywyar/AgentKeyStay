// Connecting GitHub, signing, push tokens and tags, against a stand-in that checks what GitHub checks.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, beforeEach, test } from "node:test";
import { fakeGitHub } from "../scripts/fake-github.ts";
import { signer } from "../scripts/dev.mjs";
import { loadApp } from "../src/git/connection.ts";
import { objectId, withSignature } from "../src/git/object.ts";
import { keyLine, verifyMessage } from "../src/git/ssh.ts";
import { b64, type Authenticator } from "./helpers/authenticator.ts";
import { connectionState, newToken, seconds, startSite, type Site } from "./helpers/site.ts";

const github = fakeGitHub();
let site: Site;
let key: Authenticator;
let cookie: string;
let device: { id: string; token: string };
let publicKey: Uint8Array;

const app = github.addRepository("weather-app");
const start = github.addCommit(app, "Start", []);
const middle = github.addCommit(app, "Middle", [start]);
const head = github.addCommit(app, "Fix chart colours", [middle], "main");
const mapStart = github.addCommit(app, "Map draft", [middle]);
github.addCommit(app, "Map layers", [mapStart], "feature/map");
const forkOnly = github.addCommit(app, "From a fork", [head]);
const notes = github.addRepository("notes", { private: false });
github.addCommit(notes, "Notes", [], "main");
const fresh = github.addRepository("a-new-project");
github.addRepository("hidden", { connected: false });
github.addRepository("old", { archived: true });

const who = `${signer.name} <${signer.email}> 1790000000 +0800`;
const commit = (parents: string[], message = "Change\n", author = who) =>
  Buffer.from(`tree ${"4b825dc642cb6eb9a060e54bf8d69288fbee4904"}\n${parents.map((id) => `parent ${id}\n`).join("")}author ${author}\ncommitter ${who}\n\n${message}`);

/** The form that the connection page sends to GitHub. */
async function form() {
  const body = (await site.call("/manage/github", { cookie })).body as string;
  const plain = (text: string) => text.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
  return {
    state: /apps\/new\?state=([\w.-]+)|\/dev\/app\?state=([\w.-]+)/.exec(body)!.slice(1).find(Boolean)!,
    manifest: plain(/name="manifest" value="([^"]*)"/.exec(body)![1]!),
    withWorkflows: plain(/data-manifest="([^"]*)"/.exec(body)![1]!),
  };
}
const connect = async (code: string, state: string) => site.confirm({ kind: "github.connect", code, state }, key);

before(async () => {
  site = await startSite(github);
  publicKey = Uint8Array.from(Buffer.from(site.publicKey, "base64url"));
});
after(() => site.mf.dispose());

beforeEach(async () => {
  github.state.before = null;
  github.state.installation = { all: false, suspended: false, permissions: null, installed: true };
  github.tokens.clear();
  ({ key, cookie } = await site.setup());
  const { state, withWorkflows } = await form();
  site.accepted(await connect(github.createApp(withWorkflows), state));
  device = await site.pair(key);
});

const ask = (over: Record<string, unknown> = {}, paired = true) =>
  site.ask({ repository: "lin/weather-app", branch: "fix/login", ...over }, paired ? { token: device.token } : {});
/** A grant that is ready to use, approved with the passkey if a rule asks for it. */
async function grant(over: Record<string, unknown> = {}, paired = true) {
  const { token, answer, id } = await ask(over, paired);
  site.accepted(answer, 201);
  if (answer.body.status === "pending") site.accepted(await site.confirm({ kind: "request.approve", requestId: id }, key));
  return { token, id };
}
const sign = (token: string, bytes: Uint8Array, over: object = {}) =>
  site.call("/v1/sign", { token, body: { repository: "lin/weather-app", branch: "fix/login", commit: b64(bytes), ...over } });
async function signed(token: string, bytes: Uint8Array, over: object = {}): Promise<string> {
  const body = site.accepted(await sign(token, bytes, over));
  assert.ok(await verifyMessage(publicKey, bytes, body.signature));
  assert.equal(body.commit, await objectId("commit", withSignature(bytes, body.signature)));
  return body.commit;
}
const events = async (kind: string) =>
  (await site.db.prepare("SELECT detail FROM events WHERE kind = ? ORDER BY id").bind(kind).all<{ detail: string }>()).results.map((e) => JSON.parse(e.detail));

test("connecting needs the owner's own link, a fresh code and the passkey", async () => {
  const again = await form().catch(() => null);
  assert.equal(again, null, "a connected service offers no second app");
  site.refused(await connect("a".repeat(40), "1.x"), 403, "invalid_state");
  site.accepted(await site.call("/api/github/disconnect", { cookie, body: {} }));

  const { state, manifest, withWorkflows } = await form();
  const { default_permissions: least, ...rest } = JSON.parse(manifest);
  assert.deepEqual(least, { contents: "write" });
  assert.deepEqual(JSON.parse(withWorkflows).default_permissions, { contents: "write", workflows: "write" });
  assert.deepEqual([rest.public, rest.hook_attributes.active, rest.default_events, rest.redirect_url], [false, false, [], "https://keys.example.com/github/callback"]);

  const code = github.createApp(manifest);
  const [expires, mac] = state.split(".") as [string, string];
  for (const wrong of ["", "x", `${Number(expires) + 60}.${mac}`, `${expires}.${"A".repeat(43)}`]) {
    const answer = await connect(code, wrong);
    assert.ok(answer.status >= 400 && /invalid/.test(answer.body.error), wrong);
  }
  site.refused(await connect(code, connectionState(seconds() - 1)), 410, "state_expired");
  site.refused(await connect("b".repeat(40), state), 409, "invalid_code");
  site.refused(await connect("../../user", state), 400, "invalid_code");
  // The code alone is not enough, and neither is a session.
  site.refused(await site.call("/api/github/disconnect", { body: {} }), 401, "no_session");
  site.accepted(await connect(code, state));
  site.refused(await connect(code, state), 409, "already_connected");
  assert.deepEqual((await events("github.connected")).map((e) => e.name), ["lin", "lin"]);
});

test("an app with other permissions is not accepted", async () => {
  site.accepted(await site.call("/api/github/disconnect", { cookie, body: {} }));
  const { state, manifest } = await form();
  for (const change of [{ administration: "write" }, { contents: "read" }, { secrets: "read" }]) {
    const other = { ...JSON.parse(manifest), default_permissions: { contents: "write", ...change } };
    site.refused(await connect(github.createApp(JSON.stringify(other)), state), 403, "unexpected_app");
  }
  assert.equal(await site.row("connection", "main"), null);
});

test("the proof for GitHub is made once and not used for another app", async () => {
  const proofs = new Set<string>();
  const used = async () => {
    github.proofs.length = 0;
    await grant();
    assert.ok(github.proofs.length > 0);
    for (const proof of github.proofs) proofs.add(proof);
    return proofs.size;
  };
  assert.equal(await used(), 1);
  assert.equal(await used(), 1);
  const { results } = await site.db.prepare("SELECT body FROM records").all<{ body: string }>();
  for (const proof of proofs) assert.ok(!results.some(({ body }) => body.includes(proof)), "it is not stored");

  // Another app needs its own, and without one nothing goes to GitHub.
  site.accepted(await site.call("/api/github/disconnect", { cookie, body: {} }));
  github.calls.length = 0;
  site.refused((await ask()).answer, 503, "github_not_connected");
  assert.deepEqual(github.calls, []);
  const { state, withWorkflows } = await form();
  site.accepted(await connect(github.createApp(withWorkflows), state));
  assert.equal(await used(), 2);
});

test("the proof for GitHub is replaced before it expires", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const proof = async () => (await loadApp(site.env)).token;
  const first = await proof();
  t.mock.timers.tick(470_000);
  assert.equal(await proof(), first);
  t.mock.timers.tick(20_000);
  const { exp } = JSON.parse(Buffer.from((await proof()).split(".")[1]!, "base64url").toString());
  assert.equal(exp, seconds() + 540);
});

test("the app's key is stored encrypted and tied to its record", async () => {
  const row = (await site.row("connection", "main"))!;
  const stored = JSON.parse(row.body);
  assert.doesNotMatch(row.body, /PRIVATE KEY/);
  assert.deepEqual(Object.keys(stored).sort(), ["appId", "clientId", "createdAt", "iv", "key", "owner", "slug"]);
  // Even with a valid record code, the key does not open for another app or owner.
  await site.edit("connection", "main", { owner: { id: 1, login: "eve" } });
  site.refused((await ask()).answer, 503, "github_not_connected");
  await site.put(row);
  site.accepted((await ask()).answer, 201);
  await site.edit("connection", "main", { slug: "other" }, { forge: true });
  site.refused((await ask()).answer, 503, "github_not_connected");
  assert.ok((await site.invalid()).some((e) => e.record === "connection"));
});

test("the page shows what the app can reach", async () => {
  const text = async () => ((await site.call("/manage/github", { cookie })).body as string).replace(/<script type="application[^]*$/, "");
  for (const name of ["weather-app", "notes", "a-new-project", "old"]) assert.ok((await text()).includes(`<li>${name}</li>`), name);
  assert.ok((await text()).includes(keyLine(publicKey)));
  assert.doesNotMatch(await text(), /PRIVATE KEY|ghs_/);
  assert.equal(github.tokens.size, 0, "the token for this page is given back");
  // GitHub keeps keys for logging in and keys for signing apart. Only the second kind makes a commit Verified.
  assert.doesNotMatch(await text(), /Authentication Key|>Verified</);
  github.loginKeys.push(keyLine(publicKey));
  assert.match(await text(), /added as an Authentication Key/);
  assert.doesNotMatch(await text(), />Verified</);
  github.signingKeys.push(keyLine(publicKey));
  assert.doesNotMatch(await text(), /Authentication Key/);
  assert.match(await text(), />Verified</);
  github.loginKeys.length = github.signingKeys.length = 0;
  github.state.installation.installed = false;
  assert.match(await text(), /No repositories yet/);
  github.state.before = () => new Response("{}", { status: 500 });
  assert.match(await text(), /GitHub cannot be reached/);
  github.state.before = (call) => (call.startsWith("GET /app") ? Response.json({}, { status: 401 }) : undefined);
  assert.match(await text(), /no longer works on GitHub/);
  github.state.before = null;
  const stranger = (await site.call("/manage/github")).body as string;
  assert.match(stranger, /sign_in/);
  assert.doesNotMatch(stranger, /weather-app|agentkeystay-\d|state=/);
});

test("a damaged entry in the log does not take the pages with it", async () => {
  await site.db.prepare("INSERT INTO events (at, kind, detail) VALUES (1, 'commit.signed', '{}'), (9000000000000000, 'device.added', '{}'), (-9000000000000000, 'device.added', '{}')").run();
  for (const path of ["/manage", "/manage/log"]) assert.match((await site.call(path, { cookie })).body as string, /9999-12-31 23:59 UTC/, path);
});

test("rules can be set for every repository that the app can use", async () => {
  const page = async () => (await site.call("/manage/repositories", { cookie })).body as string;
  const names = async () => [...(await page()).matchAll(/data-repository="[^"]*"[^>]*><span>([^<]+)</g)].map(([, name]) => name);
  const before = await names();
  assert.ok(before.includes("lin/weather-app"));
  assert.ok(!before.includes("lin/old"), "an archived repository cannot be used");
  const added = Array.from({ length: 230 }, (_, i) => github.addRepository("more-" + i));
  assert.equal((await names()).length, before.length + 230);
  assert.equal(github.tokens.size, 0, "the token for this page is given back");
  github.repositories.splice(github.repositories.indexOf(added[0]!), 230);

  const connection = async () => (await site.call("/manage/github", { cookie })).body as string;
  assert.doesNotMatch(await connection(), /All repositories/);
  github.state.installation.all = true;
  assert.match(await connection(), /<li>All repositories · \d+<\/li>/);
  github.state.installation.all = false;

  // Without GitHub, the known repositories can still be changed.
  site.accepted(await site.confirm({ kind: "rule.set", repositories: [{ id: "77", name: "lin/known" }], modes: { tag: "never" } }, key, { cookie }));
  github.state.before = () => new Response("{}", { status: 500 });
  assert.match(await page(), /GitHub cannot be reached/);
  assert.ok((await names()).includes("lin/known"));
  github.state.before = null;
  assert.match((await site.call("/manage/repositories")).body as string, /sign_in/);
});

test("the owner sees facts from GitHub, not from the agent", async () => {
  const { id, answer } = await ask({ repository: "LIN/Weather-App", branch: "main", headTitle: "Lie", defaultBranch: false, private: false }, false);
  site.accepted(answer, 201);
  const { subject, action } = JSON.parse((await site.row("request", id))!.body);
  assert.equal(action, "temporary");
  assert.deepEqual(subject, {
    repository: "lin/weather-app", repositoryId: app.id, private: true, branch: "main", defaultBranch: true, head, headTitle: "Fix chart colours", permissions: ["sign"],
  });
  const next = await ask({ branch: "new/branch", permissions: ["push", "sign"] });
  assert.equal(next.answer.body.status, "approved");
  const other = JSON.parse((await site.row("request", next.id))!.body).subject;
  assert.deepEqual([other.head, other.defaultBranch, other.permissions], [null, false, ["sign", "push"]]);
  assert.equal((await ask({ branch: "main" })).answer.body.status, "pending");
  assert.equal(github.tokens.size, 0, "no GitHub token is left open");
});

test("repositories that cannot be used all look the same", async () => {
  for (const repository of ["lin/none", "lin/hidden", "lin/old", "eve/weather-app", "lin/..", "lin/a/b", "lin", "lin/weather-app?x", "", null])
    site.refused((await ask({ repository })).answer, 404, "repository_not_available");
  github.state.installation.suspended = true;
  github.calls.length = 0;
  site.refused((await ask()).answer, 404, "repository_not_available");
  assert.deepEqual(github.calls, ["GET /repos/lin/weather-app/installation"]);
  github.state.installation.suspended = false;
  // The app must be installed on the account of the owner who connected it.
  github.state.before = (call) =>
    call.endsWith("/installation") ? Response.json({ id: 77, app_id: github.state.app!.id, account: { id: 1, login: "lin" }, permissions: {}, suspended_at: null }) : undefined;
  site.refused((await ask()).answer, 404, "repository_not_available");
  github.state.before = null;
  github.state.installation = { all: false, suspended: false, permissions: { contents: "read", metadata: "read" }, installed: true };
  site.refused(await site.call("/v1/token", { ...(await grantBefore()), body: { access: "push" } }), 404, "repository_not_available");
  github.state.before = () => new Response("down", { status: 503 });
  site.refused((await ask()).answer, 502, "github_unavailable");
});
const grantBefore = async () => {
  const saved = github.state.installation.permissions;
  github.state.installation.permissions = null;
  const { token } = await grant({ permissions: ["sign", "push"] });
  github.state.installation.permissions = saved;
  return { token };
};

test("requests that make no sense are refused before anyone is asked", async () => {
  const cases: [Record<string, unknown>, number, string][] = [
    [{ branch: "a b" }, 400, "invalid_name"],
    [{ branch: undefined }, 400, "invalid_name"],
    [{ permissions: [] }, 400, "invalid_permissions"],
    [{ permissions: ["tag"] }, 400, "invalid_permissions"],
    [{ permissions: ["sign", "sign"] }, 400, "invalid_permissions"],
    [{ permissions: ["sign", "workflow"] }, 400, "invalid_permissions"],
    [{ permissions: "sign" }, 400, "invalid_permissions"],
    [{ type: "git.initial" }, 409, "repository_not_empty"],
    [{ type: "git.initial", repository: "lin/a-new-project", permissions: ["push"] }, 400, "invalid_permissions"],
    [{ type: "git.tag", tag: "v1", commit: "abc" }, 400, "invalid_commit_id"],
    [{ type: "git.tag", tag: "v 1", commit: head }, 400, "invalid_name"],
    [{ type: "git.tag", tag: "v1", commit: "c".repeat(40) }, 409, "commit_not_on_github"],
    [{ type: "git.tag", tag: "v1", commit: forkOnly }, 409, "commit_not_on_github"],
  ];
  for (const [over, status, error] of cases) site.refused((await ask(over)).answer, status, error);
  github.state.installation.permissions = { contents: "write", metadata: "read" };
  site.refused((await ask({ permissions: ["sign", "push", "workflow"] })).answer, 403, "workflow_not_enabled");
});

test("commits are signed when they continue the history of the repository", async () => {
  const { token } = await grant();
  const first = await signed(token, commit([head]));
  // Local commits that GitHub does not have yet, then a merge, then a rebase onto the middle of another branch.
  const second = await signed(token, commit([first], "Second\n"));
  await signed(token, commit([second, mapStart], "Merge\n"));
  await signed(token, commit([second, forkOnly], "Merge a contribution\n"));
  await signed(token, commit([mapStart], "On another branch\n"));
  await signed(token, commit([start], "On an old commit\n"));
  assert.deepEqual((await events("commit.signed")).slice(0, 2).map((e) => [e.commit, e.repository, e.branch, e.client]), [
    [first, "lin/weather-app", "fix/login", "Study desktop"], [second, "lin/weather-app", "fix/login", "Study desktop"],
  ]);
  assert.equal(JSON.parse((await site.row("grant", (await site.db.prepare("SELECT id FROM records WHERE kind = 'grant'").first<{ id: string }>())!.id))!.body).signed, 6);

  const elsewhere = github.repositories[1]!.branches.get("main")!;
  for (const parent of ["d".repeat(40), forkOnly, elsewhere]) site.refused(await sign(token, commit([parent])), 409, "unknown_parent");
  // The result would follow the other repository's history just as well.
  for (const parents of [[head, elsewhere], [first, "d".repeat(40)], [elsewhere, head]]) site.refused(await sign(token, commit(parents)), 409, "unknown_parent");
  site.refused(await sign(token, commit([])), 400, "unsupported_commit");
  // The service remembers for one repository only.
  const other = await grant({ repository: "lin/notes", branch: "draft" });
  site.refused(await sign(other.token, commit([first]), { repository: "lin/notes", branch: "draft" }), 409, "unknown_parent");
  assert.equal(github.tokens.size, 0);
});

test("the same commit gets the same signature again without being counted twice", async () => {
  const { token, id } = await grant();
  const bytes = commit([head]);
  const [one, ...others] = await Promise.all(Array.from({ length: 4 }, () => sign(token, bytes)));
  for (const other of others) assert.deepEqual(other.body, one!.body);
  assert.equal((await events("commit.signed")).length, 1);
  assert.equal(JSON.parse((await site.row("grant", id))!.body).signed, 1);
  // It still needs a grant that is alive.
  site.accepted(await site.call("/v1/grants/end", { method: "POST", token }));
  site.refused(await sign(token, bytes), 403, "grant_ended");
  const next = await grant();
  assert.deepEqual((await sign(next.token, bytes)).body, one!.body);
});

test("commits signed at the same time are all counted", async () => {
  const { token, id } = await grant();
  const answers = await Promise.all(["A\n", "B\n", "C\n"].map((message) => sign(token, commit([head], message))));
  const done = answers.filter(({ status }) => status === 200);
  for (const { status, body } of answers) assert.ok(status === 200 || body.error === "conflict", JSON.stringify(body));
  assert.ok(done.length >= 1);
  assert.equal(JSON.parse((await site.row("grant", id))!.body).signed, done.length);
  assert.equal((await events("commit.signed")).length, done.length);
});

test("a grant signs only what it was given for", async () => {
  const { token, id } = await grant();
  site.refused(await sign(token, commit([head]), { branch: "main" }), 403, "target_mismatch");
  site.refused(await sign(token, commit([head]), { repository: "lin/notes" }), 403, "target_mismatch");
  site.refused(await sign(token, commit([head]), { repository: undefined }), 403, "target_mismatch");
  site.refused(await sign(token, commit([head], "x\n", who.replace("Lin", "Eve"))), 403, "identity_mismatch");
  site.refused(await sign(token, commit([head]), { commit: "***" }), 400, "invalid_input");
  site.refused(await sign(token, commit([head], "x".repeat(66000))), 413, "too_large");
  site.refused(await sign(token, commit([head], "x".repeat(140000))), 413, "too_large");
  site.refused(await sign(newToken(), commit([head])), 401, "invalid_token");
  site.refused(await sign(device.token, commit([head])), 401, "invalid_token");
  // A branch that is on GitHub has everything a tag needs, except the permission.
  site.refused(await site.call("/v1/tag", { token: (await grant({ branch: "feature/map" })).token, body: {} }), 403, "not_permitted");
  site.refused(await site.call("/v1/token", { token, body: { access: "read" } }), 403, "not_permitted");
  const push = await grant({ permissions: ["push"] });
  site.refused(await sign(push.token, commit([head])), 403, "not_permitted");

  site.accepted(await site.call("/api/signing/pause", { cookie, body: {} }));
  site.refused(await sign(token, commit([head])), 403, "signing_paused");
  site.accepted(await site.confirm({ kind: "signing.resume" }, key, { cookie }));
  site.accepted(await site.call(`/api/grants/${id}/revoke`, { cookie, body: {} }));
  site.refused(await sign(token, commit([head])), 403, "grant_ended");
  assert.equal((await events("commit.signed")).length, 0);
});

test("a grant that ends while GitHub answers gives nothing", async () => {
  const revoke = (id: string, when: RegExp) => {
    github.state.before = async (call) => {
      if (!when.test(call)) return;
      github.state.before = null;
      site.accepted(await site.call(`/api/grants/${id}/revoke`, { cookie, body: {} }));
    };
  };
  const one = await grant();
  revoke(one.id, /graphql/);
  site.refused(await sign(one.token, commit([mapStart])), 403, "grant_ended");
  assert.equal((await events("commit.signed")).length, 0);

  const two = await grant({ permissions: ["push"] });
  revoke(two.id, /access_tokens/);
  site.refused(await site.call("/v1/token", { token: two.token, body: { access: "push" } }), 403, "grant_ended");
  assert.equal(github.tokens.size, 0, "the unused token is given back");

  const three = await grant({ type: "git.tag", tag: "v9", commit: head });
  revoke(three.id, /graphql/);
  site.refused(await site.call("/v1/tag", { token: three.token, body: {} }), 403, "grant_ended");
  assert.equal(app.tags.has("v9"), false);
});

test("a forged memory of signed commits is not believed", async () => {
  const { token } = await grant();
  const first = await signed(token, commit([head]));
  const row = (await site.db.prepare("SELECT * FROM records WHERE kind = 'signature'").first<any>())!;
  assert.equal(row.lookup, `${app.id}.${first}`);
  await site.put({ ...row, id: "forged", lookup: `${app.id}.${"d".repeat(40)}` });
  site.refused(await sign(token, commit(["d".repeat(40)])), 409, "unknown_parent");
  assert.ok((await site.invalid()).some((e) => e.record === "signature"));
});

test("an empty repository gets exactly one first commit, approved each time", async () => {
  const over = { type: "git.initial", repository: "lin/a-new-project", branch: "main", permissions: ["sign", "push"] };
  const at = { repository: "lin/a-new-project", branch: "main" };
  assert.equal((await ask(over)).answer.body.status, "pending");
  const { token } = await grant(over);
  site.refused(await sign(token, commit([head]), at), 400, "unsupported_commit");
  const bytes = commit([], "Start\n");
  const first = await signed(token, bytes, at);
  assert.equal(await signed(token, bytes, at), first);
  site.refused(await sign(token, commit([], "Another start\n"), at), 403, "grant_used");
  // The next commit follows it, still before the first push. Any branch could become the default one now.
  for (const branch of ["main", "next"]) assert.equal((await ask({ ...at, branch })).answer.body.status, "pending");
  const next = await grant(at);
  await signed(next.token, commit([first]), at);
  site.refused(await sign(next.token, commit([]), at), 400, "unsupported_commit");
  assert.equal(fresh.branches.size, 0);
});

test("the grant for a first commit is of no use once the repository has one", async () => {
  const over = { type: "git.initial", repository: "lin/a-new-project", branch: "main", permissions: ["sign", "push"] };
  const at = { repository: "lin/a-new-project", branch: "main" };
  const [used, late] = [await grant(over), await grant(over)];
  await signed(used.token, commit([], "Start\n"), at);
  const push = (token: string) => site.call("/v1/token", { token, body: { access: "push" } });
  site.accepted(await push(used.token));
  github.tokens.clear();
  fresh.branches.set("main", github.addCommit(fresh, "Start"));
  try {
    site.refused(await push(used.token), 403, "grant_used");
    site.refused(await sign(late.token, commit([], "Another start\n"), at), 409, "repository_not_empty");
    assert.equal(github.tokens.size, 0, "every token was given back");
  } finally {
    fresh.branches.clear();
  }
});

test("push tokens reach one repository and only what was approved", async () => {
  const { token } = await grant({ permissions: ["sign", "push"] });
  const read = site.accepted(await site.call("/v1/token", { token, body: { access: "read" } }));
  const push = site.accepted(await site.call("/v1/token", { token, body: { access: "push" } }));
  assert.deepEqual(github.tokens.get(read.token), { permissions: { contents: "read" }, repositories: [app.id] });
  assert.deepEqual(github.tokens.get(push.token), { permissions: { contents: "write" }, repositories: [app.id] });
  assert.ok(push.expiresAt > Date.now() / 1000 && push.expiresAt <= Date.now() / 1000 + 3600);
  site.refused(await site.call("/v1/token", { token, body: { access: "workflow" } }), 403, "not_permitted");
  site.refused(await site.call("/v1/token", { token, body: { access: "admin" } }), 400, "invalid_access");

  const asked = await ask({ permissions: ["sign", "push", "workflow"] });
  assert.equal(asked.answer.body.status, "pending");
  const workflow = await grant({ permissions: ["sign", "push", "workflow"] });
  const given = site.accepted(await site.call("/v1/token", { token: workflow.token, body: { access: "workflow" } }));
  assert.deepEqual(github.tokens.get(given.token)!.permissions, { contents: "write", workflows: "write" });
  assert.deepEqual((await events("token.issued")).map((e) => e.access), ["read", "push", "workflow"]);
  github.state.installation.permissions = { contents: "write", metadata: "read" };
  site.refused(await site.call("/v1/token", { token: workflow.token, body: { access: "workflow" } }), 403, "workflow_not_enabled");
  const { results } = await site.db.prepare("SELECT body FROM records").all<{ body: string }>();
  assert.ok(!results.some(({ body }) => body.includes("ghs_")), "GitHub tokens are not stored");
});

test("one request for several repositories signs in each of them and nowhere else", async () => {
  const targets = [{ repository: "lin/notes", branch: "draft" }, { repository: "LIN/Weather-App", branch: "fix/login" }];
  github.calls.length = 0;
  const { token, answer, id } = await ask({ targets, permissions: ["sign", "push"] }, false);
  site.accepted(answer, 201);
  assert.equal(github.calls.filter((call) => call.endsWith("/installation")).length, 1, "the app is looked up once");
  assert.equal(github.calls.length, 1 + 3 * targets.length, github.calls.join("\n"));
  const { subject, others } = JSON.parse((await site.row("request", id))!.body);
  assert.deepEqual([subject, ...others].map((s) => [s.repository, s.repositoryId, s.branch, s.private, s.permissions]), [
    ["lin/notes", notes.id, "draft", false, ["sign", "push"]], ["lin/weather-app", app.id, "fix/login", true, ["sign", "push"]],
  ]);
  site.accepted(await site.confirm({ kind: "request.approve", requestId: id }, key));

  const notesHead = notes.branches.get("main")!;
  await signed(token, commit([head]));
  site.accepted(await sign(token, commit([notesHead]), { repository: "lin/notes", branch: "draft" }));
  assert.deepEqual((await events("commit.signed")).slice(-2).map((e) => [e.repository, e.branch]), [["lin/weather-app", "fix/login"], ["lin/notes", "draft"]]);
  // The pairs belong together, and each history counts for its own repository.
  site.refused(await sign(token, commit([head]), { repository: "lin/weather-app", branch: "draft" }), 403, "target_mismatch");
  site.refused(await sign(token, commit([head]), { repository: "lin/notes", branch: "fix/login" }), 403, "target_mismatch");
  site.refused(await sign(token, commit([head]), { repository: "lin/notes", branch: "draft" }), 409, "unknown_parent");

  const reach = async (repository?: string) => site.call("/v1/token", { token, body: { access: "push", repository } });
  for (const [name, { id: repositoryId }] of [["lin/notes", notes], ["lin/weather-app", app]] as const) {
    const given = site.accepted(await reach(name));
    assert.deepEqual(github.tokens.get(given.token), { permissions: { contents: "write" }, repositories: [repositoryId] });
    github.tokens.delete(given.token);
  }
  for (const other of [undefined, "lin/a-new-project", "eve/notes"]) site.refused(await reach(other), 403, "target_mismatch");
});

test("a request for several repositories names the one that is the problem", async () => {
  const one = (repository: unknown, branch: unknown = "task/one") => ({ repository, branch });
  for (const name of ["lin/none", "lin/hidden", "lin/old", "eve/weather-app"]) {
    const { status, body } = (await ask({ targets: [one("lin/notes"), one(name), one("lin/weather-app")] })).answer;
    assert.deepEqual([status, body], [404, { error: "repository_not_available", about: name }]);
  }
  assert.equal(github.tokens.size, 0, "no GitHub token is left open");
  const names = Array.from({ length: 11 }, (_, i) => one("lin/weather-app", "task/" + i));
  site.accepted((await ask({ targets: names.slice(1) })).answer, 201);
  for (const targets of [names, [], "lin/notes", {}, null, [one("lin/notes"), one("LIN/notes")]]) site.refused((await ask({ targets })).answer, 400, "invalid_input");
  for (const targets of [[null], [one("lin/notes"), one("lin/weather-app", "a b")]]) site.refused((await ask({ targets })).answer, 400, "invalid_name");
  // Only branches can be asked for together.
  site.refused((await ask({ type: "git.initial", targets: [one("lin/a-new-project")] })).answer, 409, "repository_not_empty");
});

test("a repository that was replaced under the same name is refused", async () => {
  const { token } = await grant({ permissions: ["sign", "push"] });
  const id = app.id;
  app.id = 5555;
  site.refused(await site.call("/v1/token", { token, body: { access: "push" } }), 404, "repository_not_available");
  app.id = id;
});

test("a tag is created once, signed, and never replaces another", async () => {
  const over = { type: "git.tag", tag: "v1.4.0", commit: middle };
  const asked = await ask(over);
  assert.equal(asked.answer.body.status, "pending");
  const { subject } = JSON.parse((await site.row("request", asked.id))!.body);
  assert.deepEqual([subject.tag, subject.head, subject.headTitle, subject.branch, subject.permissions], ["v1.4.0", middle, "Middle", "main", ["tag"]]);

  const { token, id } = await grant(over);
  site.refused(await sign(token, commit([head])), 403, "not_permitted");
  site.refused(await site.call("/v1/token", { token, body: { access: "push" } }), 403, "not_permitted");
  // The answer gets lost after GitHub stored the tag object. The next attempt continues.
  github.state.before = (call) => (call.endsWith("/git/refs") ? new Response("", { status: 500 }) : undefined);
  site.refused(await site.call("/v1/tag", { token, body: {} }), 502, "github_unavailable");
  github.state.before = null;
  const done = site.accepted(await site.call("/v1/tag", { token, body: {} }));
  assert.deepEqual(site.accepted(await site.call("/v1/tag", { token, body: {} })), done);
  assert.equal(app.tags.get("v1.4.0"), done.object);
  const stored = github.tagObjects.get(done.object)!;
  const [name, ...rest] = stored.message.split("\n");
  const { createdAt } = JSON.parse((await site.row("grant", id))!.body);
  const content = Buffer.from(`object ${middle}\ntype commit\ntag v1.4.0\ntagger ${signer.name} <${signer.email}> ${createdAt} +0000\n\nv1.4.0\n`);
  assert.equal(name, "v1.4.0");
  assert.ok(await verifyMessage(publicKey, content, rest.join("\n")));
  assert.equal((await events("tag.signed")).length, 1);
  assert.equal(github.tokens.size, 0);

  site.refused((await ask(over)).answer, 409, "tag_exists");
  // Someone else creates the tag between approval and publishing.
  const late = await grant({ ...over, tag: "v2" });
  app.tags.set("v2", "e".repeat(40));
  site.refused(await site.call("/v1/tag", { token: late.token, body: {} }), 409, "tag_exists");
  assert.equal(app.tags.get("v2"), "e".repeat(40));
  assert.equal((await events("tag.signed")).length, 1, "nothing was signed for it");
});

test("clients learn whom they sign for", async () => {
  const expected = { ...signer, publicKey: keyLine(publicKey) };
  assert.deepEqual(site.accepted(await site.call("/v1/signer", { token: device.token })), expected);
  assert.deepEqual(site.accepted(await site.call("/v1/signer", { token: (await grant()).token })), expected);
  for (const token of [undefined, newToken(), "x"]) assert.equal((await site.call("/v1/signer", { token })).status, 401);
});

test("the overview leads through the steps of a new service until the first signature", async () => {
  const current = async () => {
    const { body } = await site.call("/manage", { cookie });
    return /aria-current="step"[^]*?<b>([^<]+)<\/b>/.exec(body as string)?.[1] ?? null;
  };
  const banner = async () => /class="banner waiting"><h2>([^<]+)/.exec((await site.call("/manage/github", { cookie })).body as string)?.[1] ?? null;
  assert.deepEqual([await current(), await banner()], ["GitHub", null]);
  const keys = github.signingKeys.length;
  github.signingKeys.push(keyLine(publicKey));
  try {
    assert.deepEqual([await current(), await banner()], ["Sign the first commit", "Next: Sign the first commit"]);
    site.accepted(await site.call(`/api/devices/${device.id}/remove`, { cookie, body: {} }));
    assert.deepEqual([await current(), await banner()], ["Pair a computer", "Next: Pair a computer"]);

    // What is in use can be revoked before the first signature as well.
    device = await site.pair(key);
    const { token, id } = await grant();
    assert.ok(((await site.call("/manage", { cookie })).body as string).includes(`/api/grants/${id}/revoke`));
    await signed(token, commit([head]));
    assert.deepEqual([await current(), await banner()], [null, null]);

    // The log forgets, but an older service does not start again.
    await site.db.prepare("DELETE FROM events").run();
    assert.equal(await current(), "Sign the first commit");
    await site.edit("device", device.id, { createdAt: seconds() - 31 * 86400 });
    assert.equal(await current(), null);
  } finally {
    github.signingKeys.length = keys;
  }
});

test("the keys page shows the fingerprint that ssh-keygen computes, and to the owner only", async () => {
  const { stdout } = spawnSync("ssh-keygen", ["-lf", "-"], { input: keyLine(publicKey) + "\n", encoding: "utf8" });
  const fingerprint = /SHA256:[\w+/]+/.exec(stdout)![0];
  const body = async () => (await site.call("/manage/keys", { cookie })).body as string;
  assert.ok((await body()).includes(`<code>${fingerprint}</code>`));
  assert.doesNotMatch(await body(), /Last used/);
  await signed((await grant()).token, commit([head]));
  assert.match(await body(), /Last used/);
  const stranger = (await site.call("/manage/keys")).body as string;
  assert.match(stranger, /sign_in/);
  assert.doesNotMatch(stranger, /SHA256:|ssh-ed25519/);
});
