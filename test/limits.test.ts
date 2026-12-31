// What strangers can do in a minute, and that it does not get in the way of the owner.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fakeGitHub } from "../scripts/fake-github.ts";
import { network } from "../src/api/limits.ts";
import { cleanup } from "../src/core/cleanup.ts";
import { LIMITS } from "../src/core/types.ts";
import type { Authenticator } from "./helpers/authenticator.ts";
import { digestOf, newToken, ORIGIN, seconds, startSite, type Site } from "./helpers/site.ts";

const github = fakeGitHub();
const app = github.addRepository("app");
github.addCommit(app, "Start", [], "main");
let site: Site;
let key: Authenticator;
let cookie: string;
let device: string;

before(async () => {
  site = await startSite(github, true);
  ({ key, cookie } = await site.setup());
  const page = (await site.call("/manage/github", { cookie })).body as string;
  const manifest = /name="manifest" value="([^"]*)"/.exec(page)![1]!.replaceAll("&quot;", '"');
  site.accepted(await site.confirm({ kind: "github.connect", code: github.createApp(manifest), state: /state=([\w.-]+)/.exec(page)![1]! }, key, { cookie }));
  ({ token: device } = await site.pair(key));
});
after(() => site.mf.dispose());

const times = async (count: number, run: () => Promise<{ status: number; body: any }>) => {
  const seen: Record<string, number> = {};
  for (let i = 0; i < count; i++) {
    const { status, body } = await run();
    const name = status < 400 ? "ok" : String(body.error);
    seen[name] = (seen[name] ?? 0) + 1;
  }
  return seen;
};

test("one address can only try so often without a token or session", async () => {
  const address = "203.0.113.7";
  const signIn = (options = {}) => site.call("/api/intents", { body: { kind: "sign_in" }, address, ...options });
  assert.deepEqual(await times(LIMITS.attempts + 3, signIn), { ok: LIMITS.attempts, too_many_attempts: 3 });
  // Everything that a stranger can write counts together, whatever else is sent along.
  const pairing = (token?: string) => site.call("/v1/pairings", { body: { tokenDigest: digestOf(newToken()) }, address, token });
  for (const answer of [await pairing(), await pairing("aks_x"), (await site.ask({}, { address })).answer, await site.call("/api/setup/start", { body: { code: "x" }, address })])
    site.refused(answer, 429, "too_many_attempts");
  // The owner's browser and computers go on from the same address, and so does everyone else.
  site.accepted(await signIn({ cookie }));
  site.accepted((await site.ask({ repository: "lin/app" }, { token: device, address })).answer, 201);
  assert.equal((await site.call("/", { address })).status, 200);
  site.accepted(await signIn({ address: "203.0.113.8" }));
});

test("the count starts again after a minute", async () => {
  const address = "203.0.113.20";
  const signIn = () => site.call("/api/intents", { body: { kind: "sign_in" }, address });
  const row = () => site.db.prepare("SELECT * FROM attempts ORDER BY ends_at DESC, count DESC LIMIT 1").first<{ key: string; count: number; ends_at: number }>();
  await site.db.prepare("DELETE FROM attempts").run();
  await times(LIMITS.attempts + 5, signIn);
  const full = (await row())!;
  assert.equal(full.count, LIMITS.attempts, "refused attempts write nothing");
  assert.ok(full.ends_at > seconds() && full.ends_at <= seconds() + 60);
  assert.ok(!JSON.stringify(full).includes("203.0"), "the address is not stored");
  await site.db.prepare("UPDATE attempts SET ends_at = ?").bind(seconds()).run();
  site.accepted(await signIn());
  const next = (await row())!;
  assert.deepEqual([next.key, next.count], [full.key, 1]);
  assert.ok(next.ends_at >= seconds() + 58);

  await site.db.prepare("INSERT INTO attempts (key, count, ends_at) VALUES ('old', 1, ?)").bind(seconds() - 1).run();
  await cleanup(site.env);
  const { results } = await site.db.prepare("SELECT key FROM attempts").all();
  assert.deepEqual(results, [{ key: full.key }]);
});

test("attempts at the same moment are all counted", async () => {
  const signIn = () => site.call("/api/intents", { body: { kind: "sign_in" }, address: "203.0.113.30" });
  const answers = await Promise.all(Array.from({ length: LIMITS.attempts + 10 }, signIn));
  assert.equal(answers.filter(({ status }) => status === 200).length, LIMITS.attempts);
});

test("asking and rejecting again and again is not free", async () => {
  await site.db.prepare("DELETE FROM records WHERE kind = 'pairing'").run();
  let from = 0;
  const pairing = async () => {
    const address = `198.51.100.${++from}`;
    const answer = await site.call("/v1/pairings", { body: { tokenDigest: digestOf(newToken()) }, address });
    if (answer.status === 201) site.accepted(await site.call(`/api/pairings/${answer.body.id}/reject`, { body: {}, address }));
    return answer;
  };
  assert.deepEqual(await times(2 * LIMITS.pendingUnpaired + 3, pairing), { ok: 2 * LIMITS.pendingUnpaired, too_many_pending: 3 });
  const { results } = await site.db.prepare("EXPLAIN QUERY PLAN SELECT count(*) FROM records WHERE kind = 'pairing' AND expires_at > 0").all<{ detail: string }>();
  assert.match(results[0]!.detail, /records_open \(kind=\? AND expires_at>\?\)/, "without reading what is over");
  // It is over when the first ones expire, without the owner.
  await site.db.prepare("UPDATE records SET expires_at = ? WHERE kind = 'pairing'").bind(seconds()).run();
  assert.equal((await pairing()).status, 201);
});

test("strangers cannot use up what GitHub allows", async () => {
  await site.db.prepare("DELETE FROM attempts").run();
  const targets = [...Array.from({ length: 9 }, (_, i) => ({ repository: "lin/app", branch: "b" + i })), { repository: "lin/none", branch: "x" }];
  let from = 0;
  const ask = async () => (await site.ask({ targets }, { address: `198.51.100.${++from}` })).answer;
  const allowed = LIMITS.unpairedTargets / targets.length;
  assert.deepEqual(await times(allowed, ask), { repository_not_available: allowed });
  github.calls.length = 0;
  site.refused(await ask(), 429, "too_many_attempts");
  assert.deepEqual(github.calls, []);
  site.accepted((await site.ask({ repository: "lin/app", branch: "next" }, { token: device })).answer, 201);
});

test("no address of this site leads to another one", async () => {
  for (const path of ["//evil.example.com/x", "///evil.example.com/x", "/./\\evil.example.com/x"]) {
    const switched = await site.mf.dispatchFetch(ORIGIN + path + "?lang=en", { redirect: "manual" });
    assert.equal(switched.status, 303);
    assert.match(switched.headers.get("location")!, /^\/evil/, path);
    assert.doesNotMatch((await site.call(path)).body as string, /href="\/\//, path);
  }
});

test("the addresses of one IPv6 network count together", () => {
  assert.equal(network("192.0.2.1"), "192.0.2.1");
  assert.equal(network("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2");
  assert.equal(network("2001:db8:1:2::1"), "2001:db8:1:2");
  assert.equal(network("2001:db8::1"), network("2001:db8::2"));
  assert.notEqual(network("2001:db8:1:3::1"), network("2001:db8:1:2::1"));
});
