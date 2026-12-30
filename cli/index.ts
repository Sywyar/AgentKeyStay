#!/usr/bin/env node
import http from "node:http";
import { parseArgs } from "node:util";
import { pair, replaceProgram } from "./pair.ts";
import { Problem, ServiceError } from "./service.ts";
import { loadRelease, setup, upgrade } from "./setup.ts";
import { actAsSshKeygen } from "./sign.ts";
import { openTerminal } from "./terminal.ts";
import { text } from "./text.ts";

async function atTerminal<T>(change: (options: T, ...rest: [ReturnType<typeof openTerminal>, ReturnType<typeof loadRelease>]) => Promise<void>, options: T): Promise<void> {
  const release = loadRelease();
  const terminal = openTerminal();
  await change(options, terminal, release).finally(terminal.close);
}

async function main(args: string[]): Promise<number> {
  if (args[0] === "-Y") return actAsSshKeygen(args);
  if (args[0] === "setup") {
    const { values } = parseArgs({ args: args.slice(1), options: { name: { type: "string" }, recover: { type: "boolean" } } });
    await atTerminal(setup, values);
    return 0;
  }
  if (args[0] === "upgrade") {
    const { values } = parseArgs({ args: args.slice(1), options: { name: { type: "string" }, local: { type: "boolean" } } });
    if (!values.local) await atTerminal(upgrade, values);
    if (replaceProgram()) console.log(text.setup.localUpgraded);
    else if (values.local) throw new Problem(text.sign.notPaired);
    return 0;
  }
  if (args[0] !== "pair") {
    console.log(text.help);
    return args[0] === undefined || args[0] === "--help" ? 0 : 1;
  }
  const { values } = parseArgs({ args: args.slice(1), options: { server: { type: "string" }, name: { type: "string" }, global: { type: "boolean" } } });
  await pair(values);
  return 0;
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
