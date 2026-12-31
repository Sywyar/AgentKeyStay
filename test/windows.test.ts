// What is different on Windows. The other tests run on Linux only.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";

const cli = resolve("dist", "cli.mjs");
const only = { skip: process.platform !== "win32" && "only on Windows" };
let folder: string;
let repository: string;
let env: NodeJS.ProcessEnv;

before(async () => {
  folder = await mkdtemp(join(tmpdir(), "aks windows "));
  repository = join(folder, "it's a project");
  env = { ...process.env, APPDATA: join(folder, "app data"), XDG_CONFIG_HOME: join(folder, "app data"), GIT_CONFIG_GLOBAL: join(folder, "gitconfig"), AGENTKEYSTAY_LANG: "en" };
  await mkdir(repository);
  execFileSync("git", ["init", "-q"], { cwd: repository, env });
});
after(() => rm(folder, { recursive: true, force: true }));

test("a git.exe in the repository is not started", only, async (t) => {
  const planted = join(repository, "git.exe");
  await copyFile(join(process.env.SystemRoot!, "System32", "whoami.exe"), planted);
  t.after(() => rm(planted));
  const plain = spawnSync("git", ["--version"], { cwd: repository, env, encoding: "utf8" });
  assert.doesNotMatch(plain.stdout, /git version/, "without protection, Windows takes the one from the folder");
  const { stderr } = spawnSync(process.execPath, [cli, "handoff"], { cwd: repository, env, encoding: "utf8" });
  assert.match(stderr, /Add the address of the service/, "Git has answered that this is a repository");
});

test("the short form works from a folder with spaces and quotes", async () => {
  const installed = join(folder, "app data", "agentkeystay");
  await mkdir(join(installed, "bin"), { recursive: true });
  await writeFile(join(installed, "bin", "agentkeystay.mjs"), "// An earlier version");
  await writeFile(join(installed, "places.json"), JSON.stringify([{ server: "https://keys.example.com", gitDir: null, values: {} }]));
  const run = (command: string, ...args: string[]) => spawnSync(command, args, { cwd: repository, env, encoding: "utf8" });
  const updated = run(process.execPath, cli, "upgrade", "--local");
  assert.equal(updated.status, 0, updated.stderr);
  const { version } = JSON.parse(await readFile("package.json", "utf8"));
  const { stdout, stderr } = run("git", "keystay", "--version");
  assert.equal(stdout.trim(), version, stderr);
  await mkdir(join(repository, "sub"));
  assert.match(run("git", "-C", "sub", "keystay", "handoff").stderr, /Add the address of the service/);
});
