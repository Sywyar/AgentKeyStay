// The setup command against a stand-in for Cloudflare that runs the uploaded service.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createPublicKey, verify, webcrypto } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, before, beforeEach, mock, test } from "node:test";
import { android, keysIn, readKeystore } from "../cli/android.ts";
import { setup, upgrade, type Release } from "../cli/setup.ts";
import { openTerminal, type Terminal } from "../cli/terminal.ts";
import { useLanguage } from "../cli/text.ts";
import { bundle, bundleCli } from "../scripts/build.mjs";
import { keyLine } from "../src/git/ssh.ts";
import { authenticator, type Authenticator } from "./helpers/authenticator.ts";
import { fakeCloudflare, TOKEN } from "./helpers/cloudflare.ts";

const online = globalThis.fetch;
let release: Release;
let cloud: Awaited<ReturnType<typeof fakeCloudflare>>;
const free = "https://agentkeystay.lin.workers.dev";

before(async () => {
  const { outputFiles } = await bundle({ entryPoints: ["src/index.ts"], write: false });
  const folder = new URL("../migrations/", import.meta.url).pathname;
  const names = (await readdir(folder)).sort();
  release = { version: "1.9.0", worker: outputFiles![0]!.text, migrations: await Promise.all(names.map(async (name) => ({ name, sql: await readFile(folder + name, "utf8") }))) };
});
beforeEach(async () => {
  useLanguage("en");
  cloud = await fakeCloudflare();
  mock.method(globalThis, "fetch", cloud.handle);
});
afterEach(async () => {
  mock.restoreAll();
  await cloud.stop();
});

/** Goes where Cloudflare sends the browser. What it returns is pasted instead. */
type Browser = (address: string) => Promise<string | void>;
let page = "";
const comesBack: Browser = async (address) => void (page = await (await fetch(address)).text());

/** Answers the questions in order. */
async function run(answers: string[], options: Parameters<typeof setup>[0] = {}, command: typeof setup = setup, browser: Browser = comesBack) {
  let text = "";
  const left = [...answers];
  const next = (question: string) => {
    text += question + "\n";
    assert.ok(left.length, "unexpected question: " + question);
    return left.shift()!;
  };
  let visited: Promise<string | void> | undefined;
  const terminal: Terminal = {
    say: (line) => void (text += line + "\n"),
    ask: async (question, fallback = "") => next(question) || fallback,
    askHidden: async (question) => ((text += question + "\n"), PASSWORD),
    askUnless: (question, other) => ((text += question + "\n"), Promise.race([other, visited!.then((typed) => typed ?? new Promise<string>(() => {}))])),
    browse: (url) => void (visited = browser(cloud.visit(url))),
    pause: async () => {},
    close: () => {},
  };
  const problem = await command(options, terminal, release).then(() => null, (error: Error) => error.message);
  await visited; // The page has to arrive, whatever the program does next.
  assert.ok(!text.includes(TOKEN) && !problem?.includes(TOKEN), "the access is never shown");
  assert.equal(cloud.state.access, false, "the access is always given back");
  return { text, problem, unused: left, link: /https:\/\/\S+\/setup#[\w-]{43}/.exec(text)?.[0] };
}
/** The password that every keystore here has. */
const PASSWORD = "a pass word;$1";
const create = ["1", "Lin Example", "lin@example.com", "y"];

async function post(origin: string, path: string, body: object, cookie = "") {
  const response = await cloud.handle(origin + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie }, body: JSON.stringify(body) });
  return { status: response.status, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? cookie, body: (await response.json()) as Record<string, any> };
}
async function register(link: string, passkey: Authenticator) {
  const [origin, code] = link.split("/setup#") as [string, string];
  const started = await post(origin, "/api/setup/start", { code });
  if (started.status !== 200) return started;
  return post(origin, "/api/passkeys", { registrationId: started.body.registrationId, ...passkey.create(started.body.publicKey.challenge) });
}
const binding = (name: string) => cloud.state.bindings!.find((one) => one.name === name)!;
const publicLine = () => keyLine(Buffer.from(binding("SIGNING_PUBLIC_KEY").text!, "base64url"));
const stored = async (kind: string) => (await (await cloud.database()).prepare("SELECT count(*) AS n FROM records WHERE kind = ?").bind(kind).first<{ n: number }>())!.n;

test("setup creates a service that accepts the first passkey from the link", async () => {
  const done = await run(create);
  assert.equal(done.problem, null);
  assert.deepEqual(done.unused, []);
  assert.equal(new URL(done.link!).origin, free);
  assert.doesNotMatch(done.text, /ssh-ed25519/, "the public key is only on the page");
  // One thing at a time: the link comes when the access has ended, and nothing follows it.
  assert.match(done.text, /\[1\/2\] Allow access[^]*\[2\/2\] Create the service[^]*Access to Cloudflare ended\s+Done\.[^]*\/setup#[\w-]{43}\s*$/);
  assert.equal(done.text.match(/\/setup#/g)!.length, 1);

  const answer = await register(done.link!, authenticator({ origin: free }));
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const page = await cloud.handle(free + "/manage/github", { headers: { Cookie: answer.cookie } });
  const body = await page.text();
  assert.equal(page.status, 200);
  assert.ok(body.includes(publicLine()), "the page shows the key");
  assert.match(body, /Lin Example[^]*lin@example\.com/);
  assert.equal((await register(done.link!, authenticator({ origin: free }))).status, 403, "the link works once");
  assert.equal(cloud.state.schedules.length, 1);
  assert.deepEqual(cloud.state.reachable, { free: true, domain: null });
});

test("the keys belong together and every secret is a secret", async () => {
  await run(create);
  const key = binding("SIGNING_KEY");
  assert.deepEqual([key.type, key.format, key.algorithm, key.usages], ["secret_key", "pkcs8", { name: "Ed25519" }, ["sign"]]);
  const { subtle } = webcrypto;
  const privateKey = await subtle.importKey("pkcs8", Buffer.from(key.key_base64!, "base64"), "Ed25519", false, ["sign"]);
  const publicKey = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: binding("SIGNING_PUBLIC_KEY").text! }, format: "jwk" });
  const message = Buffer.from("message");
  assert.ok(verify(null, message, publicKey, Buffer.from(await subtle.sign("Ed25519", privateKey, message))));
  const byType = (type: string) => cloud.state.bindings!.filter((one) => one.type === type).map((one) => one.name).sort();
  assert.deepEqual(byType("plain_text"), ["NAME", "ORIGIN", "SIGNER_EMAIL", "SIGNER_NAME", "SIGNING", "SIGNING_PUBLIC_KEY", "VERSION"]);
  assert.deepEqual(byType("secret_text"), ["PUSH_KEY", "RECORD_KEY", "SETUP_DIGEST", "SETUP_EXPIRES", "VAULT_KEY"]);
  for (const name of ["RECORD_KEY", "VAULT_KEY"]) assert.equal(Buffer.from(binding(name).text!, "base64url").length, 32);
  assert.ok(Math.abs(Number(binding("SETUP_EXPIRES").text) - Date.now() / 1000 - 3600) < 30);
});

test("an existing service is never replaced", async () => {
  const { link } = await run(create);
  const before = structuredClone(cloud.state.bindings);
  await register(link!, authenticator({ origin: free }));
  const again = await run([]);
  assert.match(again.problem!, /already set up: https:\/\/agentkeystay\.lin\.workers\.dev[^]*--recover/);
  assert.match((await run([], { name: "taken" })).problem!, /another Worker named taken/);
  assert.match((await run([], { name: "Bad_Name" })).problem!, /lowercase/);
  assert.equal(cloud.state.uploads, 1);
  assert.deepEqual(cloud.state.bindings, before);
  cloud.state.bindings = cloud.state.bindings!.filter((one) => one.name !== "SIGNING_KEY");
  assert.match((await run([], { recover: true })).problem!, /another Worker named agentkeystay/, "without the key it is not a service");
});

test("an interrupted setup continues with the same key and a new link", async () => {
  for (const step of ["POST /accounts/acc1/d1/database/db1/query", "PUT /accounts/acc1/workers/scripts/agentkeystay", "POST /accounts/acc1/workers/scripts/agentkeystay/subdomain"]) {
    cloud.state.before = (call) => (call === step ? "lost" : null);
    const failed = await run(cloud.state.bindings ? [] : create);
    assert.match(failed.problem!, /continues where it stopped/, step);
    assert.equal(failed.link, undefined);
  }
  cloud.state.before = null;
  const key = binding("SIGNING_KEY").key_base64;
  const done = await run([]);
  assert.equal(done.problem, null);
  assert.match(done.text, /Continue the setup of https:\/\/agentkeystay\.lin\.workers\.dev/);
  assert.equal(binding("SIGNING_KEY").key_base64, key);
  assert.deepEqual([cloud.state.uploads, cloud.state.databases.length], [1, 1]);
  const newer = await run([]);
  assert.equal((await register(done.link!, authenticator({ origin: free }))).status, 403, "only the latest link works");
  assert.equal((await register(newer.link!, authenticator({ origin: free }))).status, 200);
});

test("an upload whose answer got lost is repeated with the same key", async () => {
  const bodies: string[] = [];
  const { handle } = cloud;
  mock.restoreAll();
  mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const upload = init?.method === "PUT" && input.endsWith("/scripts/agentkeystay");
    if (upload) bodies.push(await ((init.body as FormData).get("metadata") as unknown as Blob).text());
    const response = await handle(input, init);
    if (upload && bodies.length === 1) throw new TypeError("fetch failed");
    return response;
  });
  const done = await run(create);
  assert.equal(done.problem, null);
  assert.equal(cloud.state.uploads, 2);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1], "the same key");
});

test("recovery removes every passkey, ends sessions and keeps the rest", async () => {
  assert.match((await run([], { recover: true })).problem!, /no service named agentkeystay/);
  const { link } = await run(create);
  const old = authenticator({ origin: free });
  const { cookie } = await register(link!, old);
  assert.equal((await cloud.handle(free + "/api/invites", { method: "POST", headers: { Cookie: cookie, Origin: free, "Content-Type": "application/json" }, body: "{}" })).status, 201);
  const kept = binding("SIGNING_KEY").key_base64;
  assert.match((await run(["n"], { recover: true })).problem!, /Nothing was changed/);
  assert.deepEqual([await stored("passkey"), await stored("session")], [1, 1]);

  const done = await run(["y"], { recover: true });
  assert.equal(done.problem, null);
  assert.deepEqual([await stored("passkey"), await stored("session"), await stored("invite")], [0, 0, 0]);
  assert.equal((await cloud.handle(free + "/manage", { headers: { Cookie: cookie } })).status, 303, "the old session is over");
  assert.equal((await register(link!, old)).status, 403, "the first link stays used");
  assert.equal((await register(done.link!, authenticator({ origin: free }))).status, 200);
  assert.equal(await stored("passkey"), 1);
  assert.equal(binding("SIGNING_KEY").key_base64, kept);
  assert.equal(cloud.state.uploads, 1);
});

test("a name on an own domain is checked before anything is created", async () => {
  cloud.state.domains.push({ hostname: "blog.example.com", service: "blog" });
  const done = await run(["9", "keys.elsewhere.com", "https://keys.example.com", "blog.example.com", "2", "Lin Example", "lin@example.com", "y"]);
  assert.equal(done.problem, null);
  assert.match(done.text, /blog\.example\.com already belongs to the Worker blog/);
  assert.equal(done.text.match(/This is not a number/g)!.length, 3);
  assert.equal(binding("ORIGIN").text, "https://keys.example.com");
  assert.deepEqual(cloud.state.reachable, { free: false, domain: "keys.example.com" }, "only one address works");
  assert.deepEqual(cloud.state.domains.at(-1), { hostname: "keys.example.com", service: "agentkeystay", zone_id: "zone1" });
  assert.equal((await register(done.link!, authenticator({ origin: "https://keys.example.com" }))).status, 200);
});

test("an account without a workers.dev name gets one", async () => {
  cloud.state.subdomain = null;
  const done = await run(["1", "used", "lin-example", ...create.slice(1)]);
  assert.equal(done.problem, null);
  assert.match(done.text, /This name is not available/);
  assert.equal(binding("ORIGIN").text, "https://agentkeystay.lin-example.workers.dev");
});

test("nothing is created without a yes, a valid identity and a role that allows it", async () => {
  const refused = await run(["1", "Lin <b>", "x", "Lin Example", "no address", "Lin Example", "lin@example.com", "n"]);
  assert.match(refused.problem!, /Nothing was created/);
  cloud.state.before = (call) => (call.endsWith("/settings") ? { status: 403, code: 10000, message: "Authentication error" } : null);
  assert.match((await run([])).problem!, /Cloudflare refused this\..*your role/);
  cloud.state.before = null;
  cloud.state.accounts = [];
  assert.match((await run([])).problem!, /did not give access to an account/);
  assert.deepEqual([cloud.state.databases.length, cloud.state.uploads], [0, 0]);
});

test("a database left over from a deleted service is not used again", async () => {
  await register((await run(create)).link!, authenticator({ origin: free }));
  cloud.state.bindings = null;
  assert.match((await run(create)).problem!, /holds the records of a service that was deleted/);
  assert.equal(cloud.state.uploads, 1);
});

test("a missing cleanup does not stop the setup", async () => {
  cloud.state.before = (call) => (call.endsWith("/schedules") ? { status: 400, code: 10072, message: "Too many cron triggers." } : null);
  const done = await run(create);
  assert.equal(done.problem, null);
  assert.match(done.text, /daily cleanup is off\. Cloudflare: Too many cron triggers\. \(10072\)/);
});

test("access is asked for in the browser, for this run only and for no more than needed", async () => {
  await run(create);
  const asked = Object.fromEntries(cloud.state.asked!);
  assert.deepEqual(asked.scope!.split(" "), ["workers-scripts.admin", "d1.write", "account-settings.read", "zone.read", "workers-routes.write"]);
  assert.match(asked.redirect_uri!, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.match(asked.client_id!, /^[0-9a-f]{32}$/);
  assert.deepEqual([asked.response_type, asked.code_challenge_method], ["code", "S256"]);
  for (const one of [asked.state, asked.code_challenge]) assert.match(one!, /^[\w-]{43}$/);
  assert.match(page, /Approved\. You can close this page now\./);
  await run([]);
  const again = Object.fromEntries(cloud.state.asked!);
  assert.notEqual(again.state, asked.state);
  assert.notEqual(again.code_challenge, asked.code_challenge);
  await assert.rejects(online(again.redirect_uri + "?state=" + again.state), "nothing listens any more");
});

test("the answer can be pasted, and only the right one counts", async () => {
  const done = await run(create, {}, setup, async (address) => address);
  assert.equal(done.problem, null);
  assert.ok(done.link);

  // Pages and programs that do not know the state are not heard.
  let answers: number[] = [];
  const guessed = await run([], {}, upgrade, async (address) => {
    const { origin, searchParams } = new URL(address);
    const right = searchParams.get("state");
    for (const path of ["/", "/callback", "/callback?code=x", "/callback?code=x&state=" + right!.replace(/.$/, "_"), `/other?code=x&state=${right}`]) answers.push((await fetch(origin + path)).status);
    await comesBack(address);
  });
  assert.equal(guessed.problem, null);
  assert.deepEqual(answers, [404, 404, 404, 404, 404]);
});

test("nothing happens without the full approval", async () => {
  const before = () => [cloud.state.databases.length, cloud.state.uploads];
  cloud.state.owner = "denies";
  assert.match((await run([])).problem!, /You did not approve the access\. Nothing was changed/);
  assert.match(page, /Not approved\. Nothing was changed\./);
  cloud.state.owner = "leaves out a permission";
  assert.match((await run([])).problem!, /did not give all permissions/);
  cloud.state.owner = "approves";
  cloud.state.before = (call) => (call === "POST /oauth2/token" ? { status: 400, code: 1, message: "x" } : null);
  assert.match((await run([])).problem!, /did not give access\. Nothing was changed/);
  cloud.state.before = (call) => (call === "POST /oauth2/token" ? "lost" : null);
  assert.match((await run([])).problem!, /No usable answer from Cloudflare/);
  assert.ok(!cloud.state.calls.some((call) => call.includes("/accounts")));
  assert.deepEqual(before(), [0, 0]);
});

test("the link appears also when the access cannot be ended", async () => {
  let lost = 0;
  cloud.state.before = (call) => {
    if (call !== "POST /oauth2/revoke") return null;
    if (++lost === 2) cloud.state.access = false; // Cloudflare ends it by itself later on.
    return "lost";
  };
  const done = await run(create);
  assert.equal(done.problem, null);
  assert.match(done.text, /could not be ended now\. It ends by itself within an hour\.\s+Done\./);
  assert.equal((await register(done.link!, authenticator({ origin: free }))).status, 200);
});

test("the setup speaks Chinese as well", async () => {
  useLanguage("zh");
  const done = await run(create);
  assert.equal(done.problem, null);
  assert.match(done.text, /\[1\/2\] 授权访问 Cloudflare[^]*\[2\/2\] 创建服务[^]*Cloudflare 授权已撤销[^]*完成。/);
  assert.match(page, /lang="zh-CN"[^]*已授权，现在可以关闭此页面了/);
  // Only names and addresses stay in English.
  const rest = done.text.replace(/https:\S+|Lin's Account|Lin Example|lin@example\.com|[\w.-]+\.(dev|com)/g, "");
  assert.deepEqual([...new Set(rest.match(/[A-Za-z]{3,}/g))].sort(), ["Cloudflare", "GitHub", "Worker", "agentkeystay", "passkey"]);
  cloud.state.owner = "denies";
  assert.match((await run([])).problem!, /你没有同意授权/);
});

test("the language follows the system and can be chosen", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "aks-language-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const program = join(folder, "cli.mjs");
  await bundleCli({ outfile: program });
  const help = (env: Record<string, string>) => spawnSync(process.execPath, [program, "--help"], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } }).stdout;
  for (const env of [{ LANG: "zh_CN.UTF-8" }, { LANG: "zh-TW" }, { LC_ALL: "zh_CN.UTF-8", LANG: "en_US.UTF-8" }, { AGENTKEYSTAY_LANG: "zh", LC_ALL: "C.UTF-8" }] as Record<string, string>[])
    assert.match(help(env), /在你的 Cloudflare 账号中创建服务/, JSON.stringify(env));
  for (const env of [{ LANG: "C.UTF-8" }, { LANG: "ja_JP.UTF-8" }, { LC_ALL: "en_US.UTF-8", LANG: "zh_CN.UTF-8" }, { AGENTKEYSTAY_LANG: "en", LANG: "zh_CN.UTF-8" }] as Record<string, string>[])
    assert.match(help(env), /Creates the service in your Cloudflare account/, JSON.stringify(env));
});

const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : 1);
const runUpgrade = (options: Parameters<typeof upgrade>[0] = {}) => run([], options, upgrade);
/** A later release with another page title and one more table. */
const later = () => ({ version: "1.10.0", worker: release.worker.replaceAll("Your signing service", "Your upgraded service"), migrations: [...release.migrations, { name: "9999.sql", sql: "CREATE TABLE extra (id INTEGER PRIMARY KEY) STRICT;" }] });
const migrated = async () => (await (await cloud.database()).prepare("SELECT name FROM migrations ORDER BY name").all<{ name: string }>()).results.map((row) => row.name);

test("an upgrade replaces the code and keeps every key, setting and record", async (t) => {
  const before = release;
  t.after(() => void (release = before));
  const { cookie } = await register((await run(create)).link!, authenticator({ origin: free }));
  binding("SIGNING").text = "off"; // Changed by hand in Cloudflare.
  const kept = structuredClone(cloud.state.bindings!);
  cloud.state.schedules = [];
  release = later();
  cloud.state.calls = [];
  const done = await runUpgrade();
  assert.equal(done.problem, null);
  assert.equal(binding("VERSION").text, "1.10.0");
  kept.find((one) => one.name === "VERSION")!.text = "1.10.0";
  const sorted = () => cloud.state.bindings!.toSorted(byName);
  kept.sort(byName);
  assert.deepEqual(sorted(), kept);
  assert.deepEqual(await migrated(), ["0001.sql", "0002.sql", "0003.sql", "0004.sql", "0005.sql", "9999.sql"]);
  assert.equal(cloud.state.schedules.length, 1);
  assert.match(await (await cloud.handle(free + "/", {})).text(), /Your upgraded service/);
  assert.equal((await cloud.handle(free + "/manage", { headers: { Cookie: cookie } })).status, 200, "the records are still valid");
  assert.match(done.text, /\[2\/2\] Upgrade https:[^]*keys and settings kept[^]*Access to Cloudflare ended\s+Done\. https:\S+ is up to date\.\s*$/);
  assert.equal(done.link, undefined);
  const upload = cloud.state.calls.findIndex((call) => /^PUT .*\/scripts\/agentkeystay$/.test(call));
  assert.ok(cloud.state.calls.findLastIndex((call) => call.endsWith("/query")) < upload, "the tables come before the code");
  // Doing it again changes nothing.
  assert.equal((await runUpgrade()).problem, null);
  assert.deepEqual([sorted(), await migrated()], [kept, ["0001.sql", "0002.sql", "0003.sql", "0004.sql", "0005.sql", "9999.sql"]]);
});

test("an upgrade that could lose a key is refused as a whole", async () => {
  await run(create);
  const key = binding("SIGNING_KEY");
  // The key disappears between looking and uploading.
  cloud.state.before = (call) => {
    if (/^PUT .*\/scripts\/agentkeystay$/.test(call)) cloud.state.bindings = cloud.state.bindings!.filter((one) => one !== key);
    return null;
  };
  const refused = await runUpgrade();
  assert.match(refused.problem!, /SIGNING_KEY cannot be inherited.*10057/);
  assert.match(refused.text, /Access to Cloudflare ended\s*$/);
  assert.equal(cloud.state.uploads, 1);
});

test("an interrupted upgrade can be repeated", async (t) => {
  const before = release;
  t.after(() => void (release = before));
  await run(create);
  release = later();
  cloud.state.before = (call) => (/^PUT .*\/scripts\/agentkeystay$/.test(call) ? "lost" : null);
  assert.match((await runUpgrade()).problem!, /No usable answer from Cloudflare/);
  assert.match(await (await cloud.handle(free + "/", {})).text(), /AgentKeyStay/, "the old code runs with the new tables");
  cloud.state.before = null;
  assert.equal((await runUpgrade()).problem, null);
  assert.deepEqual(await migrated(), ["0001.sql", "0002.sql", "0003.sql", "0004.sql", "0005.sql", "9999.sql"]);
});

test("an upgrade needs a service of the same age or older", async (t) => {
  assert.match((await runUpgrade()).problem!, /no service named agentkeystay/);
  assert.deepEqual([cloud.state.uploads, cloud.state.databases.length], [0, 0]);
  assert.match((await runUpgrade({ name: "taken" })).problem!, /another Worker named taken/);
  await run(create);
  const before = release;
  t.after(() => void (release = before));
  release = later();
  await runUpgrade();
  release = before;
  assert.match((await runUpgrade()).problem!, /newer than this program/);
  // Also when the newer one needed no other tables.
  await (await cloud.database()).prepare("DELETE FROM migrations WHERE name = '9999.sql'").run();
  assert.match((await runUpgrade()).problem!, /newer than this program/);
  assert.equal(cloud.state.uploads, 2);
});

/** Makes a keystore the way keytool does. The key itself is invented by OpenSSL. */
function keystore(folder: string, name: string, key = ["-newkey", "rsa:2048"], ...more: string[]): string {
  const [pem, path] = [join(folder, name + ".pem"), join(folder, name)];
  const openssl = (...args: string[]) => {
    const { status, stderr } = spawnSync("openssl", args, { encoding: "utf8" });
    assert.equal(status, 0, stderr);
  };
  openssl("req", "-x509", ...key, "-nodes", "-keyout", pem, "-out", pem + ".crt", "-days", "9999", "-subj", "/O=Lin/CN=Weather");
  openssl("pkcs12", "-export", "-inkey", pem, "-in", pem + ".crt", "-out", path, "-passout", "pass:" + PASSWORD, ...more);
  return path;
}

test("the key of an app moves from its keystore into the service", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "aks-android-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const { cookie } = await register((await run(create)).link!, authenticator({ origin: free }));
  const kept = structuredClone(cloud.state.bindings!);
  const path = keystore(folder, "release.p12");
  const add = (answers: string[], ...files: string[]) => run(answers, {}, (options, terminal, all) => android(files, options, terminal, all));

  const done = await add(["weather", "com.example.weather", "weather-app", "lin/weather-app", "y"], path);
  assert.deepEqual([done.problem, done.unused], [null, []]);
  const [{ key, certificate }] = readKeystore(path, PASSWORD) as [ReturnType<typeof readKeystore>[number]];
  assert.ok(done.text.includes(certificate.fingerprint256) && done.text.includes("O=Lin, CN=Weather"));
  assert.match(done.text, /not an application ID[^]*look like OWNER\/NAME[^]*\[2\/2\] Add the key[^]*Key ready[^]*Access to Cloudflare ended[^]*can sign com\.example\.weather/);
  assert.ok(!done.text.includes(PASSWORD) && !done.text.includes("PRIVATE"));
  assert.deepEqual(cloud.state.bindings!.filter(({ name }) => !name.startsWith("ANDROID_")).sort(byName), kept.sort(byName), "everything else stays");
  assert.deepEqual([binding("ANDROID_APP").text, binding("ANDROID_REPOSITORY").text], ["com.example.weather", "lin/weather-app"]);
  assert.equal(binding("ANDROID_CERTIFICATE").text, certificate.raw.toString("base64url"));
  const { type, algorithm, usages, key_base64: pkcs8 } = binding("ANDROID_SIGNING_KEY");
  assert.deepEqual([type, algorithm, usages], ["secret_key", { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" }, ["sign"]]);
  assert.equal(pkcs8, key.export({ type: "pkcs8", format: "der" }).toString("base64"));
  assert.match(await (await cloud.handle(free + "/manage/keys", { headers: { Cookie: cookie } })).text(), new RegExp(`com\\.example\\.weather[^]*${certificate.fingerprint256}`));

  // A second key replaces the first only after a clear question.
  const other = keystore(folder, "other.p12", ["-newkey", "rsa:3072"], "-legacy");
  // Each key gets its own certificate, in whatever order a file holds them.
  const read = (name: string) => readFile(join(folder, name), "utf8");
  const [one, two] = [await read("release.p12.pem.crt"), await read("other.p12.pem.crt")];
  const pairs = keysIn([one, two, await read("other.p12.pem"), await read("release.p12.pem")].join("\n"));
  assert.deepEqual(pairs.map((pair) => pair.certificate.toString().trim()), [two.trim(), one.trim()]);
  assert.deepEqual(keysIn([one, await read("other.p12.pem")].join("\n")), []);
  const before = structuredClone(cloud.state.bindings);
  assert.match((await add(["com.example.other", "lin/other", "n"], other)).problem!, /Nothing was changed/);
  assert.deepEqual(cloud.state.bindings, before);
  const replaced = await add(["com.example.other", "lin/other", "y"], other);
  assert.match(replaced.text, /already has a key for an app\. Replace it\?/);
  assert.deepEqual([binding("ANDROID_APP").text, cloud.state.bindings!.length], ["com.example.other", kept.length + 4]);
  assert.notEqual(binding("ANDROID_SIGNING_KEY").key_base64, pkcs8);
});

test("a keystore that cannot be used is explained before access is needed", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "aks-android-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  cloud.state.calls = [];
  const add = async (...files: string[]) => (await run([], {}, (options, terminal, all) => android(files, options, terminal, all))).problem!;
  assert.match(await add(), /Add the file with the key/);
  assert.match(await add("a", "b"), /Add the file with the key/);
  assert.match(await add(join(folder, "missing.p12")), /cannot be read: .*missing\.p12/);
  await writeFile(join(folder, "old.jks"), Buffer.from("feedfeed00000002", "hex"));
  assert.match(await add(join(folder, "old.jks")), /password is wrong, or it is an older JKS file/);
  assert.throws(() => readKeystore(keystore(folder, "release.p12"), "wrong"), /password is wrong/);
  assert.match(await add(keystore(folder, "curve.p12", ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256"])), /Only RSA keys/);
  assert.match(await add(keystore(folder, "certificate.p12", undefined, "-nokeys")), /no key with a certificate/);
  assert.deepEqual(cloud.state.calls, []);
});

test("the program on a paired computer is replaced without access to Cloudflare", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "aks-local-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const program = join(home, "dist", "cli.mjs");
  await bundleCli({ outfile: program });
  const start = () => spawnSync(process.execPath, [program, "upgrade", "--local"], { encoding: "utf8", env: { PATH: process.env.PATH, LC_ALL: "C.UTF-8", APPDATA: home, XDG_CONFIG_HOME: home } });
  assert.match(start().stderr, /This computer is not paired/);
  const installed = join(home, "agentkeystay", "bin", "agentkeystay.mjs");
  await mkdir(dirname(installed), { recursive: true });
  await writeFile(installed, "old");
  assert.match(start().stdout, /signing program on this computer is up to date/);
  assert.equal(await readFile(installed, "utf8"), await readFile(program, "utf8"));
});

test("a hidden answer never reaches the screen", async () => {
  const [input, output] = [Object.assign(new PassThrough(), { isTTY: true }), Object.assign(new PassThrough(), { isTTY: true })];
  let screen = "";
  output.on("data", (chunk) => (screen += chunk));
  const terminal = openTerminal(input, output);
  const hidden = terminal.askHidden("Token");
  input.write(TOKEN + "\r");
  assert.equal(await hidden, TOKEN);
  const next = terminal.ask("Name", "Lin");
  input.write("\x1b[A\r"); // The arrow key that brings back earlier input.
  assert.equal(await next, "Lin");
  assert.ok(!screen.includes("ttt") && screen.includes("Token: ") && screen.includes("Name [Lin]: "), screen);
  const cancelled = terminal.ask("Name");
  input.write("\x03");
  await assert.rejects(cancelled, /Cancelled/);
  await assert.rejects(terminal.pause(60_000), /Cancelled/);
});

test("a question ends with what is typed, with an answer from elsewhere or with Ctrl+C", async () => {
  const open = () => {
    const [input, output] = [Object.assign(new PassThrough(), { isTTY: true }), Object.assign(new PassThrough(), { isTTY: true })];
    output.resume();
    return { input, terminal: openTerminal(input, output) };
  };
  const never = new Promise<number>(() => {});
  const first = open();
  assert.equal(await first.terminal.askUnless("Wait", Promise.resolve(5)), 5);
  const next = first.terminal.ask("Name");
  first.input.write("Lin\r");
  assert.equal(await next, "Lin", "questions still work afterwards");
  const typed = first.terminal.askUnless("Wait", never);
  first.input.write(" http://127.0.0.1/ \r");
  assert.equal(await typed, "http://127.0.0.1/");
  first.terminal.close();
  const second = open();
  const cancelled = second.terminal.askUnless("Wait", never);
  setTimeout(() => second.input.write("\x03"), 20);
  await assert.rejects(cancelled, /Cancelled/);
  const third = open();
  const paused = third.terminal.pause(60_000);
  third.input.write("\x03");
  await assert.rejects(paused, /Cancelled/, "a pause ends at once");
});

test("setup refuses to run where no person is at the terminal", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "aks-setup-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await bundleCli({ outfile: join(folder, "dist", "cli.mjs") });
  const start = (...before: string[]) => spawnSync(process.execPath, [...before, join(folder, "dist", "cli.mjs"), "setup"], { encoding: "utf8", input: "", env: { PATH: process.env.PATH, LC_ALL: "C.UTF-8" } });
  assert.match(start().stderr, /Parts of the program are missing/);
  const old = start("--import", 'data:text/javascript,Object.defineProperty(process, "versions", { value: { ...process.versions, node: "22.24.0" } })');
  assert.deepEqual([old.status, old.stderr], [1, "AgentKeyStay: Node.js 24 or later is needed, and this is 22.24.0. Nothing has changed.\n"]);
  await cp(new URL("../migrations", import.meta.url).pathname, join(folder, "migrations"), { recursive: true });
  await writeFile(join(folder, "dist", "worker.js"), "");
  const { status, stderr, stdout } = start();
  assert.equal(status, 1);
  assert.match(stderr, /Run this command yourself in a terminal/);
  assert.equal(stdout, "");
});
