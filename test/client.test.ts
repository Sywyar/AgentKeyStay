// The command line with real Git, in throwaway repositories with an invented owner.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync, webcrypto } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { call } from "../cli/service.ts";
import { bundleCli } from "../scripts/build.mjs";
import { signer, start } from "../scripts/dev.mjs";
import { objectId, withSignature } from "../src/git/object.ts";
import { keyLine, signMessage } from "../src/git/ssh.ts";
import { authenticator, type Authenticator } from "./helpers/authenticator.ts";

type Result = { code: number; out: string; err: string };
let service: Awaited<ReturnType<typeof start>>;
let stopped: Promise<void> | undefined;
const stop = () => (stopped ??= service?.stop());
let passkey: Authenticator;
let cookie = "";
let home: string;
let work: string;
let cli: string;
// Nothing of the person running the tests may leak in: no identity, no settings, no keys.
const environment = () => ({
  PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, "config"), GIT_CONFIG_GLOBAL: join(home, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", LC_ALL: "C.UTF-8", TMPDIR: home,
});

function run(command: string, args: string[], extra: Record<string, string> = {}, cwd = work): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env: { ...environment(), ...extra }, stdio: ["ignore", "pipe", "pipe"] });
    let [out, err] = ["", ""];
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("close", (code) => resolve({ code: code ?? 1, out, err }));
  });
}
const git = (...args: string[]) => run("git", args);
async function ok(...args: string[]): Promise<string> {
  const { code, out, err } = await git(...args);
  assert.equal(code, 0, `git ${args.join(" ")}\n${out}${err}`);
  return out.trim();
}
async function change(name: string, text = name): Promise<void> {
  await appendFile(join(work, name), text + "\n");
  await ok("add", name);
}
const post = async (path: string, body: object) => {
  const response = await fetch(service.origin + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: service.origin, Cookie: cookie }, body: JSON.stringify(body) });
  const answer = (await response.json()) as Record<string, any>;
  assert.equal(response.status, 200, JSON.stringify(answer));
  cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  return answer;
};
async function confirm(intent: object): Promise<void> {
  const { id, publicKey } = await post("/api/intents", intent);
  await post(`/api/intents/${id}/confirm`, passkey.get(publicKey.challenge));
}
/** Starts a program that waits for the owner, and returns once it says so. */
async function waiting(command: string, args: string[]) {
  const child = spawn(command, args, { cwd: work, env: { ...environment(), TERM: "dumb" }, stdio: ["ignore", "pipe", "pipe"] });
  let text = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (text += chunk));
  const ended = new Promise<number>((resolve) => child.on("close", (code) => resolve(code ?? 1)));
  let over = false;
  void ended.then(() => (over = true));
  while (!text.includes("Waiting for your answer")) {
    assert.ok(!over, "ended without waiting: " + text);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return { ended, text: () => text };
}
const linkIn = (text: string) => ({ id: /\/[rp]\/([\w-]{22})/.exec(text)![1]!, code: /[A-Z2-9]{3}-[A-Z2-9]{3}/.exec(text)![0] });
const approve = (text: string) => confirm({ kind: "request.approve", requestId: linkIn(text).id });
async function endGrants(branch: string): Promise<void> {
  await confirm({ kind: "sign_in" });
  const { results } = await service.db.prepare("SELECT id, body FROM records WHERE kind = 'grant'").all<{ id: string; body: string }>();
  for (const { id, body } of results) if (JSON.parse(body).subject.branch === branch) await post(`/api/grants/${id}/revoke`, {});
}
const count = async (kind: string) => (await service.db.prepare("SELECT count(*) AS n FROM records WHERE kind = ?").bind(kind).first<{ n: number }>())!.n;
const trusted = async (revision = "HEAD") => (await ok("log", "-1", "--format=%G? %GS", revision)) === "G " + signer.email;

before(async () => {
  process.umask(0o022); // A stricter setting would hide files that are readable by others.
  home = await mkdtemp(join(tmpdir(), "aks-client-"));
  work = join(home, "work tree"); // Paths with spaces are common on Windows.
  cli = join(home, "npx", "cli.mjs");
  await Promise.all([mkdir(work), bundleCli({ outfile: cli })]);
  service = await start();
  passkey = authenticator({ origin: service.origin });
  const { registrationId, publicKey } = await post("/api/setup/start", { code: service.setup.split("#")[1]! });
  await post("/api/passkeys", { registrationId, name: "Test key", ...passkey.create(publicKey.challenge) });
  const page = await (await fetch(service.origin + "/manage/github", { headers: { Cookie: cookie } })).text();
  const manifest = /name="manifest" value="([^"]*)"/.exec(page)![1]!.replaceAll("&quot;", '"');
  await confirm({ kind: "github.connect", code: service.github.createApp(manifest), state: /state=([\w.-]+)/.exec(page)![1]! });
  service.github.addRepository("a-new-project");
  await ok("init", "-q", "-b", "main");
  await ok("config", "user.name", signer.name);
  await ok("config", "user.email", signer.email);
  await ok("remote", "add", "origin", "git@github.com:lin/a-new-project.git");
});
after(async () => {
  await stop();
  await rm(home, { recursive: true, force: true });
});

test("pairing sets up one repository and keeps the token private", async () => {
  const { ended, text } = await waiting(process.execPath, [cli, "pair", "--server", service.origin, "--name", "Study desktop"]);
  const { id, code } = linkIn(text());
  const page = await (await fetch(`${service.origin}/p/${id}`)).text();
  assert.ok(page.includes(code) && page.includes("Study desktop"));
  await confirm({ kind: "device.pair", pairingId: id, name: "Study desktop" });
  assert.equal(await ended, 0, text());
  assert.match(text(), /Paired\. This repository now signs/);
  assert.doesNotMatch(text(), /aks_/);

  assert.equal(await ok("config", "--local", "commit.gpgsign"), "true");
  assert.equal((await git("config", "--global", "--list")).out, "", "other repositories are not touched");
  const files = await readdir(join(home, "config", "agentkeystay"), { recursive: true, withFileTypes: true });
  assert.ok(files.length > 3);
  for (const file of files) {
    const path = join(file.parentPath, file.name);
    assert.equal((await stat(path)).mode & 0o077, 0, path);
  }
  await rm(cli); // The copy from npx may disappear.
});

test("the first commit of an empty repository waits for the owner and can be repeated", async () => {
  assert.match(await ok("var", "GIT_AUTHOR_IDENT"), /^Lin Example <lin@example\.com>/);
  await change("README.md");
  const first = await git("commit", "-m", "Start the project");
  assert.notEqual(first.code, 0);
  assert.match(first.err, /Approval needed to sign on main of lin\/a-new-project[^]*run the same command again/);
  assert.equal(await ok("diff", "--cached", "--name-only"), "README.md");
  // Trying again before the owner has answered shows the same request.
  const again = await git("commit", "-m", "Start the project");
  assert.deepEqual(linkIn(again.err), linkIn(first.err));
  assert.equal(await count("request"), 1);
  await approve(first.err);
  await ok("commit", "-m", "Start the project");
  assert.ok(await trusted());
  await ok("verify-commit", "HEAD");
  // The next commit can follow before the first push.
  await change("a");
  const second = await git("commit", "-m", "Continue");
  assert.notEqual(linkIn(second.err).id, linkIn(first.err).id);
  await approve(second.err);
  await ok("commit", "-m", "Continue");
  assert.ok(await trusted());
  service.github.receive(service.github.repositories[0]!, work, "main");
});

test("ordinary branches need nobody, also for amend, cherry-pick, merge and rebase", async () => {
  const before = await count("request");
  await ok("switch", "-c", "fix/login");
  await change("login");
  await ok("commit", "-m", "Fix the login redirect");
  await change("more");
  await ok("commit", "-m", "修复登录\n\n- 正文 with ümlauts");
  assert.equal(await count("request"), before + 1, "one grant covers the branch");
  await ok("commit", "--amend", "-m", "Better title");
  assert.ok(await trusted());

  await ok("switch", "-q", "-c", "side", "main");
  await change("side");
  await ok("commit", "-m", "Side");
  await ok("cherry-pick", "fix/login~1");
  assert.ok(await trusted());
  await ok("merge", "--no-ff", "-m", "Merge the fix", "fix/login");
  assert.ok(await trusted());
  assert.equal((await ok("log", "-1", "--format=%P")).split(" ").length, 2);

  await ok("switch", "-q", "fix/login");
  await ok("rebase", "side~1");
  assert.equal(await ok("symbolic-ref", "--short", "HEAD"), "fix/login");
  for (const id of (await ok("rev-list", "main..HEAD")).split("\n")) assert.ok(await trusted(id), id);
  await ok("fsck", "--strict");
});

test("the default branch asks once per task", async () => {
  await ok("switch", "-q", "main");
  await endGrants("main");
  await change("notes");
  const asked = await git("commit", "-m", "Add notes");
  assert.match(asked.err, /on main of/);
  await approve(asked.err);
  await ok("commit", "-m", "Add notes");
  await change("notes", "two");
  await ok("commit", "-m", "More notes");
  assert.ok(await trusted("HEAD~1") && (await trusted()));

  await endGrants("main");
  await change("notes", "three");
  const next = await git("commit", "-m", "After the grant was revoked");
  assert.match(next.err, /Approval needed/);
  await post(`/api/requests/${linkIn(next.err).id}/reject`, {});
  assert.match((await git("commit", "-m", "After the grant was revoked")).err, /was rejected/);
  await ok("reset", "-q", "--hard");
});

test("at a terminal the commit waits for the answer", { skip: process.platform !== "linux" || spawnSync("script", ["--version"]).status !== 0 }, async () => {
  await change("terminal");
  const { ended, text } = await waiting("script", ["-qec", "git commit -q -m 'From a terminal'", "/dev/null"]);
  await approve(text());
  assert.equal(await ended, 0, text());
  assert.equal(await ok("log", "-1", "--format=%s"), "From a terminal");
  assert.ok(await trusted());
});

test("mistakes are explained and nothing is committed", async () => {
  await ok("switch", "-q", "fix/login");
  const head = await ok("rev-parse", "HEAD");
  await change("mistake");
  const refused = async (expected: RegExp, args: string[], extra: Record<string, string> = {}) => {
    const { code, err } = await run("git", args, extra);
    assert.notEqual(code, 0, args.join(" "));
    assert.match(err, expected);
    assert.doesNotMatch(err, /aks_|unexpected error/);
    assert.equal(await ok("rev-parse", "HEAD"), head);
  };
  await refused(/Only commits by Lin Example <lin@example\.com> are signed/, ["commit", "-m", "x", "--author", "Eve <eve@example.com>"]);
  await refused(/Only commits can be signed this way/, ["tag", "-s", "v1", "-m", "v1"]);
  await refused(/not a GitHub address/, ["-c", "remote.origin.pushurl=https://example.com/lin/a.git", "commit", "-m", "x"]);
  await refused(/not available/, ["-c", "agentkeystay.repository=lin/other", "commit", "-m", "x"]);
  await refused(/not the key of this service/, ["-c", "user.signingKey=key::" + keyLine(new Uint8Array(32)), "commit", "-m", "x"]);
  await refused(/not paired/, ["-c", "agentkeystay.server=http://localhost:1", "commit", "-m", "x"]);
  await refused(/Not the address/, ["-c", "agentkeystay.server=http://keys.example.com", "commit", "-m", "x"]);
  await ok("stash");
  await ok("switch", "-q", "--detach");
  await change("detached");
  await refused(/not on a branch/, ["commit", "-m", "x"]);
  await ok("reset", "-q", "--hard");
  await ok("switch", "-q", "fix/login");
});

test("a merge cannot bring in unsigned local commits", async () => {
  const tree = await ok("rev-parse", "side^{tree}");
  const unsigned = await ok("commit-tree", tree, "-p", "side", "-m", "Unsigned");
  await ok("branch", "hidden", unsigned);
  const merge = await git("merge", "--no-ff", "-m", "Merge", "hidden");
  assert.notEqual(merge.code, 0);
  assert.match(merge.err, new RegExp(unsigned.slice(0, 7) + ", which is not on GitHub and not signed"));
  // What is already on GitHub is nothing new.
  await ok("update-ref", "refs/remotes/origin/hidden", unsigned);
  await ok("commit", "-m", "Merge");
  assert.ok(await trusted());
});

test("a wrong answer from the service is not used", async (t) => {
  const pair = generateKeyPairSync("ed25519");
  const other = Uint8Array.from(Buffer.from(pair.publicKey.export({ format: "jwk" }).x!, "base64url"));
  const otherKey = await webcrypto.subtle.importKey("jwk", pair.privateKey.export({ format: "jwk" }) as JsonWebKey, "Ed25519", false, ["sign"]);
  const answers: ((commit: Uint8Array) => Promise<unknown>)[] = [
    async (commit) => {
      const signature = (await signMessage(otherKey, other, commit))!;
      return { signature, commit: await objectId("commit", withSignature(commit, signature)) };
    },
    async (commit) => {
      const signature = (await signMessage(otherKey, other, commit))!;
      return { signature: signature + "x", commit: "0".repeat(40) };
    },
    async () => ({}),
    async () => ({ signature: 5, commit: null }),
  ];
  let answer = answers[0]!;
  const fake = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const reply = req.url === "/v1/sign" ? await answer(Buffer.from(JSON.parse(body).commit, "base64url")) : { id: "A".repeat(22), status: "approved" };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(reply));
  }).listen(0, "localhost");
  t.after(() => (fake.closeAllConnections(), fake.close()));
  await new Promise((resolve) => fake.on("listening", resolve));
  const url = `http://localhost:${(fake.address() as AddressInfo).port}`;
  const servers = join(home, "config", "agentkeystay", "servers");
  const real = JSON.parse(await readFile(join(servers, (await readdir(servers))[0]!), "utf8"));
  await writeFile(join(servers, new URL(url).host.replace(":", "_") + ".json"), JSON.stringify({ ...real, url }), { mode: 0o600 });
  await change("wrong");
  const head = await ok("rev-parse", "HEAD");
  for (answer of answers) {
    const { code, err } = await git("-c", "agentkeystay.server=" + url, "commit", "-m", "x");
    assert.notEqual(code, 0);
    assert.match(err, /returned a wrong signature, so nothing was committed/);
    assert.equal(await ok("rev-parse", "HEAD"), head);
  }
  await ok("reset", "-q", "--hard");
});

test("a connection that breaks is tried again with the same request", async (t) => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk)).on("end", () => {
      seen.push(`${req.method} ${req.url} ${text}`);
      if (seen.length % 3) return void res.destroy();
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"id":"x"}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const origin = `http://localhost:${(server.address() as { port: number }).port}`;
  assert.deepEqual(await call(origin, "/v1/requests", null, { branch: "a" }), { id: "x" });
  assert.deepEqual(seen, Array(3).fill('POST /v1/requests {"branch":"a"}'));
});

/** Another computer or container, with its own settings and a clone of the repository. */
async function elsewhere(name: string, remote: string, settings = "") {
  const place = join(home, name);
  const clone = join(place, "clone");
  const env = { HOME: place, XDG_CONFIG_HOME: join(place, "config"), GIT_CONFIG_GLOBAL: join(place, "gitconfig") };
  await mkdir(clone, { recursive: true });
  await writeFile(env.GIT_CONFIG_GLOBAL, settings);
  await bundleCli({ outfile: join(place, "cli.mjs") });
  const here = (command: string, ...args: string[]) => run(command, args, env, clone);
  for (const args of [["init", "-q", "-b", "main"], ["remote", "add", "origin", work], ["fetch", "-q"], ["reset", "-q", "--hard", "origin/main"], ["remote", "set-url", "origin", remote]])
    assert.equal((await here("git", ...args)).code, 0, args.join(" "));
  const settingsNow = async () => (await here("git", "config", "--list", "--show-scope")).out;
  return { place, clone, env, git: (...args: string[]) => here("git", ...args), cli: (...args: string[]) => here(process.execPath, join(place, "cli.mjs"), ...args), settingsNow, folder: join(place, "config", "agentkeystay") };
}
const live = async () => (await service.db.prepare("SELECT body FROM records WHERE kind = 'grant'").all<{ body: string }>()).results.map(({ body }) => JSON.parse(body)).filter((grant) => !grant.endedAt);

test("another repository on a paired computer needs no new pairing", async () => {
  const [pairings, second] = [await count("pairing"), join(home, "second")];
  await mkdir(second);
  await run("git", ["init", "-q", "-b", "main"], {}, second);
  const installed = join(home, "config", "agentkeystay", "bin", "agentkeystay.mjs");
  const { code, out, err } = await run(process.execPath, [installed, "pair", "--server", service.origin], {}, second);
  assert.equal(code, 0, err);
  assert.match(out, /^Paired\./);
  assert.equal(await count("pairing"), pairings);
  assert.equal((await run("git", ["config", "--local", "agentkeystay.server"], {}, second)).out.trim(), service.origin);
});

test("a temporary environment gets one grant, signs with it and leaves nothing behind", async () => {
  const cloud = await elsewhere("cloud", "http://127.0.0.1:1/git/lin/a-new-project");
  const before = await cloud.settingsNow();
  const ask = () => cloud.cli("request", "--server", service.origin, "--repo", "lin/a-new-project", "--branch", "task/one", "--hours", "2", "--reason", "Fix the map", "--name", "Sandbox");
  const first = await ask();
  assert.equal(first.code, 1);
  assert.match(first.err, /Approval needed to sign on task\/one of lin\/a-new-project[^]*run the same command again/);
  assert.equal(await cloud.settingsNow(), before, "nothing changes before the owner agrees");
  assert.deepEqual(linkIn((await ask()).err), linkIn(first.err));
  const page = await (await fetch(`${service.origin}/r/${linkIn(first.err).id}`)).text();
  for (const shown of ["Sandbox", "Fix the map", "Not paired"]) assert.ok(page.includes(shown), shown);
  await approve(first.err);
  const ready = await ask();
  assert.equal(ready.code, 0, ready.err);
  assert.match(ready.out, /^Ready for 120 min: git commit now signs on task\/one of lin\/a-new-project\./);
  assert.doesNotMatch(ready.out + first.err, /aks_/);

  // Nobody had chosen a name in this environment, so the owner's is used.
  await cloud.git("switch", "-q", "-c", "task/one");
  assert.equal((await cloud.git("commit", "--allow-empty", "-m", "From the cloud")).code, 0);
  assert.equal((await cloud.git("log", "-1", "--format=%G? %GS")).out.trim(), "G " + signer.email);

  // Work in another repository goes on.
  const grants = join(cloud.folder, "grants");
  const mine = JSON.parse(await readFile(join(grants, (await readdir(grants))[0]!), "utf8"));
  await writeFile(join(grants, "other.json"), JSON.stringify({ ...mine, token: "aks_" + "A".repeat(43), key: [service.origin, "lin/other", "main", "git.branch"] }));

  // Afterwards a commit needs a new approval. It is never left unsigned without a word.
  assert.match((await cloud.cli("end")).out, /^Ended: 1\./);
  assert.ok(!(await live()).some((grant) => grant.subject.branch === "task/one"));
  const next = await cloud.git("commit", "--allow-empty", "-m", "Too late");
  assert.notEqual(next.code, 0);
  assert.notEqual(linkIn(next.err).id, linkIn(first.err).id);
  // A request that still waits is withdrawn.
  assert.match((await cloud.cli("end")).out, /^Ended: 1\./);
  assert.match(await (await fetch(`${service.origin}/r/${linkIn(next.err).id}`)).text(), /Rejected/);
  assert.match((await cloud.cli("end")).out, /no grant for this repository/);
  assert.deepEqual(await readdir(grants), ["other.json"]);

  const left = await cloud.cli("unpair");
  assert.equal(left.code, 0, left.err);
  assert.equal(await cloud.settingsNow(), before);
  assert.ok(!existsSync(cloud.folder));
});

test("a request explains what is wrong before anything is asked", async () => {
  const cloud = await elsewhere("mistakes", "http://127.0.0.1:1/git/lin/a-new-project");
  const requests = await count("request");
  const wrong = async (expected: RegExp, ...args: string[]) => {
    const { code, err } = await cloud.cli("request", ...args);
    assert.equal(code, 1);
    assert.match(err, expected);
  };
  await wrong(/Add the address of the service: npx agentkeystay request/);
  await wrong(/not a GitHub address/, "--server", service.origin);
  await wrong(/has to look like OWNER\/NAME/, "--server", service.origin, "--repo", "project");
  for (const hours of ["0", "25", "1.5", "x"]) await wrong(/whole number from 1 to 24/, "--server", service.origin, "--repo", "lin/a-new-project", "--hours", hours);
  assert.match((await run(process.execPath, [join(cloud.place, "cli.mjs"), "request"], cloud.env, cloud.place)).err, /Run this in the repository/);
  assert.match((await cloud.cli("unpair")).err, /not connected to this service/);
  assert.equal(await count("request"), requests);
});

test("unpairing ends the access and restores the settings that were there before", async () => {
  const own = `[user]\n\tname = ${signer.name}\n\temail = ${signer.email}\n\tsigningkey = ABCDEF\n[gpg]\n\tformat = openpgp\n[commit]\n\tgpgsign = false\n`;
  const desk = await elsewhere("desk", "git@github.com:lin/a-new-project.git", own);
  const before = await desk.settingsNow();
  const devices = await count("device");
  const pairing = async (...args: string[]) => {
    const child = spawn(process.execPath, [join(desk.place, "cli.mjs"), "pair", "--server", service.origin, ...args], { cwd: desk.clone, env: { ...environment(), ...desk.env } });
    let text = "";
    child.stdout.on("data", (chunk) => (text += chunk));
    const ended = new Promise<number>((resolve) => child.on("close", (code) => resolve(code ?? 1)));
    while (!text.includes("Waiting for your answer")) await new Promise((resolve) => setTimeout(resolve, 20));
    await confirm({ kind: "device.pair", pairingId: linkIn(text).id, name: "Desk" });
    assert.equal(await ended, 0, text);
  };
  await pairing("--global");
  // Here as well, and twice: what the first run wrote is not what was there before.
  for (let i = 0; i < 2; i++) assert.equal((await desk.cli("pair", "--server", service.origin)).code, 0);
  await desk.git("switch", "-q", "-c", "desk/one");
  assert.equal((await desk.git("commit", "--allow-empty", "-m", "From the desk")).code, 0);
  assert.equal(await count("device"), devices + 1);
  // A setting that someone changed afterwards is theirs.
  await desk.git("config", "--local", "gpg.format", "x509");
  const { code, out } = await desk.cli("unpair");
  assert.equal(code, 0);
  assert.match(out, /^Disconnected from http:\S+ Git has its earlier settings back\.\s*$/);
  assert.equal(await desk.settingsNow(), before + "local\tgpg.format=x509\n");
  assert.ok(!existsSync(desk.folder));
  assert.equal(await count("device"), devices);
  assert.ok(!(await live()).some((grant) => grant.subject.branch === "desk/one"));
});

test("a removed computer cannot sign, and old signatures can still be checked offline", async () => {
  await change("late");
  const { results } = await service.db.prepare("SELECT id FROM records WHERE kind = 'device'").all<{ id: string }>();
  await post(`/api/devices/${results[0]!.id}/remove`, {});
  assert.match((await git("commit", "-m", "x")).err, /not paired any more/);
  await stop();
  assert.match((await git("commit", "-m", "x")).err, /No usable answer/);
  assert.ok(await trusted("refs/heads/side"));
  assert.ok(!existsSync(cli));

  // Without the service, this computer can still be cleaned up.
  const installed = join(home, "config", "agentkeystay", "bin", "agentkeystay.mjs");
  const unpair = (...args: string[]) => run(process.execPath, [installed, "unpair", ...args], {}, home);
  assert.match((await unpair()).err, /uses several services\. Choose one with --server:\n {2}http:\S+\n {2}http:\S+\n/);
  const { code, out } = await unpair("--server", service.origin);
  assert.equal(code, 0);
  assert.match(out, /did not confirm this\. Check its management page: http:\S+\/manage\/computers/);
  for (const place of [work, join(home, "second")]) assert.doesNotMatch((await run("git", ["config", "--local", "--list"], {}, place)).out, /agentkeystay|gpg/);
  // The other service stays connected.
  const folder = join(home, "config", "agentkeystay");
  assert.equal(await readFile(join(folder, "places.json"), "utf8"), "[]\n");
  assert.equal((await readdir(join(folder, "servers"))).length, 1);
  assert.ok(existsSync(installed));
  assert.match((await unpair("--server", service.origin)).err, /not connected to this service/);
});
