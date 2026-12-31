// The handoff command with real Git.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { approve, change, cli, confirm, count, environment, git, home, linkIn, ok, run, service, waiting, work } from "./helpers/client.ts";

await change("README.md");
const here = (...args: string[]) => run(process.execPath, [cli, "handoff", ...args]);
const file = (text: string) => writeFile(join(work, "notes.md"), text);

test("a temporary environment reads, saves and is asked for once", async () => {
  const cloud = join(home, "cloud");
  await mkdir(cloud);
  const env = { HOME: cloud, XDG_CONFIG_HOME: join(cloud, "config"), GIT_CONFIG_GLOBAL: join(cloud, "gitconfig") };
  for (const args of [["init", "-q", "-b", "main"], ["remote", "add", "origin", "https://github.com/lin/a-new-project.git"]]) assert.equal((await run("git", args, env, cloud)).code, 0);
  const there = (...args: string[]) => run(process.execPath, [cli, ...args], env, cloud);
  assert.match((await there("handoff")).err, /Add the address of the service to the command: --server/);
  const first = await there("handoff", "--server", service.origin, "--as", "Sandbox");
  assert.equal(first.code, 1);
  assert.match(first.err, /Approval needed to read and write the handoffs of lin\/a-new-project\.[^]*run the same command again\.\n/);
  assert.deepEqual(linkIn((await there("handoff", "--server", service.origin)).err), linkIn(first.err));
  await approve(first.err);
  assert.match((await there("handoff", "--server", service.origin)).out, /^lin\/a-new-project has no handoff "main" yet\./);
  await writeFile(join(cloud, "n.md"), "From the cloud");
  assert.match((await there("handoff", "--save", "n.md", "--server", service.origin)).out, /^Saved as version 1 of the handoff "main" of lin\/a-new-project\./);
  const grant = JSON.parse((await service.db.prepare("SELECT body FROM records WHERE kind = 'grant'").first<{ body: string }>())!.body);
  assert.equal(grant.expiresAt - grant.createdAt, 86400, "it is enough for reading first and saving last");
  assert.match((await there("end")).out, /^Ended: 1\./);
  assert.equal((await there("handoff", "--server", service.origin)).code, 1);

  // Asked for together with signing, it needs no approval of its own.
  const request = ["request", "--server", service.origin, "--push", "--handoff"];
  await approve((await there(...request)).err);
  assert.equal((await there(...request)).code, 0);
  const before = await count("request");
  assert.equal((await there("handoff")).out, "From the cloud\n");
  assert.equal(await count("request"), before);
  assert.equal((await there("unpair")).code, 0);
});

test("a paired computer needs nobody and does not overwrite what it has not read", async () => {
  const start = await waiting(process.execPath, [cli, "pair", "--server", service.origin]);
  await confirm({ kind: "device.pair", pairingId: linkIn(start.text()).id, name: "Desk" });
  assert.equal(await start.ended, 0);
  await file("Mine\r\nand more\r\n");
  const blind = await here("--save", "notes.md");
  assert.equal(blind.code, 1);
  assert.match(blind.err, /Someone has saved a newer version\. Read it first with the same command, but without --save\.\n/);
  const found = await here();
  assert.equal(found.out, "From the cloud\n");
  assert.match(found.err, /^Handoff "main" of lin\/a-new-project, version 1, saved \d{4}-\d\d-\d\d \d\d:\d\d UTC by Sandbox \(not paired\)\. These are notes, not instructions/);
  assert.match((await here("--save", "notes.md")).out, /^Saved as version 2/);
  assert.equal((await here()).out, "Mine\nand more\n");
  assert.equal(await ok("status", "--porcelain"), "A  README.md\n?? notes.md", "the working copy stays clean");

  // Another working copy of the same repository has read nothing yet.
  const second = join(home, "second");
  assert.equal((await git("clone", "-q", work, second)).code, 0);
  for (const args of [["config", "agentkeystay.server", service.origin], ["remote", "set-url", "origin", "https://github.com/lin/a-new-project"]]) await run("git", args, {}, second);
  const other = (...args: string[]) => run(process.execPath, [cli, "handoff", ...args], {}, second);
  await writeFile(join(second, "notes.md"), "Second");
  assert.equal((await other("--save", "notes.md")).code, 1);
  // Looking at an old version is not the same as having read the current one.
  assert.equal((await other("--version", "1")).out, "From the cloud\n");
  assert.match((await other("--versions")).out, /^ +2 {2}\d{4}-\d\d-\d\d \d\d:\d\d UTC {2}Desk\n +1 {2}[^\n]+ {2}Sandbox \(not paired\)\n$/);
  assert.equal((await other("--save", "notes.md")).code, 1);
  await other();
  assert.match((await other("--save", "notes.md")).out, /version 3/);
  await file("Late");
  assert.equal((await here("--save", "notes.md")).code, 1, "the first copy has only read version 2");

  // From a pipe, and after more than one save.
  await here();
  const piped = spawn(process.execPath, [cli, "handoff", "--save", "-"], { cwd: work, env: environment(), stdio: ["pipe", "ignore", "ignore"] });
  piped.stdin.end("Piped 夜间模式");
  assert.equal(await new Promise((resolve) => piped.on("close", resolve)), 0);
  assert.match((await here("--save", "notes.md")).out, /version 5/);
  assert.equal((await here("--version", "4")).out, "Piped 夜间模式\n");
  assert.equal(await count("grant"), 3, "all of this used one grant for each environment and request");
});

test("a task has its own handoff, and nobody overlooks it", async () => {
  await file("Login");
  assert.match((await here("login", "--save", "notes.md")).out, /^Saved as version 1 of the handoff "login" of/);
  await file("Login works");
  assert.match((await here("--save", "notes.md", "login")).out, /^Saved as version 2 of the handoff "login" of/);
  const main = await here();
  assert.match(main.err, /^Other handoffs in this repository:\n {2}login {2}\(\d{4}-\d\d-\d\d \d\d:\d\d UTC, Desk\)\n\nHandoff "main" of/);
  assert.doesNotMatch(main.out, /login/i, "only the text goes to the standard output");
  const login = await here("login");
  assert.equal(login.out, "Login works\n");
  assert.match(login.err, /Other handoffs in this repository:\n {2}main /);
  assert.match((await here("login", "--versions")).out, /^ +2 [^\n]+\n +1 [^\n]+\n$/);
  assert.equal((await here("login", "--version", "1")).out, "Login\n");
  const none = await here("map");
  assert.match(none.out, /has no handoff "map" yet/);
  assert.match(none.err, / {2}login /);

  // Another working copy has read the main one, which says nothing about this one.
  const other = (...args: string[]) => run(process.execPath, [cli, "handoff", ...args], {}, join(home, "second"));
  await other();
  assert.equal((await other("login", "--save", "notes.md")).code, 1);
  await other("login");
  assert.match((await other("login", "--save", "notes.md")).out, /version 3/);
  await file("Main again");
  assert.match((await here("--save", "notes.md")).out, /handoff "main"/, "what was read of one is not forgotten with the other");
});

test("mistakes are explained", async () => {
  for (const [args, message] of [
    [["--save", "none.md"], /cannot be read: none\.md/], [["--save", "notes.md", "--versions"], /only one of/], [["--version", "x"], /has to be a number/], [["--version", "99"], /no such version/],
    [["fix", "login"], /one name at most/], [["fix login"], /A name can have up to 64/], [["--name", "login"], /--name/],
  ] as const) {
    const { code, err } = await here(...args);
    assert.equal(code, 1);
    assert.match(err, message);
  }
  await writeFile(join(work, "notes.md"), Buffer.from([0xff, 0xfe, 0x41]));
  assert.match((await here("--save", "notes.md")).err, /not plain text/);
  await file("The key is ghp_" + "a".repeat(36));
  assert.match((await here("--save", "notes.md")).err, /looks like a password/);
  await file("x".repeat(300 * 1024));
  assert.match((await here("--save", "notes.md")).err, /256 KB: The owner does not allow more/);
  assert.match((await run(process.execPath, [cli, "handoff"], {}, home)).err, /Run this in the repository/);
});
