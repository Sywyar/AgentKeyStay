// Temporary environments, pushing, tags and undoing it all, with real Git.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { bundleCli } from "../scripts/build.mjs";
import { signer } from "../scripts/dev.mjs";
import { objectId } from "../src/git/object.ts";
import { approve, change, confirm, count, environment, home, linkIn, ok, run, service, work } from "./helpers/client.ts";

await change("README.md");
await ok("commit", "-q", "-m", "Start the project");
service.github.receive(service.github.repositories[0]!, work, "main");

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
  await writeFile(join(grants, "other.json"), JSON.stringify({ ...mine, id: "other", token: "aks_" + "A".repeat(43), key: [service.origin, "lin/other", "main", "git.branch"] }));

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

test("one approval covers the repositories in several folders", async () => {
  const cloud = await elsewhere("several", "http://127.0.0.1:1/git/lin/a-new-project");
  const second = join(cloud.place, "notes");
  const inSecond = (command: string, ...args: string[]) => run(command, args, cloud.env, second);
  assert.equal((await run("git", ["clone", "-q", work, second], cloud.env, cloud.place)).code, 0);
  service.github.receive(service.github.addRepository("task-notes"), work, "main");
  await inSecond("git", "remote", "set-url", "origin", "https://github.com/lin/task-notes.git");
  await cloud.git("remote", "set-url", "origin", "https://github.com/lin/a-new-project.git");
  for (const run of [cloud.git, (...args: string[]) => inSecond("git", ...args)]) assert.equal((await run("switch", "-q", "-c", "task/both")).code, 0);

  // Asked from the folder above, which is not a repository itself.
  const ask = (...more: string[]) => run(process.execPath, [join(cloud.place, "cli.mjs"), "request", "clone", "notes", "--server", service.origin, ...more], cloud.env, cloud.place);
  const before = await count("request");
  const first = await ask();
  assert.match(first.err, /task\/both of lin\/a-new-project\.\nApproval needed to sign on task\/both of lin\/task-notes\.\n[^]*run the same command again/);
  assert.equal(first.err.match(/Pairing code/g)!.length, 1);
  assert.deepEqual(linkIn((await ask()).err), linkIn(first.err));
  await approve(first.err);
  const ready = await ask();
  assert.equal(ready.code, 0, ready.err);
  assert.match(ready.out, /^Ready for 60 min: [^\n]*a-new-project\.\nReady for 60 min: [^\n]*task-notes\.\nRun "npx agentkeystay end"/);
  const commit = ["commit", "--allow-empty", "-m", "In both"];
  assert.equal((await cloud.git(...commit)).code, 0);
  const other = await inSecond("git", ...commit);
  assert.equal(other.code, 0, other.err);
  assert.equal((await inSecond("git", "log", "-1", "--format=%G? %GS")).out.trim(), "G " + signer.email);
  assert.equal(await count("request"), before + 1);

  // More access for one of them leaves the other as it is.
  const more = await cloud.cli("request", "--push");
  assert.match(more.err, /sign and push on task\/both of lin\/a-new-project/);
  assert.equal((await inSecond("git", ...commit)).code, 0);
  await approve(more.err);
  assert.equal((await cloud.cli("request", "--push")).code, 0);
  // Later, only what is missing is asked for.
  const rest = await ask("--push");
  assert.doesNotMatch(rest.err, /a-new-project/);
  assert.match(rest.err, /sign and push on task\/both of lin\/task-notes/);
  await approve(rest.err);
  assert.equal((await ask("--push")).code, 0);
  assert.equal((await inSecond("git", "config", "agentkeystay.push")).out.trim(), "true");

  // Ending it in one folder ends what was asked for together.
  await Promise.all([cloud.cli("end"), inSecond(process.execPath, join(cloud.place, "cli.mjs"), "end")]);
  await approve((await ask("--hours", "2")).err);
  assert.equal((await ask()).code, 0);
  // Each folder gets a token for its own repository from the shared grant.
  const there = { ...cloud, clone: second, git: (...args: string[]) => inSecond("git", ...args) };
  for (const [place, name] of [[cloud, "a-new-project"], [there, "task-notes"]] as const) {
    const { password } = await signIn(place, `lin/${name}.git`);
    assert.deepEqual(service.github.tokens.get(password!)!.repositories, [service.github.repositories.find((one) => one.name === "lin/" + name)!.id], name);
  }
  assert.match((await cloud.cli("end")).out, /^Ended: 1\./);
  assert.deepEqual(await readdir(join(cloud.folder, "grants")), []);
  assert.ok(!(await live()).some((grant) => grant.subject.branch === "task/both"));
});

test("several folders are checked before anything is asked", async () => {
  const cloud = await elsewhere("wrong-folders", "https://github.com/lin/a-new-project.git");
  const empty = join(cloud.place, "empty");
  await mkdir(empty);
  const ask = (...args: string[]) => cloud.cli("request", "--server", service.origin, ...args);
  const before = await count("request");
  assert.match((await ask(".", empty)).err, /not a Git repository: .*empty/);
  assert.match((await ask(".", join(cloud.place, "none"))).err, /not a Git repository: .*none/);
  assert.equal((await run("git", ["init", "-q", "-b", "main", empty], cloud.env)).code, 0);
  assert.equal((await run("git", ["remote", "add", "origin", "https://github.com/lin/fresh.git"], cloud.env, empty)).code, 0);
  assert.match((await ask(".", empty)).err, /no commits yet[^]*empty/);
  assert.match((await ask(".", empty, "--repo", "lin/a-new-project")).err, /--repo works with one folder only/);
  assert.equal(await count("request"), before);
  // The service says which one it cannot use.
  await run("git", ["pull", "-q", work, "main"], cloud.env, empty);
  assert.match((await ask(".", empty)).err, /lin\/fresh: The repository is not available/);
  // The same branch in two folders is one target.
  await run("git", ["remote", "set-url", "origin", "https://github.com/lin/a-new-project.git"], cloud.env, empty);
  assert.equal((await ask(".", empty)).err.match(/Approval needed/g)!.length, 1);
  await cloud.cli("end");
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
  // It now applies to every repository, but someone else's commits need neither GitHub nor the service.
  const other = join(desk.place, "other");
  await desk.git("init", "-q", other);
  const commit = (...identity: string[]) => desk.git("-C", other, ...identity, "commit", "--allow-empty", "-m", "x");
  assert.equal((await commit("-c", "user.name=Eve", "-c", "user.email=eve@example.com")).code, 0);
  assert.doesNotMatch((await desk.git("-C", other, "cat-file", "commit", "HEAD")).out, /gpgsig/);
  assert.match((await commit()).err, /no remote|not a GitHub address/i);
  // The advice is for the same place as the pairing.
  await desk.git("config", "--local", "user.email", "eve@example.com");
  assert.match((await desk.cli("pair", "--server", service.origin, "--global")).out, /git config --global user\.email 'lin@example\.com'/);
  await desk.git("config", "--local", "--unset", "user.email");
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

const sandbox = "http://127.0.0.1:1/git/lin/a-new-project";
type Place = Awaited<ReturnType<typeof elsewhere>>;
/** Runs a command that needs the owner, approves it and runs it again. */
async function approved(place: Place, ...args: string[]) {
  const asked = await place.cli(...args);
  assert.match(asked.err, /Pairing code/, asked.out + asked.err);
  await approve(asked.err);
  const { code, out, err } = await place.cli(...args);
  assert.equal(code, 0, err);
  return { asked: asked.err, out };
}
/** What Git would use to sign in. */
async function signIn({ clone, env }: Place, path = "lin/a-new-project.git", host = "github.com", action = "fill", more = "") {
  const child = spawn("git", ["credential", action], { cwd: clone, env: { ...environment(), ...env }, stdio: ["pipe", "pipe", "pipe"] });
  let [out, err] = ["", ""];
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stderr.on("data", (chunk) => (err += chunk));
  child.stdin.end(`protocol=https\nhost=${host}\npath=${path}\n${more}\n`);
  const code = await new Promise((resolve) => child.on("close", resolve));
  return { code, err, user: /^username=(.*)$/m.exec(out)?.[1], password: /^password=(.*)$/m.exec(out)?.[1] };
}
const access = (token = "") => service.github.tokens.get(token)?.permissions;

test("a grant with push gives Git access to one repository and nothing is stored", async () => {
  const cloud = await elsewhere("pushing", sandbox);
  const before = await cloud.settingsNow();
  const { asked, out } = await approved(cloud, "request", "--server", service.origin, "--repo", "lin/a-new-project", "--branch", "task/push", "--push");
  assert.match(asked, /Approval needed to sign and push on task\/push/);
  assert.match(out, /^Ready for 60 min: git commit now signs and git push works on task\/push/);
  assert.equal((await cloud.git("remote", "get-url", "--push", "origin")).out.trim(), "https://github.com/lin/a-new-project.git");
  assert.equal((await cloud.git("remote", "get-url", "origin")).out.trim(), sandbox);

  for (const path of ["lin/a-new-project.git", "Lin/A-New-Project", "lin/a-new-project.git/info/lfs"]) {
    const { user, password } = await signIn(cloud, path);
    assert.equal(user, "x-access-token", path);
    assert.deepEqual(access(password), { contents: "write" });
    assert.equal((await signIn(cloud, path, "github.com", "approve", `username=${user}\npassword=${password}\n`)).code, 0);
  }
  for (const file of await readdir(cloud.place, { recursive: true, withFileTypes: true }))
    if (file.isFile()) assert.ok(!(await readFile(join(file.parentPath, file.name), "latin1")).includes("ghs_"), file.name);

  // After the grant, a push says what is missing instead of asking for a password. The next commit asks for both again.
  assert.equal((await cloud.cli("end")).code, 0);
  const requests = await count("request");
  const late = await signIn(cloud);
  assert.notEqual(late.code, 0);
  assert.match(late.err, /needs a grant\. Run: npx agentkeystay request --push\n.* quit/);
  assert.equal(await count("request"), requests, "nobody is asked by a fetch in the background");
  await cloud.git("switch", "-q", "-c", "task/push");
  assert.match((await cloud.git("commit", "--allow-empty", "-m", "x")).err, /Approval needed to sign and push/);
  assert.equal((await cloud.cli("unpair")).code, 0);
  assert.equal(await cloud.settingsNow(), before);
});

test("other sign-ins keep working next to a grant with push", async () => {
  const helper = join(home, "own-helper");
  await writeFile(helper, `#!/bin/sh\ncat >> "$0.log"\necho "$1" >> "$0.log"\n[ "$1" = get ] && printf 'username=someone\\npassword=invented\\n'\n`, { mode: 0o755 });
  const cloud = await elsewhere("own-login", "https://github.com/lin/a-new-project.git", `[credential]\n\thelper = ${helper}\n`);
  for (const value of ["", helper]) await cloud.git("config", "--add", "credential.https://github.com.helper", value);
  const before = await cloud.settingsNow();
  await approved(cloud, "request", "--server", service.origin, "--branch", "task/own", "--push");
  assert.doesNotMatch(await cloud.settingsNow(), /pushurl/, "the address is right already");
  const { user, password } = await signIn(cloud);
  assert.equal(user, "x-access-token");
  for (const action of ["approve", "reject"]) await signIn(cloud, undefined, undefined, action, `username=${user}\npassword=${password}\n`);
  assert.equal((await signIn(cloud, "lin/other.git")).user, "someone");
  assert.equal((await signIn(cloud, "x", "example.com")).user, "someone");
  assert.equal((await signIn(cloud, "lin/other.git", "github.com", "approve", "username=someone\npassword=invented\n")).code, 0);
  assert.match(await readFile(helper + ".log", "utf8"), /password=invented\n+store\n$/);
  await cloud.cli("end");
  assert.equal((await signIn(cloud)).user, "someone");
  assert.doesNotMatch(await readFile(helper + ".log", "utf8"), /x-access-token|ghs_/);
  await cloud.cli("unpair");
  assert.equal(await cloud.settingsNow(), before);
});

test("access to workflow files is a separate request that replaces the grant", async () => {
  const cloud = await elsewhere("workflows", sandbox);
  const request = ["request", "--server", service.origin, "--repo", "lin/a-new-project", "--branch", "task/ci"];
  await approved(cloud, ...request);
  // The owner did not give the app this permission yet. What was granted before still works.
  assert.match((await cloud.cli(...request, "--workflow")).err, /The GitHub App may not change workflow files/);
  assert.match((await cloud.cli(...request)).out, /^Ready for 60 min/);
  service.github.state.installation.permissions = { contents: "write", workflows: "write", metadata: "read" };
  await approved(cloud, ...request, "--workflow");
  const grants = (await live()).filter((grant) => grant.subject.branch === "task/ci");
  assert.deepEqual(grants.map((grant) => grant.subject.permissions), [["sign", "push", "workflow"]]);
  assert.deepEqual(access((await signIn(cloud)).password), { contents: "write", workflows: "write" });
  // It allows more than a plain request needs, so nobody is asked again.
  assert.equal((await cloud.cli(...request, "--push")).code, 0);
  await cloud.git("remote", "remove", "origin");
  assert.match((await cloud.cli(...request, "--push")).err, /There is no remote named origin/);
});

test("a tag is approved for one commit, published once and checked here", async () => {
  const cloud = await elsewhere("releasing", sandbox);
  await approved(cloud, "request", "--server", service.origin, "--repo", "lin/a-new-project", "--branch", "main");
  assert.match((await cloud.cli("tag")).err, /Add the name of one tag/);
  assert.match((await cloud.cli("tag", "v1", "v2")).err, /Add the name of one tag/);
  assert.match((await cloud.cli("tag", "v1", "--commit", "nothing")).err, /There is no commit nothing here/);
  assert.match((await cloud.git("tag", "-s", "v1", "-m", "v1")).err, /For a tag, run: npx agentkeystay tag NAME/);

  const head = (await cloud.git("rev-parse", "HEAD")).out.trim();
  const first = await cloud.cli("tag", "v1.0.0", "--reason", "First release");
  assert.ok(first.err.includes(`Approval needed to publish the tag v1.0.0 on ${head.slice(0, 7)} of lin/a-new-project.`));
  assert.match(await (await fetch(`${service.origin}/r/${linkIn(first.err).id}`)).text(), /First release/);
  // An approval is for the commit that was shown. After another commit, it is a different request.
  assert.equal((await cloud.git("commit", "--allow-empty", "-m", "Not on GitHub")).code, 0);
  assert.match((await cloud.cli("tag", "v1.0.0")).err, /not on a branch of the repository on GitHub/);
  const { asked, out } = await approved(cloud, "tag", "v1.0.0", "--commit", "HEAD~1");
  assert.deepEqual(linkIn(asked), linkIn(first.err));
  assert.equal(out.trim(), `Published v1.0.0 on ${head.slice(0, 7)} of lin/a-new-project.`);
  assert.equal((await cloud.git("rev-parse", "v1.0.0")).out.trim(), service.github.repositories[0]!.tags.get("v1.0.0"));
  assert.equal((await cloud.git("rev-parse", "v1.0.0^{commit}")).out.trim(), head);
  assert.equal((await cloud.git("verify-tag", "v1.0.0")).code, 0);
  assert.ok(!(await live()).some((grant) => grant.type === "git.tag"));
  assert.match((await cloud.cli("tag", "v1.0.0", "--commit", head)).err, /already has a tag v1\.0\.0/);
  await cloud.git("tag", "-d", "v1.0.0");
  assert.match((await cloud.cli("tag", "v1.0.0", "--commit", head)).err, /already exists on GitHub\. Existing tags are never changed/);
});

test("a wrong tag from the service is not added", async (t) => {
  const cloud = await elsewhere("wrong-tag", sandbox);
  await approved(cloud, "request", "--server", service.origin, "--repo", "lin/a-new-project", "--branch", "main");
  await approved(cloud, "tag", "v2.0.0");
  const real = (await cloud.git("cat-file", "tag", "v2.0.0")).out;
  const object = (await cloud.git("rev-parse", "v2.0.0")).out.trim();
  await cloud.git("tag", "-d", "v2.0.0");
  const changed = real.replace(/> \d+ \+0000/, "> 1 +0000");
  let answer: object = {};
  const fake = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(req.url === "/v1/tag" ? answer : { id: "A".repeat(22), status: "approved" }));
  }).listen(0, "localhost");
  t.after(() => (fake.closeAllConnections(), fake.close()));
  await new Promise((resolve) => fake.on("listening", resolve));
  const url = `http://localhost:${(fake.address() as AddressInfo).port}`;
  const servers = join(cloud.folder, "servers");
  const known = JSON.parse(await readFile(join(servers, (await readdir(servers))[0]!), "utf8"));
  await writeFile(join(servers, new URL(url).host.replace(":", "_") + ".json"), JSON.stringify({ ...known, url }));
  await cloud.git("config", "agentkeystay.server", url);
  for (answer of [{}, { object, content: real.replace("tag v2.0.0", "tag v3.0.0") }, { object, content: real.split("-----BEGIN")[0] }, { object: "0".repeat(40), content: real }, { object: await objectId("tag", Buffer.from(changed)), content: changed }, { object: 5, content: null }]) {
    const { code, err } = await cloud.cli("tag", "v2.0.0");
    assert.equal(code, 1);
    assert.match(err, /returned a wrong tag/);
  }
  assert.match((await cloud.cli("tag", "v3.0.0")).err, /returned a wrong tag/);
  assert.equal((await cloud.git("tag")).out, "");
  answer = { object, content: real };
  assert.equal((await cloud.cli("tag", "v2.0.0")).code, 0);
});

test("nobody is asked for what the owner made automatic", async () => {
  await confirm({ kind: "rule.set", repositories: "all", modes: { default_branch: "auto", temporary: "auto", workflow: "auto", tag: "auto" } });
  const cloud = await elsewhere("open", sandbox);
  const ready = await cloud.cli("request", "--server", service.origin, "--repo", "lin/a-new-project", "--branch", "main", "--workflow");
  assert.match(ready.out, /^Ready for 60 min/, ready.err);
  assert.equal((await cloud.git("commit", "--allow-empty", "-m", "Without a question")).code, 0);
  assert.deepEqual(access((await signIn(cloud)).password), { contents: "write", workflows: "write" });
  const { code, out, err } = await cloud.cli("tag", "v4.0.0", "--commit", "HEAD~1");
  assert.equal(code, 0, err);
  assert.match(out, /^Published v4\.0\.0 on /);
});
