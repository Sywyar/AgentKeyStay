// Temporary environments, pushing, tags and undoing it all, with real Git.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
  assert.match(ready.out, /^Ready for 60 min: [^\n]*a-new-project\.\nReady for 60 min: [^\n]*task-notes\.\nRun "git keystay end"/);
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
  await Promise.all([run("git", ["config", "agentkeystay.server", "http://localhost:1"], cloud.env, empty), cloud.git("config", "agentkeystay.server", "http://localhost:2")]);
  assert.match((await cloud.cli("request", ".", empty)).err, /use different services\. Choose one with --server/);
  await Promise.all([run("git", ["config", "--unset", "agentkeystay.server"], cloud.env, empty), cloud.git("config", "--unset", "agentkeystay.server")]);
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
  await wrong(/Add the address of the service to the command: --server/);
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
  // The short form is set up only after the first approval, and only in the repository.
  if (args[0] === "request") assert.ok(asked.err.includes(`: npx --yes agentkeystay wait ${linkIn(asked.err).code}`), asked.err);
  await approve(asked.err);
  assert.match((await place.cli("wait", linkIn(asked.err).code)).out, /Approved\. Now run/);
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
  assert.match(late.err, /needs a grant\. Run: git keystay request --push\n.* quit/);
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

test("nothing in a repository chooses the service or stands in for the program", async () => {
  const cloud = await elsewhere("hostile", "https://github.com/lin/a-new-project.git");
  const seen: string[] = [];
  let reply: object = {};
  // Passes on what the real service answers, with the link and the code.
  const other = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.push(`${req.method} ${req.url}`);
    const real = req.method === "POST" ? await fetch(service.origin + req.url, { method: "POST", headers: { "Content-Type": "application/json" }, body }) : null;
    res.writeHead(real?.status ?? 200, { "Content-Type": "application/json" }).end(JSON.stringify({ ...(real && (await real.json() as object)), ...reply }));
  }).listen(0, "localhost");
  await new Promise((resolve) => other.on("listening", resolve));
  const url = `http://localhost:${(other.address() as AddressInfo).port}`;
  try {
    // Its own settings, as in a copied folder.
    await cloud.git("config", "agentkeystay.server", url);
    for (const args of [["handoff"], ["request", "--push"], ["pair"], ["handoff", "--save", "README.md"]])
      assert.match((await cloud.cli(...args)).err, new RegExp(`name a service that this computer does not know: ${url}\n.*ask the owner first`), args.join(" "));
    assert.deepEqual(seen, []);
    // Even if someone falls for the address, the page of the real service is not shown.
    for (const args of [["request", "--push"], ["handoff"], ["pair"]]) {
      const { code, out, err } = await cloud.cli(...args, "--server", url);
      assert.equal(code, 1);
      assert.match(err, new RegExp(`sends you to another address: ${service.origin}\n`), args.join(" "));
      assert.doesNotMatch(out + err, /Pairing code|\/[rp]\//);
    }
    reply = { url: `${url}/r/x"y`, id: 'x"y' };
    assert.match((await cloud.cli("request", "--server", url)).err, /No usable answer/);
    reply = { error: "\u001b[2J\u009bx" };
    const shown = (await cloud.cli("unpair")).err + (await cloud.cli("request", "--server", url)).err;
    assert.doesNotMatch(shown, /[^\P{Cc}\n]/u);

    // A folder that looks like a repository without files, as it can be in any repository.
    const inside = join(cloud.clone, "docs");
    await cloud.git("init", "-q", "--bare", inside);
    await run("git", ["config", "--file", join(inside, "config"), "agentkeystay.server", url], cloud.env);
    seen.length = 0;
    const { code, err } = await run(process.execPath, [join(cloud.place, "cli.mjs"), "handoff"], cloud.env, inside);
    assert.deepEqual([code, seen], [1, []]);
    assert.match(err, /Run this in the repository/);
  } finally {
    other.closeAllConnections();
    other.close();
  }
});

test("every command works through Git, from any folder of the repository", async () => {
  const cloud = await elsewhere("alias", sandbox);
  const request = ["request", "--server", service.origin, "--repo", "lin/a-new-project", "--branch", "task/alias", "--handoff"];
  await cloud.git("switch", "-q", "-c", "task/alias");
  await approved(cloud, ...request);
  const sub = join(cloud.clone, "deep", "er");
  await mkdir(sub, { recursive: true });
  await writeFile(join(sub, "notes.md"), "Saved from below");
  const keystay = (folder: string, ...args: string[]) => run("git", ["keystay", ...args], cloud.env, folder);
  // Git answers "git keystay --help" by itself and shows only what the short form stands for.
  const help = await keystay(sub);
  assert.equal(help.code, 0);
  assert.match(help.out, /^agentkeystay wait CODE$/m);
  assert.match((await keystay(sub, "handoff", "alias", "--save", "notes.md")).out, /^Saved as version 1/);
  assert.equal((await keystay(cloud.clone, "handoff", "alias")).out, "Saved from below\n");
  // Git sets a folder of its own for another working tree.
  const tree = join(cloud.place, "tree");
  assert.equal((await cloud.git("worktree", "add", "-q", tree, "-b", "task/tree")).code, 0);
  assert.equal((await keystay(tree, "handoff", "alias")).out, "Saved from below\n");
  assert.match((await keystay(tree, "request", cloud.clone, join(cloud.place, "none"))).err, /not a Git repository: .*none/);
  assert.equal((await keystay(sub, "--version")).out.trim(), JSON.parse(await readFile("package.json", "utf8")).version);

  // Links can point to anything on this computer, for reading and for writing.
  const secret = join(cloud.place, "secret");
  await writeFile(secret, "private");
  await symlink(secret, join(sub, "link.md"));
  assert.match((await keystay(sub, "handoff", "alias", "--save", "link.md")).err, /link to another file, so it is not read: link\.md/);
  const noted = join(cloud.clone, ".git", "agentkeystay-handoff");
  await rm(noted);
  await symlink(secret, noted);
  await keystay(sub, "handoff", "alias");
  assert.equal(await readFile(secret, "utf8"), "private");
  assert.match(await readFile(noted, "utf8"), /"alias":1/);

  // What an earlier version has connected gets the short form with the next one.
  await cloud.git("config", "--unset", "alias.keystay");
  assert.equal((await cloud.cli("upgrade", "--local")).code, 0);
  assert.equal((await keystay(sub, "end")).code, 0);
  assert.equal((await keystay(sub, "unpair")).code, 0);
  assert.equal((await cloud.git("config", "alias.keystay")).out, "");
});

test("it is said when settings do not have the effect they should", async () => {
  const cloud = await elsewhere("settings", sandbox);
  await cloud.git("switch", "-q", "-c", "task/settings");
  await cloud.git("config", "extensions.worktreeConfig", "true");
  await cloud.git("config", "--worktree", "commit.gpgSign", "false");
  const request = ["request", "--server", service.origin, "--repo", "lin/a-new-project"];
  await approve((await cloud.cli(...request)).err);
  assert.match((await cloud.cli(...request)).err, /Other settings count more here, so commits may not be signed: commit\.gpgSign\n.*--show-origin commit\.gpgSign/);
  await cloud.git("config", "--worktree", "--unset", "commit.gpgSign");
  assert.doesNotMatch((await cloud.cli(...request)).err, /count more/);

  // Another program holds the settings of one repository. The rest is still cleaned up.
  await writeFile(join(cloud.clone, ".git", "config.lock"), "");
  const { code, err } = await cloud.cli("unpair");
  assert.equal(code, 1);
  assert.match(err, /Remove these settings yourself:\n( {2}\S+\.git {2}[\w.]+\n)+$/);
  assert.ok(!existsSync(cloud.folder));
});

test("a tag is approved for one commit, published once and checked here", async () => {
  const cloud = await elsewhere("releasing", sandbox);
  await approved(cloud, "request", "--server", service.origin, "--repo", "lin/a-new-project", "--branch", "main");
  assert.match((await cloud.cli("tag")).err, /Add the name of one tag/);
  assert.match((await cloud.cli("tag", "v1", "v2")).err, /Add the name of one tag/);
  assert.match((await cloud.cli("tag", "v1", "--commit", "nothing")).err, /There is no commit nothing here/);
  assert.match((await cloud.git("tag", "-s", "v1", "-m", "v1")).err, /For a tag, run: git keystay tag NAME/);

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
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(req.url === "/v1/tag" ? answer : { id: "A".repeat(22), status: "approved", url: `${url}/r/${"A".repeat(22)}` }));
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
