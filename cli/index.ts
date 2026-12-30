#!/usr/bin/env node
import http from "node:http";
import { parseArgs } from "node:util";
import { pair } from "./pair.ts";
import { Problem, ServiceError } from "./service.ts";
import { loadRelease, setup } from "./setup.ts";
import { actAsSshKeygen } from "./sign.ts";
import { openTerminal } from "./terminal.ts";
import { text } from "./text.ts";

async function main(args: string[]): Promise<number> {
  if (args[0] === "-Y") return actAsSshKeygen(args);
  if (args[0] === "setup") {
    const { values } = parseArgs({ args: args.slice(1), options: { name: { type: "string" }, recover: { type: "boolean" } } });
    const release = loadRelease();
    const terminal = openTerminal();
    await setup(values, terminal, release).finally(terminal.close);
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
