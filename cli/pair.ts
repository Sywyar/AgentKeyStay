import { readFileSync } from "node:fs";
import { hostname, platform, release } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseKeyLine } from "../src/git/ssh.ts";
import { git, gitText, isRepository } from "./git.ts";
import { call, decision, newToken, Problem, readOrigin } from "./service.ts";
import { folder, saveServer, writePrivate } from "./store.ts";

const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;
const slashes = (path: string) => path.replace(/\\/g, "/");

/** Keeps a copy that outlives the npx cache, and a small script that Git can start on every system. */
function install(): string {
  const program = join(folder, "bin", "agentkeystay.mjs");
  const script = join(folder, "bin", "git-sign");
  const current = fileURLToPath(import.meta.url);
  if (current !== program) writePrivate(program, readFileSync(current));
  writePrivate(script, `#!/bin/sh
# Connects Git to AgentKeyStay. Written by "agentkeystay pair".
export NODE_USE_ENV_PROXY=1
node=${quote(slashes(process.execPath))}
[ -x "$node" ] || node=node
exec "$node" ${quote(slashes(program))} "$@"
`, 0o700);
  return slashes(script);
}

function configure(scope: "--local" | "--global", values: Record<string, string>): void {
  for (const [name, value] of Object.entries(values))
    if (!git(["config", scope, name, value])) throw new Problem(`Git did not accept the setting ${name}.`);
}

export async function pair(options: { server?: string; name?: string; global?: boolean }): Promise<void> {
  if (!options.global && !isRepository()) throw new Problem("Run this in a repository, or add --global to use it for all of them.");
  const address = options.server ?? gitText("config", "agentkeystay.server");
  if (!address) throw new Problem("Add the address of your service: npx agentkeystay pair --server https://keys.example.com");
  const url = readOrigin(address);
  const { token, tokenDigest } = newToken();
  const systems: Partial<Record<NodeJS.Platform, string>> = { win32: "Windows", darwin: "macOS", linux: "Linux" };
  const started = await call(url, "/v1/pairings", null, { name: options.name ?? hostname(), system: `${systems[platform()] ?? platform()} ${release()}`, tokenDigest });
  console.log(`Pair this computer with ${url}\n  Open:         ${started.url}\n  Pairing code: ${started.code}\nContinue only if the page shows the same code. Waiting for your answer...`);
  const status = await decision(url, "/v1/pairings/" + started.id, token);
  if (status !== "approved") throw new Problem(status === "rejected" ? "The pairing was rejected." : "The pairing expired. Run the command again.");

  const { name, email, publicKey } = await call(url, "/v1/signer", token);
  if (!parseKeyLine(publicKey)) throw new Problem("The service returned an invalid public key.");
  saveServer({ url, token, name, email, publicKey });
  const allowed = join(folder, "allowed_signers");
  writePrivate(allowed, `${email} namespaces="git" ${publicKey}\n`);
  configure(options.global ? "--global" : "--local", {
    "agentkeystay.server": url,
    "gpg.format": "ssh",
    "gpg.ssh.program": install(),
    "user.signingKey": publicKey,
    "commit.gpgSign": "true",
    // Lets git log --show-signature recognize the key. An existing list is left alone.
    ...(!gitText("config", "gpg.ssh.allowedSignersFile") && { "gpg.ssh.allowedSignersFile": slashes(allowed) }),
  });
  console.log(`Paired. ${options.global ? "All repositories on this computer" : "This repository"} now signs commits through the service.`);
  if (gitText("config", "user.name") !== name || gitText("config", "user.email") !== email)
    console.log(`Only commits by ${name} <${email}> are signed, and Git uses a different name or email here. To change it:\n  git config user.name ${quote(name)}\n  git config user.email ${quote(email)}`);
}
