// What signing needs on this computer: the program, the known keys and the Git settings. All of it can be undone.
import { existsSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { git, gitText } from "./git.ts";
import { Problem } from "./service.ts";
import { dropServer, folder, loadServers, readJson, saveServer, writePrivate, type Server } from "./store.ts";
import { text } from "./text.ts";

export const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
const slashes = (path: string) => path.replace(/\\/g, "/");
const program = join(folder, "bin", "agentkeystay.mjs");
const script = join(folder, "bin", "git-sign");
const allowed = join(folder, "allowed_signers");
/** The value that makes Git ask this program for a sign-in. */
export const credentialHelper = `!${quote(slashes(script))} credential`;
/** Every command as "git keystay", in each shell. Unlike with npx, no file in the repository can take its place. */
const alias: [string, string[]][] = [["alias.keystay", [`!${quote(slashes(script))}`]]];

/** Keeps a copy that outlives the npx cache, and a small script that Git can start on every system. */
function install(): string {
  const current = fileURLToPath(import.meta.url);
  if (current !== program) writePrivate(program, readFileSync(current));
  writePrivate(script, `#!/bin/sh
# Connects Git to AgentKeyStay. Written by "agentkeystay pair" or "agentkeystay request".
export NODE_USE_ENV_PROXY=1
node=${quote(slashes(process.execPath))}
[ -x "$node" ] || node=node
exec "$node" ${quote(slashes(program))} "$@"
`, 0o700);
  return slashes(script);
}

/** One repository, or the global settings when `gitDir` is null, with the values of each setting before and after the change. */
type Place = { server: string; gitDir: string | null; values: Record<string, [before: string[], after: string[]]> };
const placesFile = join(folder, "places.json");
const loadPlaces = () => readJson<Place[]>(placesFile) ?? [];
const savePlaces = (places: Place[]) => writePrivate(placesFile, JSON.stringify(places, null, 2) + "\n");

const config = (gitDir: string | null, ...args: string[]) =>
  git(gitDir === null ? ["config", "--global", ...args] : [`--git-dir=${gitDir}`, "config", "--local", ...args]);
const valuesOf = (gitDir: string | null, name: string) => config(gitDir, "-z", "--get-all", name)?.toString().split("\0").slice(0, -1) ?? [];
const same = (one: string[], other: string[]) => JSON.stringify(one) === JSON.stringify(other);
function setValues(gitDir: string | null, name: string, values: string[]): void {
  if (valuesOf(gitDir, name).length) config(gitDir, "--unset-all", name);
  for (const value of values) config(gitDir, "--add", name, value);
  if (!same(valuesOf(gitDir, name), values)) throw new Problem(text.git.badSetting(name));
}

const saveAllowed = () => writePrivate(allowed, loadServers().map(({ email, publicKey }) => `${email} namespaces="git" ${publicKey}\n`).join(""));

/** Writes settings in one place, and remembers what was there before. */
function change(server: string, gitDir: string | null, wanted: [name: string, after: string[]][]): void {
  const places = loadPlaces();
  const values = { ...places.find((one) => one.gitDir === gitDir)?.values };
  for (const [name, after] of wanted) {
    const now = valuesOf(gitDir, name);
    const earlier = values[name];
    // What an earlier pairing wrote is not what the owner had.
    values[name] = [earlier && same(earlier[1], now) ? earlier[0] : now, after];
  }
  savePlaces([...places.filter((one) => one.gitDir !== gitDir), { server, gitDir, values }]);
  for (const [name, after] of wanted) setValues(gitDir, name, after);
}

/** Replaces the program that Git starts. False when this computer has none. */
export function replaceProgram(): boolean {
  if (!existsSync(program)) return false;
  install();
  // An earlier version may have connected these places without it.
  for (const { server, gitDir } of loadPlaces()) if (gitDir === null || existsSync(gitDir)) change(server, gitDir, alias);
  return true;
}

/** Makes Git sign through this service, in the current repository or everywhere. */
export function connect(server: Server, everywhere: boolean, more: Record<string, string | string[]> = {}): void {
  saveServer(server);
  saveAllowed();
  const list = gitText("config", "gpg.ssh.allowedSignersFile");
  const wanted = Object.entries<string | string[]>({
    "agentkeystay.server": server.url,
    "gpg.format": "ssh",
    "gpg.ssh.program": install(),
    "user.signingKey": server.publicKey,
    "commit.gpgSign": "true",
    // Lets git log --show-signature recognize the key. An existing list is left alone.
    ...((!list || list === slashes(allowed)) && { "gpg.ssh.allowedSignersFile": slashes(allowed) }),
    ...more,
  }).map(([name, value]): [string, string[]] => [name, [value].flat()]).concat(alias);
  const gitDir = everywhere ? null : gitText("rev-parse", "--path-format=absolute", "--git-common-dir");
  change(server.url, gitDir, wanted);
  // Settings of a single working tree or of this repository can count more than what was just written.
  const other = wanted.filter(([name, after]) => after.length === 1 && gitText("config", name) !== after[0]).map(([name]) => name);
  if (other.length) console.error(text.git.overruled(other));
}

/** Puts every setting back that still has the value written by `connect`, and forgets the service. Returns the settings that Git did not let go. */
export function disconnect(url: string): string[] {
  const places = loadPlaces();
  const left: string[] = [];
  for (const { gitDir, values } of places.filter((one) => one.server === url)) {
    if (gitDir !== null && !existsSync(gitDir)) continue;
    for (const [name, [before, after]] of Object.entries(values))
      try {
        if (same(valuesOf(gitDir, name), after)) setValues(gitDir, name, before);
      } catch {
        left.push(`${gitDir ?? "--global"}  ${name}`);
      }
  }
  savePlaces(places.filter((one) => one.server !== url));
  dropServer(url);
  if (loadServers().length) return saveAllowed(), left;
  for (const name of ["bin", "servers", "grants", "allowed_signers", "places.json"]) rmSync(join(folder, name), { recursive: true, force: true });
  try {
    rmdirSync(folder);
  } catch {
    // Something else is in it.
  }
  return left;
}

/** Only the owner's name and email are signed, and changing them is up to the person at the computer. */
export function explainIdentity({ name, email }: Server, everywhere: boolean): void {
  const command = `git config ${everywhere ? "--global " : ""}user`;
  if (gitText("config", "user.name") !== name || gitText("config", "user.email") !== email)
    console.log(`${text.pair.otherIdentity({ name, email })}\n  ${command}.name ${quote(name)}\n  ${command}.email ${quote(email)}`);
}
