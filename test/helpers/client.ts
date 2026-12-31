// The command line with real Git, in throwaway folders with an invented owner. Importing this file sets it up.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { bundleCli } from "../../scripts/build.mjs";
import { signer, start } from "../../scripts/dev.mjs";
import { androidKey } from "./apk.ts";
import { authenticator, type Authenticator } from "./authenticator.ts";
import { unlimited } from "./site.ts";

export type Result = { code: number; out: string; err: string };
export let service: Awaited<ReturnType<typeof start>>;
let stopped: Promise<void> | undefined;
export const stop = () => (stopped ??= service?.stop());
let passkey: Authenticator;
let cookie = "";
/** The key of the app that the service signs packages for. */
export const android = androidKey();
export let home: string;
export let work: string;
export let cli: string;
// Nothing of the person running the tests may leak in: no identity, no settings, no keys.
export const environment = () => ({
  PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, "config"), GIT_CONFIG_GLOBAL: join(home, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", LC_ALL: "C.UTF-8", TMPDIR: home,
});

export function run(command: string, args: string[], extra: Record<string, string> = {}, cwd = work): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env: { ...environment(), ...extra }, stdio: ["ignore", "pipe", "pipe"] });
    let [out, err] = ["", ""];
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("close", (code) => resolve({ code: code ?? 1, out, err }));
  });
}
export const git = (...args: string[]) => run("git", args);
export async function ok(...args: string[]): Promise<string> {
  const { code, out, err } = await git(...args);
  assert.equal(code, 0, `git ${args.join(" ")}\n${out}${err}`);
  return out.trim();
}
export async function change(name: string, text = name): Promise<void> {
  await appendFile(join(work, name), text + "\n");
  await ok("add", name);
}
export const post = async (path: string, body: object) => {
  const response = await fetch(service.origin + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: service.origin, Cookie: cookie }, body: JSON.stringify(body) });
  const answer = (await response.json()) as Record<string, any>;
  assert.equal(response.status, 200, JSON.stringify(answer));
  cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  return answer;
};
export async function confirm(intent: object): Promise<void> {
  const { id, publicKey } = await post("/api/intents", intent);
  await post(`/api/intents/${id}/confirm`, passkey.get(publicKey.challenge));
}
/** Starts a program that waits for the owner, and returns once it says so. */
export async function waiting(command: string, args: string[]) {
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
// The identifier in the link is random and can contain something that looks like a code.
export const linkIn = (text: string) => ({ id: /\/[rp]\/([\w-]{22})/.exec(text)![1]!, code: /(?<![\w-])[A-Z2-9]{3}-[A-Z2-9]{3}(?![\w-])/.exec(text)![0] });
export const approve = (text: string) => confirm({ kind: "request.approve", requestId: linkIn(text).id });
export async function endGrants(branch: string): Promise<void> {
  await confirm({ kind: "sign_in" });
  const { results } = await service.db.prepare("SELECT id, body FROM records WHERE kind = 'grant'").all<{ id: string; body: string }>();
  for (const { id, body } of results) if (JSON.parse(body).subject.branch === branch) await post(`/api/grants/${id}/revoke`, {});
}
export const count = async (kind: string) => (await service.db.prepare("SELECT count(*) AS n FROM records WHERE kind = ?").bind(kind).first<{ n: number }>())!.n;
export const trusted = async (revision = "HEAD") => (await ok("log", "-1", "--format=%G? %GS", revision)) === "G " + signer.email;

after(async () => {
  await stop();
  await rm(home, { recursive: true, force: true });
});

process.umask(0o022); // A stricter setting would hide files that are readable by others.
home = await mkdtemp(join(tmpdir(), "aks-client-"));
work = join(home, "work tree"); // Paths with spaces are common on Windows.
cli = join(home, "npx", "cli.mjs");
await Promise.all([mkdir(work), bundleCli({ outfile: cli })]);
service = await start(0, { ANDROID_APP: "com.example.weather", ANDROID_REPOSITORY: "lin/a-new-project", ANDROID_CERTIFICATE: android.certificate.toString("base64url"), ANDROID_JWK: android.jwk });
await unlimited(service.db);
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
