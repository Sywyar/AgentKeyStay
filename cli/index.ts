#!/usr/bin/env node
import http from "node:http";
import { parseArgs } from "node:util";
import { android } from "./android.ts";
import { apk } from "./apk.ts";
import { replaceProgram } from "./connect.ts";
import { credential } from "./credential.ts";
import { handoff } from "./handoff.ts";
import { pair, unpair } from "./pair.ts";
import { end, request, wait } from "./request.ts";
import { Problem, ServiceError } from "./service.ts";
import { loadRelease, setup, upgrade } from "./setup.ts";
import { actAsSshKeygen } from "./sign.ts";
import { tag } from "./tag.ts";
import { openTerminal } from "./terminal.ts";
import { text } from "./text.ts";
import { version } from "./version.ts";

// Windows would look for git and other programs in the current folder first, and a repository could bring its own.
process.env.NoDefaultCurrentDirectoryInExePath = "1";

async function atTerminal<T>(change: (options: T, ...rest: [ReturnType<typeof openTerminal>, ReturnType<typeof loadRelease>]) => Promise<void>, options: T): Promise<void> {
  requireNode();
  const release = loadRelease();
  const terminal = openTerminal();
  await change(options, terminal, release).finally(terminal.close);
}

/** For the commands that people start with npx, which does not check this itself. What Git starts keeps working. */
function requireNode(): void {
  const { node } = process.versions;
  if (Number(node.split(".")[0]) < 24) throw new Problem(text.oldNode(node));
}

const value = { type: "string" } as const;
const flag = { type: "boolean" } as const;

const commands: Record<string, (args: string[]) => Promise<void>> = {
  setup: (args) => atTerminal(setup, parseArgs({ args, options: { name: value, recover: flag } }).values),
  async upgrade(args) {
    const { values } = parseArgs({ args, options: { name: value, local: flag } });
    if (!values.local) await atTerminal(upgrade, values);
    if (replaceProgram()) console.log(text.setup.localUpgraded);
    else if (values.local) throw new Problem(text.sign.notPaired);
  },
  async android(args) {
    const { positionals, values } = parseArgs({ args, allowPositionals: true, options: { name: value, remove: flag } });
    await atTerminal((options: typeof values, terminal, release) => android(positionals, options, terminal, release), values);
  },
  async pair(args) {
    requireNode();
    const { positionals, values } = parseArgs({ args, allowPositionals: true, options: { server: value, name: value, global: flag } });
    await pair(positionals, values);
  },
  unpair: (args) => unpair(parseArgs({ args, options: { server: value } }).values),
  async request(args) {
    requireNode();
    const options = { server: value, repo: value, branch: value, hours: value, reason: value, name: value, push: flag, workflow: flag, handoff: flag };
    const { positionals, values } = parseArgs({ args, allowPositionals: true, options });
    await request(positionals, values);
  },
  wait: (args) => wait(parseArgs({ args, allowPositionals: true, options: {} }).positionals),
  async tag(args) {
    const { positionals, values } = parseArgs({ args, allowPositionals: true, options: { commit: value, reason: value } });
    await tag(positionals, values);
  },
  async handoff(args) {
    // The name of the handoff comes first. "--name" would be easy to mistake for it, so there is none.
    const { positionals, values } = parseArgs({ args, allowPositionals: true, options: { save: value, version: value, versions: flag, server: value, repo: value, as: value } });
    await handoff(positionals, values);
  },
  async apk(args) {
    const { positionals, values } = parseArgs({ args, allowPositionals: true, options: { server: value } });
    await apk(positionals, values);
  },
  async end(args) {
    parseArgs({ args, options: {} });
    await end();
  },
  // Not in the help, because only Git calls it.
  credential: ([operation = ""]) => credential(operation),
};

/** As "git keystay", the program starts in the top folder of the repository. This goes back to where the person is. */
function leaveGit(): void {
  const { GIT_PREFIX: folder } = process.env;
  if (folder === undefined) return;
  // Git has set these for its own repository, but a command can be about another folder.
  for (const name of ["GIT_PREFIX", "GIT_DIR", "GIT_WORK_TREE"]) delete process.env[name];
  if (folder) process.chdir(folder);
}

async function main([name, ...args]: string[]): Promise<number> {
  if (name === "-Y") return actAsSshKeygen([name, ...args]);
  if (name === "--version") return console.log(version), 0;
  if (name !== "credential") leaveGit();
  const command = name !== undefined && Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (command) await command(args);
  else console.log(text.help);
  return command || name === undefined || name === "--help" ? 0 : 1;
}

// Without this, fetch ignores HTTPS_PROXY. The type definitions do not have the function yet.
(http as { setGlobalProxyFromEnv?: () => void }).setGlobalProxyFromEnv?.();
try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  const known = error instanceof Problem || error instanceof ServiceError || (error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS");
  // Other errors could contain file contents or addresses, so only their type is shown.
  console.error("AgentKeyStay: " + (known ? (error as Error).message : text.unexpected((error as Error).name)));
  process.exitCode = 1;
}
