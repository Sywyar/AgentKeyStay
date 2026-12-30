// Called by Git when it needs to sign in to GitHub, after "request --push". No token is ever stored.
import { spawnSync } from "node:child_process";
import { currentRepository, gitText } from "./git.ts";
import { call, Problem, ServiceError } from "./service.ts";
import { over } from "./sign.ts";
import { dropTicket, loadTickets } from "./store.ts";
import { text } from "./text.ts";

const USER = "x-access-token";

/** Asks the sign-in settings outside this repository, as Git would have done without AgentKeyStay. */
function passOn(operation: string, input: string, extra: NodeJS.ProcessEnv = {}): boolean {
  const command = { get: "fill", store: "approve", erase: "reject" }[operation];
  // An unusable folder keeps Git from reading the settings of this repository, which lead back here.
  const env = { ...process.env, ...extra, GIT_DIR: "/nonexistent" };
  return !!command && spawnSync("git", ["credential", command], { input, stdio: ["pipe", "inherit", "inherit"], windowsHide: true, env }).status === 0;
}

/** Null without a grant. It is not requested here, because editors fetch in the background and would keep asking the owner. */
async function getToken(repository: string, branch: string): Promise<{ token: string; expiresAt: number } | null> {
  const server = gitText("config", "agentkeystay.server");
  // GitHub limits a token to a repository, not to a branch, so any grant for this repository will do.
  const tickets = loadTickets().filter(({ key, permissions, waiting }) => key[0] === server && key[1] === repository && !waiting && permissions?.includes("push"));
  for (const { key, token, permissions } of tickets.sort((a, b) => Number(b.key[2] === branch) - Number(a.key[2] === branch)))
    try {
      return await call(server, "/v1/token", token, { repository, access: permissions.includes("workflow") ? "workflow" : "push" });
    } catch (error) {
      if (!(error instanceof ServiceError && over.has(error.code))) throw error;
      dropTicket(key);
    }
  return null;
}

export async function credential(operation: string): Promise<void> {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const asked = new Map(input.split(/\r?\n/).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  if (operation !== "get") {
    if (asked.get("username") !== USER) passOn(operation, input);
    return;
  }
  try {
    const branch = gitText("branch", "--show-current");
    const repository = currentRepository(branch).toLowerCase();
    const path = asked.get("path")?.toLowerCase().replace(/\/info\/lfs$/, "").replace(/\.git$/, "");
    if (asked.get("protocol") !== "https" || asked.get("host") !== "github.com" || (path && path !== repository)) return void passOn(operation, input);
    const given = await getToken(repository, branch);
    if (given) process.stdout.write(`username=${USER}\npassword=${given.token}\npassword_expiry_utc=${given.expiresAt}\n`);
    // A question for a user name would only distract from what is missing.
    else if (!passOn(operation, input, { GIT_TERMINAL_PROMPT: "0" })) throw new Problem(text.request.pushNeeded);
  } catch (error) {
    process.stdout.write("quit=1\n");
    throw error;
  }
}
