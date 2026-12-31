// Handoffs between agents, against a stand-in for GitHub.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { after, before, beforeEach, test } from "node:test";
import { fakeGitHub } from "../scripts/fake-github.ts";
import { lock } from "../src/core/index.ts";
import { tidy } from "../src/handoff/store.ts";
import { b64, type Authenticator } from "./helpers/authenticator.ts";
import { seconds, startSite, type Site } from "./helpers/site.ts";

const github = fakeGitHub();
const app = github.addRepository("weather-app");
github.addCommit(app, "Start", [], "main");
const notes = github.addRepository("notes");
github.addCommit(notes, "Notes", [], "main");
const DAY = 86400;
let site: Site;
let key: Authenticator;
let cookie: string;
let device: { id: string; token: string };

before(async () => {
  site = await startSite(github);
});
after(() => site.mf.dispose());

beforeEach(async () => {
  github.state.before = null;
  github.tokens.clear();
  await site.db.exec("DELETE FROM handoffs");
  ({ key, cookie } = await site.setup());
  const page = (await site.call("/manage/github", { cookie })).body as string;
  const manifest = /name="manifest" value="([^"]*)"/.exec(page)![1]!.replaceAll("&quot;", '"');
  site.accepted(await site.confirm({ kind: "github.connect", code: github.createApp(manifest), state: /state=([\w.-]+)/.exec(page)![1]! }, key));
  device = await site.pair(key);
});

const ask = (over: object = {}, paired = true) => site.ask({ type: "handoff", repository: "lin/weather-app", branch: undefined, permissions: undefined, ...over }, paired ? { token: device.token } : {});
const approve = async (id: string) => site.accepted(await site.confirm({ kind: "request.approve", requestId: id }, key));
const rule = async (modes: object) => site.accepted(await site.confirm({ kind: "rule.set", repositories: "all", modes }, key, { cookie }));
const read = (token: string, version?: number | string, repository = "lin/weather-app", name?: string) =>
  site.call("/v1/handoff?" + new URLSearchParams({ repository, ...(name !== undefined && { name }), ...(version !== undefined && { version: String(version) }) }), { token });
const save = (token: string, text: unknown, base: unknown = 0, repository = "lin/weather-app", name?: unknown) => site.call("/v1/handoff", { token, body: { repository, name, base, text } });
const limit = (name: string, value: unknown) => site.call("/api/handoff/settings", { cookie, body: { name, value } });
const events = async (kind: string) =>
  (await site.db.prepare("SELECT detail FROM events WHERE kind = ? ORDER BY id").bind(kind).all<{ detail: string }>()).results.map((e) => JSON.parse(e.detail));
const stored = async () => (await site.db.prepare("SELECT repository_id AS id, name, version FROM handoffs ORDER BY repository_id, name, version").all<{ id: number; name: string; version: number }>())
  .results.map(({ id, name, version }) => `${id === app.id ? "app" : "notes"} ${name === "main" ? "" : name + " "}${version}`);
/** A token that may use the handoff of a repository. */
const access = async (repository = "lin/weather-app") => {
  const { answer, token } = await ask({ repository });
  assert.equal(site.accepted(answer, 201).status, "approved");
  return token;
};

test("agents on paired computers leave progress for each other without asking", async () => {
  const token = await access("lin/Weather-App");
  assert.deepEqual(site.accepted(await read(token)), { name: "main", version: 0, versions: [], others: [] });
  assert.deepEqual(site.accepted(await save(token, "# Goal\r\n\r\n- 完成夜间模式 🌙\tdone")), { name: "main", version: 1 });
  const other = await site.pair(key, "Laptop");
  const { token: second, answer } = await site.ask({ type: "handoff", repository: "lin/weather-app" }, { token: other.token });
  assert.equal(answer.body.status, "approved");
  const found = site.accepted(await read(second, undefined, "LIN/weather-app"));
  assert.deepEqual([found.version, found.client, found.text], [1, "Study desktop", "# Goal\n\n- 完成夜间模式 🌙\tdone"]);
  assert.ok(Math.abs(found.savedAt - seconds()) < 5);
  assert.deepEqual(site.accepted(await save(second, "Finished", 1)), { name: "main", version: 2 });
  const latest = site.accepted(await read(token));
  assert.deepEqual([latest.text, latest.client, latest.versions.map((one: any) => [one.version, one.client])], ["Finished", "Laptop", [[2, "Laptop"], [1, "Study desktop"]]]);
  assert.match(site.accepted(await read(token, 1)).text, /^# Goal/);
  site.refused(await read(token, 3), 404, "handoff_no_version");
  for (const wrong of ["0", "x", "1.5", ""]) site.refused(await read(token, wrong), 400, "invalid_input");
  assert.deepEqual(await events("handoff.saved"), [
    { client: "Study desktop", repository: "lin/weather-app", branch: "", handoff: "main" }, { client: "Laptop", repository: "lin/weather-app", branch: "", handoff: "main" }]);
  assert.equal(github.tokens.size, 0, "tokens for GitHub are given back");
});

test("nothing is lost when two agents save", async () => {
  const token = await access();
  await save(token, "First");
  // A repeated call after a lost answer, whatever version it was based on.
  assert.deepEqual(site.accepted(await save(token, "First")), { name: "main", version: 1 });
  assert.deepEqual(site.accepted(await save(token, "Second", 1)), { name: "main", version: 2 });
  assert.deepEqual(site.accepted(await save(token, "Second", 1)), { name: "main", version: 2 });
  for (const base of [0, 1, 3, "2", undefined, null]) site.refused(await save(token, "Third", base), 409, "handoff_changed");
  const both = await Promise.all(["Mine", "Yours"].map((text) => save(token, text, 2)));
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409]);
  assert.deepEqual(await stored(), ["app 1", "app 2", "app 3"]);
});

test("a temporary environment needs the owner once, and the rules count", async () => {
  const { answer, token, id } = await ask({ duration: DAY, client: "Sandbox" }, false);
  assert.equal(site.accepted(answer, 201).status, "pending");
  site.refused(await read(token), 403, "request_pending");
  const page = (await site.call("/r/" + id)).body as string;
  for (const shown of ["Allow access to the handoff?", "lin/weather-app", "Read and write the handoff", "24 h", "Not paired"]) assert.ok(page.includes(shown), shown);
  assert.doesNotMatch(page, /Sign commits|Branch|Latest commit/);
  await approve(id);
  site.accepted(await save(token, "From the cloud"));
  const overview = (await site.call("/manage", { cookie })).body as string;
  assert.match(overview, /<h2>weather-app<\/h2><p>Handoffs<\/p>/);
  assert.doesNotMatch(/class="hooks"[^]*?<\/ul>/.exec(overview)![0], /signed/i);

  await rule({ temporary: "auto" });
  assert.equal((await ask({}, false)).answer.body.status, "approved");
  await rule({ handoff: "ask" });
  for (const paired of [true, false]) assert.equal((await ask({}, paired)).answer.body.status, "pending");
  await rule({ handoff: "never" });
  for (const paired of [true, false]) site.refused((await ask({}, paired)).answer, 403, "refused_by_rule");
  // A request for a branch does not get around that.
  site.refused((await site.ask({ repository: "lin/weather-app", permissions: ["sign", "handoff"] }, { token: device.token })).answer, 403, "refused_by_rule");
  assert.equal((await site.ask({ repository: "lin/weather-app", permissions: ["sign"] }, { token: device.token })).answer.status, 201);
  site.refused((await ask({ repository: "eve/app" })).answer, 404, "repository_not_available");
});

test("one approval can cover signing and the handoff in several repositories", async () => {
  const targets = [{ repository: "lin/weather-app", branch: "fix/map" }, { repository: "lin/notes", branch: "fix/map" }];
  const { token, id } = await site.ask({ repository: undefined, branch: undefined, targets, permissions: ["sign", "push", "handoff"] });
  assert.match((await site.call("/r/" + id)).body, /Read and write the handoff/);
  await approve(id);
  site.accepted(await save(token, "App"));
  site.accepted(await save(token, "Notes", 0, "lin/notes"));
  assert.equal(site.accepted(await read(token, undefined, "lin/notes")).text, "Notes");
  site.refused(await read(token, undefined, "lin/other"), 403, "target_mismatch");
  assert.deepEqual((await events("handoff.saved")).map((e) => e.repository), ["lin/weather-app", "lin/notes"]);
});

test("a stranger with the name of a paired computer is not mistaken for it", async () => {
  await save(await access(), "From the desk");
  const { id, token } = await ask({ client: "Study desktop" }, false);
  await approve(id);
  site.accepted(await save(token, "From a stranger", 1));
  const { client, paired, versions, others } = site.accepted(await read(token));
  assert.deepEqual([client, paired, versions.map((one: any) => one.paired), others], ["Study desktop", false, [false, true], []]);
  assert.deepEqual((await events("handoff.saved")).map((e) => e.paired), [undefined, false]);
  for (const path of ["/manage/handoff", `/manage/handoff?r=${app.id}`, "/manage/log"]) assert.match((await site.call(path, { cookie })).body as string, /Study desktop[^]{0,60}Not paired/, path);
  // Nobody can turn this around in the database.
  await site.db.exec("UPDATE handoffs SET paired = 1 WHERE version = 2");
  site.refused(await read(token), 409, "handoff_unreadable");
});

test("a grant allows only what it was given for", async () => {
  const token = await access();
  site.refused(await read(token, undefined, "lin/notes"), 403, "target_mismatch");
  site.refused(await site.call("/v1/handoff", { token }), 403, "target_mismatch");
  for (const wanted of ["read", "push", "workflow"]) site.refused(await site.call("/v1/token", { token, body: { access: wanted } }), 403, "not_permitted");
  const commit = b64("tree " + "a".repeat(40) + "\n");
  site.refused(await site.call("/v1/sign", { token, body: { repository: "lin/weather-app", branch: "", commit } }), 403, "not_permitted");
  for (const path of ["/v1/tag", "/v1/packages/sign"]) assert.ok((await site.call(path, { token, body: {} })).status >= 403, path);

  const { token: signing } = await site.ask({ repository: "lin/weather-app" }, { token: device.token });
  for (const answer of [await read(signing), await save(signing, "Text")]) site.refused(answer, 403, "not_permitted");
  site.refused(await read(device.token), 401, "invalid_token");
  site.accepted(await site.call("/api/signing/pause", { cookie, body: {} }));
  site.refused(await read(token), 403, "signing_paused");
  site.accepted(await site.confirm({ kind: "signing.resume" }, key, { cookie }));
  site.accepted(await site.call("/v1/grants/end", { token, body: {} }));
  for (const answer of [await read(token), await save(token, "Text")]) site.refused(answer, 403, "grant_ended");
  assert.deepEqual(await stored(), []);
});

test("only plain text without credentials is accepted, up to the limit", async () => {
  const token = await access();
  const wrong: [unknown, string][] = [
    [undefined, "handoff_not_text"], [7, "handoff_not_text"], ["a\0b", "handoff_not_text"], ["\u001b[2J", "handoff_not_text"], ["\ud800", "handoff_not_text"], ["", "handoff_empty"], [" \n\t", "handoff_empty"],
    ...["-----BEGIN OPENSSH PRIVATE KEY-----", "ghp_" + "a1".repeat(18), "github_pat_" + "a".repeat(60), "aks_" + "A".repeat(43), "sk-ant-api03-" + "x".repeat(40), "AKIA" + "A1".repeat(8), "npm_" + "b".repeat(36)]
      .map((secret): [string, string] => [`Use this:\n${secret}\nand go on`, "handoff_secret"]),
  ];
  for (const [text, error] of wrong) site.refused(await save(token, text), 400, error);
  // What an agent would read and the owner would not see.
  for (const [hidden, about] of [["\u{e0070}\u{e0075}", "U+E0070"], ["\u202e", "U+202E"], ["\u2066", "U+2066"], ["\u200b", "U+200B"], ["\u2063", "U+2063"], ["\ufeff", "U+FEFF"], ["\u{e0101}", "U+E0101"], ["\u3164", "U+3164"]]) {
    const refusal = await save(token, `Done: login page.${hidden}`);
    assert.deepEqual([refusal.status, refusal.body], [400, { error: "handoff_hidden", about }]);
  }
  // Text about such things is fine.
  assert.equal(site.accepted(await save(token, "Set GITHUB_TOKEN, a ghp_ token or an sk- key, in the settings. See task-runner-with-a-long-name-for-testing. 👩‍💻 ❤️ می‌خواهم")).version, 1);
  const line = "- \"quoted\" \\ 夜间模式\n";
  const full = line.repeat(Math.floor((256 * 1024) / Buffer.byteLength(line)));
  assert.equal(site.accepted(await save(token, full, 1)).version, 2);
  assert.equal(site.accepted(await read(token)).text, full);
  const refusal = await save(token, "x".repeat(256 * 1024 + 1), 2);
  assert.deepEqual([refusal.status, refusal.body], [413, { error: "handoff_too_large", about: "256 KB" }]);
  site.accepted(await limit("size", 512));
  assert.equal(site.accepted(await save(token, "\n".repeat(512 * 1024 - 1) + "x", 2)).version, 3);
  site.refused(await save(token, "x".repeat(1100 * 1024), 3), 413, "too_large");
});

test("the text is encrypted and tied to its place", async () => {
  const token = await access();
  await save(token, "A secret plan");
  await save(token, "A better plan", 1);
  await save(await access("lin/notes"), "Shopping list", 0, "lin/notes");
  const all = (await site.db.prepare("SELECT * FROM handoffs").all<Record<string, unknown>>()).results;
  assert.doesNotMatch(JSON.stringify(all), /plan|Shopping/);
  assert.equal(new Set(all.map(({ iv }) => iv)).size, 3);
  const change = async (set: string, where: string) => {
    await site.db.exec(`UPDATE handoffs SET ${set} WHERE ${where}`);
    site.refused(await read(token), 409, "handoff_unreadable");
    await site.db.exec("DELETE FROM handoffs");
    await site.db.batch(all.map((row) => site.db.prepare(`INSERT INTO handoffs (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`).bind(...Object.values(row))));
  };
  const newest = `repository_id = ${app.id} AND version = 2`;
  for (const part of ["iv", "body"]) await change(`${part} = (SELECT ${part} FROM handoffs WHERE version = 1 AND repository_id = ${app.id})`, newest);
  await change(`(iv, body) = (SELECT iv, body FROM handoffs WHERE version = 1 AND repository_id = ${app.id})`, newest); // an older text
  await change(`(iv, body) = (SELECT iv, body FROM handoffs WHERE repository_id = ${notes.id})`, newest); // from another repository
  for (const set of ["client = 'Someone'", "paired = 0", "saved_at = saved_at - 60", "repository = 'lin/other'", "body = 'A'", "iv = '!'"]) await change(set, newest);
  assert.ok((await site.invalid()).some((e) => e.record === "handoff" && e.id === `${app.id}.main.2`));

  await site.db.exec(`UPDATE handoffs SET body = 'AAAA' WHERE ${newest}`);
  site.refused(await save(token, "Blind", 1), 409, "handoff_changed");
  const page = (await site.call(`/manage/handoff?r=${app.id}`, { cookie })).body as string;
  assert.match(page, /cannot be decrypted/);
  assert.doesNotMatch(page, /data-copy="note"/);
  assert.match(site.accepted(await read(token, 1)).text, /secret plan/);
});

test("old versions and unused handoffs go when the owner wants it", async () => {
  const token = await access();
  const second = await access("lin/notes");
  site.accepted(await limit("versions", 10));
  for (let n = 0; n < 12; n++) site.accepted(await save(token, "Step " + n, n));
  await save(second, "Notes", 0, "lin/notes");
  assert.deepEqual(await stored(), [...Array.from({ length: 10 }, (_, i) => "app " + (i + 3)), "notes 1"]);
  for (const [name, value] of [["versions", 11], ["versions", "10"], ["days", 1], ["size", 1024], ["other", 10], ["__proto__", 10], [undefined, 10]] as const) site.refused(await limit(name as string, value), 400, "invalid_setting");
  site.refused(await site.call("/api/handoff/settings", { body: { name: "days", value: 0 } }), 401, "no_session");

  // A lower number counts at the next cleanup, also for repositories that nobody touches.
  site.accepted(await limit("versions", 200));
  for (let n = 12; n < 15; n++) await save(token, "Step " + n, n);
  assert.equal((await stored()).length, 14);
  site.accepted(await limit("versions", 10));
  await tidy(site.env);
  assert.deepEqual((await stored()).slice(0, 2).concat((await stored()).slice(-2)), ["app 6", "app 7", "app 15", "notes 1"]);

  const age = (days: number, id = app.id) => site.db.prepare("UPDATE handoffs SET used_at = ? WHERE repository_id = ?").bind(seconds() - days * DAY - 60, id).run();
  await age(364);
  await tidy(site.env);
  assert.equal((await stored()).length, 11);
  await age(366);
  await age(366, notes.id);
  site.accepted(await limit("days", 0));
  await tidy(site.env);
  assert.equal((await stored()).length, 11, "never means never");
  site.accepted(await limit("days", 90));
  site.accepted(await read(token)); // Reading keeps it, with its versions.
  await tidy(site.env);
  assert.deepEqual([...new Set((await stored()).map((one) => one.split(" ")[0]))], ["app"]);
  // Without the settings nobody knows what the owner wants.
  await age(400);
  await site.edit("settings", "main", { handoff: { days: 30 } }, { forge: true });
  await tidy(site.env);
  assert.equal((await stored()).length, 10);
});

test("handoffs never take the space that signing needs", async () => {
  const [token, second] = [await access(), await access("lin/notes")];
  for (let n = 0; n < 4; n++) await save(token, "Step " + n, n);
  await save(second, "Old but current", 0, "lin/notes");
  await site.db.batch([
    site.db.prepare("UPDATE handoffs SET size = 70 * 1024 * 1024, saved_at = saved_at - 100 + version WHERE repository_id = ?").bind(app.id),
    site.db.prepare("UPDATE handoffs SET size = 70 * 1024 * 1024, saved_at = saved_at - 500 WHERE repository_id = ?").bind(notes.id),
  ]);
  site.accepted(await save(token, "Step 4", 4));
  assert.deepEqual(await stored(), ["app 4", "app 5", "notes 1"], "140 MB, as another 70 would be too much");
});

test("the owner sees, compares and deletes handoffs", async () => {
  const page = async (path: string) => site.call(path, { cookie });
  assert.match((await page("/manage/handoff")).body, /No handoffs yet[^]*git keystay handoff <span class="option">--save<\/span> notes\.md<\/code>/);
  const token = await access();
  await save(token, "<script>alert(1)</script>\n  indented & more");
  await save(token, "# Next\n#1 and 2 # 3", 1);
  await save(await access("lin/notes"), "Shopping list", 0, "lin/notes");
  const list = (await page("/manage/handoff")).body as string;
  assert.equal(list.match(/<li><svg[^]*?<\/li>/g)!.length, 2);
  assert.match(list, new RegExp(`lin/weather-app</b><span class="chip">main</span><p>Version 2 · Study desktop[^]*?href="/manage/handoff\\?r=${app.id}"`));
  const current = (await page(`/manage/handoff?r=${app.id}`)).body as string;
  assert.match(current, /Version 2<\/b><span class="chip ">Latest[^]*<pre id="note" tabindex="0"><b># Next<\/b>\n#1 and 2 # 3<\/pre>[^]*Other versions[^]*Version 1/);
  const old = (await page(`/manage/handoff?r=${app.id}&v=1`)).body as string;
  assert.match(old, /chip-flag">Older[^]*Show latest[^]*<pre id="note" tabindex="0">&lt;script&gt;alert\(1\)&lt;\/script&gt;\n  indented &amp; more<\/pre>/);
  // The button on an old version is for this version only, and the one on the latest is for all of them.
  const body = (page: string) => JSON.parse(/data-post="\/api\/handoff\/remove"[^>]* data-body="([^"]+)"/.exec(page)![1]!.replaceAll("&quot;", '"'));
  assert.deepEqual([body(old), body(current)], [{ repository: app.id, name: "main", version: 1 }, { repository: app.id, name: "main" }]);
  for (const path of [`/manage/handoff?r=${app.id}&v=9`, "/manage/handoff?r=1"]) assert.match((await page(path)).body, /Run in the folder/, "back to the list");
  assert.match((await site.call(`/manage/handoff?r=${app.id}`)).body, /data-go="\/manage\/handoff"/, "signing in comes first");

  const remove = (repository: unknown, options: object = { cookie }) => site.call("/api/handoff/remove", { ...options, body: { repository } });
  site.refused(await remove(app.id, {}), 401, "no_session");
  site.refused(await remove(app.id, { cookie, origin: "https://evil.example" }), 403, "wrong_origin");
  for (const id of [undefined, "x", String(app.id), 1.5, 1]) site.refused(await remove(id), 404, "not_found");
  await save(token, "Third", 2);
  const removeOne = (version: unknown) => site.call("/api/handoff/remove", { cookie, body: { repository: app.id, version } });
  for (const version of [3, 4, 0, -1, "1", null, 1.5, [1]]) site.refused(await removeOne(version), 404, "not_found");
  assert.deepEqual(await stored(), ["app 1", "app 2", "app 3", "notes 1"]);
  site.accepted(await removeOne(1));
  site.refused(await removeOne(1), 404, "not_found");
  assert.deepEqual(await stored(), ["app 2", "app 3", "notes 1"]);
  assert.match((await page("/manage/log")).body, /Handoff deleted<\/b><span>lin\/weather-app · main · Version 1<\/span>/);
  assert.equal(site.accepted(await save(token, "Fourth", 3)).version, 4, "the others go on as before");
  site.accepted(await remove(app.id));
  assert.deepEqual(await stored(), ["notes 1"]);
  assert.deepEqual(await events("handoff.removed"), [{ repository: "lin/weather-app", handoff: "main", version: 1 }, { repository: "lin/weather-app", handoff: "main" }]);
  // Whoever still knows version 2 can start again.
  assert.deepEqual(site.accepted(await save(token, "Again", 2)), { name: "main", version: 1 });

  const settings = (await page("/manage/settings")).body as string;
  const chosen = () => [...settings.matchAll(/data-name="(\w+)">[^]*?value="(\d+)" ?selected/g)].map(([, name, value]) => [name, value]);
  assert.deepEqual(chosen(), [["count", "50"], ["versions", "50"], ["days", "365"], ["size", "256"]]);
});

test("tasks can have handoffs of their own", async () => {
  const token = await access();
  const named = (name?: string, version?: number) => read(token, version, undefined, name);
  const store = (name: unknown, text: string, base = 0) => save(token, text, base, undefined, name);
  await save(token, "Overview");
  assert.deepEqual(site.accepted(await store("login", "Login")), { name: "login", version: 1 });
  assert.deepEqual(site.accepted(await store("login", "Login works", 1)), { name: "login", version: 2 });
  for (const name of ["feature/map-layers", "夜间模式", "Fix_#12+a@b", "9", "x".repeat(64)]) assert.equal(site.accepted(await store(name, "Text of " + name)).name, name);
  // The same name in another notation, and the main one with its name.
  assert.deepEqual(site.accepted(await store("cafe\u0301", "One")), { name: "caf\u00e9", version: 1 });
  assert.equal(site.accepted(await named("caf\u00e9")).text, "One");
  assert.equal(site.accepted(await named("main")).text, "Overview");
  for (const name of ["", " ", "a b", "-x", "/x", ".x", "a\nb", "a&b", "<b>", "%41", "a\u202eb", "login\ufe0f", "a\u3164", "x".repeat(65)]) {
    site.refused(await named(name), 400, "handoff_bad_name");
    site.refused(await store(name, "Text"), 400, "handoff_bad_name");
  }
  for (const name of [7, {}, ["login"], false]) site.refused(await store(name, "Text"), 400, "handoff_bad_name");

  // Whoever reads one learns about the others, also when there is nothing under that name.
  const main = site.accepted(await named());
  assert.deepEqual(main.others.map((one: any) => one.name).sort(), ["9", "Fix_#12+a@b", "caf\u00e9", "feature/map-layers", "login", "x".repeat(64), "夜间模式"].sort());
  assert.deepEqual(Object.keys(main.others[0]).sort(), ["client", "name", "paired", "savedAt", "version"]);
  assert.equal(main.others.find((one: any) => one.name === "login").version, 2);
  const none = site.accepted(await named("other"));
  assert.deepEqual([none.name, none.version, none.others.length], ["other", 0, 8]);
  assert.deepEqual(site.accepted(await read(await access("lin/notes"), undefined, "lin/notes")).others, [], "those of another repository are not listed");

  // Each has its own versions, and a text cannot pass for that of another name.
  site.refused(await store("login", "Blind", 1), 409, "handoff_changed");
  assert.equal(site.accepted(await named("login", 1)).text, "Login");
  site.refused(await named("9", 2), 404, "handoff_no_version");
  await site.db.exec("UPDATE handoffs SET (iv, body, size, saved_at) = (SELECT iv, body, size, saved_at FROM handoffs WHERE name = 'login' AND version = 1) WHERE name = '9'");
  site.refused(await named("9"), 409, "handoff_unreadable");

  const page = async (query = "") => (await site.call("/manage/handoff" + query, { cookie })).body as string;
  const list = [...(await page()).matchAll(/<b>lin\/weather-app<\/b><span class="chip">([^<]+)</g)].map(([, name]) => name);
  assert.deepEqual([list.length, list[0]], [8, "main"]);
  const links = [...(await page()).matchAll(/href="(\/manage\/handoff\?r=[^"]+)"/g)].map(([, link]) => link!.replaceAll("&amp;", "&"));
  const special = links.find((link) => link.includes("Fix_"))!;
  assert.match((await site.call(special, { cookie })).body, /Text of Fix_#12\+a@b<\/pre>/, "every link leads to its own text");
  const login = await page(`?r=${app.id}&n=login`);
  assert.match(login, /Login works<\/pre>[^]*Version 1/);
  assert.match(login, new RegExp(`href="/manage/handoff\\?r=${app.id}&amp;n=login&amp;v=1"`));
  assert.match(await page(`?r=${app.id}&n=login&v=1`), />Login<\/pre>/);

  // Deleting one leaves the others.
  const remove = (body: object) => site.call("/api/handoff/remove", { cookie, body: { repository: app.id, ...body } });
  for (const name of ["none", "a b", 7]) assert.ok((await remove({ name })).status >= 400);
  site.accepted(await remove({ name: "login", version: 1 }));
  assert.equal((await stored()).length, 8);
  site.accepted(await remove({ name: "login" }));
  assert.equal((await stored()).length, 7);
  assert.equal(site.accepted(await named()).text, "Overview");
  assert.deepEqual(await events("handoff.removed"), [{ repository: "lin/weather-app", handoff: "login", version: 1 }, { repository: "lin/weather-app", handoff: "login" }]);
});

test("the limits count for each name", async () => {
  const token = await access();
  const store = (name: string, text: string, base = 0) => save(token, text, base, undefined, name);
  site.accepted(await limit("count", 10));
  site.accepted(await limit("versions", 10));
  await save(token, "Main");
  for (let n = 1; n < 10; n++) site.accepted(await store("task-" + n, "Text"));
  const refusal = await store("one-more", "Text");
  assert.deepEqual([refusal.status, refusal.body], [409, { error: "handoff_too_many", about: "10" }]);
  site.accepted(await save(await access("lin/notes"), "Text", 0, "lin/notes", "one-more"));
  for (let n = 1; n < 12; n++) site.accepted(await store("task-1", "Step " + n, n));
  assert.deepEqual((await stored()).filter((one) => one.includes("task-1 ")).length, 10);
  assert.equal((await stored()).length, 20, "the others keep their only version");
  await tidy(site.env);
  assert.equal((await stored()).length, 20);
  await site.db.prepare("UPDATE handoffs SET used_at = ? WHERE name <> 'task-1'").bind(seconds() - 366 * DAY).run();
  await tidy(site.env);
  assert.deepEqual([...new Set((await stored()).map((one) => one.replace(/ \d+$/, "")))], ["app task-1"]);

  // Current versions are never dropped for a new text. If they need all the space, the text is refused.
  await store("task-2", "Text");
  await site.db.exec("UPDATE handoffs SET size = 110 * 1024 * 1024 WHERE name = 'task-1' AND version = 12 OR name = 'task-2'");
  site.refused(await save(token, "Text"), 409, "handoff_no_space");
  assert.equal((await stored()).length, 11);
  // The only version of a task stays, however old it is and however many versions others have.
  await site.db.exec("UPDATE handoffs SET size = 110 * 1024 * 1024 * (version IN (1, 11)), saved_at = saved_at - 1000 * (name = 'task-2') - 12 + version");
  site.accepted(await save(token, "Text"));
  assert.deepEqual(await stored(), ["app 1", "app task-1 12", "app task-2 1"]);
});

test("handoffs from before they had names are still there", async () => {
  const sql = (name: string) => readFile(`migrations/${name}.sql`, "utf8");
  const old = new DatabaseSync(":memory:");
  old.exec(await sql("0003"));
  const saved = seconds() - 60;
  const place = [app.id, 1, "lin/weather-app", "Desk", saved] as const;
  const { iv, body } = await lock(site.env, ["agentkeystay/handoff/v1", ...place], "From before");
  old.prepare("INSERT INTO handoffs (repository_id, version, repository, client, saved_at, used_at, size, iv, body) VALUES (?, ?, ?, ?, ?, ?, 11, ?, ?)").run(...place, saved, iv, body);
  old.exec(await sql("0004"));
  old.exec("CREATE TABLE records (kind TEXT, expires_at INTEGER); CREATE INDEX records_expiry ON records (expires_at)");
  old.exec(await sql("0005"));
  const rows = old.prepare("SELECT * FROM handoffs").all() as Record<string, string | number>[];
  assert.deepEqual(rows.map((row) => [row.name, row.version]), [["main", 1]]);
  await site.db.prepare(`INSERT INTO handoffs (${Object.keys(rows[0]!)}) VALUES (${Object.keys(rows[0]!).map(() => "?")})`).bind(...Object.values(rows[0]!)).run();
  const token = await access();
  const found = site.accepted(await read(token));
  assert.deepEqual([found.text, found.version, found.client, found.paired, found.savedAt], ["From before", 1, "Desk", true, saved]);
  assert.equal(site.accepted(await save(token, "From now", 1)).version, 2);
});

test("a name that changes on GitHub does not lose the handoff", async () => {
  await save(await access(), "Before");
  app.name = "lin/forecast";
  try {
    const token = await access("lin/forecast");
    assert.equal(site.accepted(await read(token, undefined, "lin/forecast")).text, "Before");
    site.accepted(await save(token, "After " + randomBytes(4).toString("hex"), 1, "lin/forecast"));
    assert.match((await site.call("/manage/handoff", { cookie })).body, /lin\/forecast<\/b>/);
  } finally {
    app.name = "lin/weather-app";
  }
});
