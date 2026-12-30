// Called by Git in place of ssh-keygen, through the gpg.ssh.program setting.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { objectId, splitSignature, withSignature } from "../src/git/object.ts";
import { parseKeyLine, verifyMessage } from "../src/git/ssh.ts";
import { currentBranch, currentRepository, gitText, readCommits } from "./git.ts";
import { call, decision, newToken, Problem, readOrigin, ServiceError } from "./service.ts";
import { dropTicket, loadServer, loadTicket, saveTicket, type Server, type Ticket } from "./store.ts";

type Target = { server: Server; repository: string; branch: string; type: "git.branch" | "git.initial" };

const keyOf = ({ server, repository, branch, type }: Target) => [server.url, repository.toLowerCase(), branch, type];

async function request(target: Target, reason: string): Promise<Ticket> {
  const { server, repository, branch, type } = target;
  const { token, tokenDigest } = newToken();
  const { id, status, url, code } = await call(server.url, "/v1/requests", server.token, { type, repository, branch, permissions: ["sign"], reason, tokenDigest });
  const ticket = { id, token, url, code, waiting: status !== "approved" };
  saveTicket(keyOf(target), ticket);
  return ticket;
}

/**
 * Returns once the grant can be used. At a terminal it waits. Otherwise it stops at once, because Git shows
 * the output of this program only after it has ended, and an agent has to pass the link on.
 */
async function approval(target: Target, ticket: Ticket): Promise<Ticket> {
  const { server, repository, branch } = target;
  const path = "/v1/requests/" + ticket.id;
  let { status } = await call(server.url, path, ticket.token);
  const link = `Approval needed to sign on ${branch} of ${repository}.\n  Open:         ${ticket.url}\n  Pairing code: ${ticket.code}\n`;
  if (status === "pending") {
    if (!process.stdout.isTTY) throw new Problem(`${link}After it is approved, run the same command again. Your changes are kept.`);
    process.stdout.write(`AgentKeyStay: ${link}Waiting for your answer...\n`);
    status = await decision(server.url, path, ticket.token);
  }
  if (status === "approved") {
    const ready = { ...ticket, waiting: false };
    saveTicket(keyOf(target), ready);
    return ready;
  }
  dropTicket(keyOf(target));
  throw new Problem(status === "rejected" ? "The request was rejected. Ask the owner before you try again." : "The request expired. Run the same command again to send a new one.");
}

// The grant is over. A new one may be possible, so this is not an error yet.
const over = new Set(["grant_ended", "grant_expired", "device_removed", "invalid_token", "request_expired", "request_rejected"]);

async function signature(target: Target, payload: Uint8Array, reason: string): Promise<{ commit: string; signature: string }> {
  const { server, repository, branch } = target;
  const body = { repository, branch, commit: Buffer.from(payload).toString("base64url") };
  let ticket = loadTicket(keyOf(target));
  if (ticket?.waiting) ticket = await approval(target, ticket).catch((error) => (error instanceof ServiceError && over.has(error.code) ? null : Promise.reject(error)));
  if (ticket)
    try {
      return await call(server.url, "/v1/sign", ticket.token, body);
    } catch (error) {
      if (!(error instanceof ServiceError) || !(over.has(error.code) || error.code === "grant_used")) throw error;
      dropTicket(keyOf(target));
    }
  ticket = await request(target, reason);
  if (ticket.waiting) ticket = await approval(target, ticket);
  return call(server.url, "/v1/sign", ticket.token, body);
}

/** The service sees only the commit itself, so what a merge brings in has to be checked here. */
async function checkMerged(first: string, second: string, publicKey: Uint8Array): Promise<void> {
  // Commits that are already on a remote are nothing new.
  const ids = gitText("rev-list", second, "--not", first, "--remotes").split("\n").filter(Boolean);
  for (const [id, commit] of readCommits(ids)) {
    const parts = splitSignature(commit);
    if (!parts || !(await verifyMessage(publicKey, parts.payload, parts.signature)))
      throw new Problem(`The merged branch contains ${id.slice(0, 7)}, which is not on GitHub and not signed by this service. Push that branch first, or recreate the commit.`);
  }
}

export function findServer(): Server {
  const address = gitText("config", "agentkeystay.server");
  const server = address ? loadServer(readOrigin(address)) : null;
  if (!server) throw new Problem("This computer is not paired. The owner has to run: npx agentkeystay pair --server ADDRESS");
  return server;
}

async function sign(args: string[]): Promise<void> {
  const file = args.at(-1)!;
  const payload = readFileSync(file);
  if (!payload.subarray(0, 5).equals(Buffer.from("tree "))) throw new Problem("Only commits can be signed this way. A tag needs its own approval.");
  const server = findServer();
  const publicKey = parseKeyLine(server.publicKey);
  const chosen = parseKeyLine(readFileSync(args[args.indexOf("-f") + 1]!, "utf8"));
  if (!publicKey || !chosen || !Buffer.from(publicKey).equals(chosen)) throw new Problem("user.signingKey is not the key of this service. Pair this computer again to correct it.");

  const text = payload.toString();
  const [header = "", ...rest] = text.split("\n\n");
  const parents = [...header.matchAll(/^parent (\w+)$/gm)].map(([, id]) => id!);
  const branch = currentBranch();
  const target: Target = { server, repository: currentRepository(branch), branch, type: parents.length ? "git.branch" : "git.initial" };
  if (parents.length === 2) await checkMerged(parents[0]!, parents[1]!, publicKey);
  let answer;
  try {
    answer = await signature(target, payload, rest.join("\n\n").trim().split("\n")[0]!);
  } catch (error) {
    if (error instanceof ServiceError && error.code === "identity_mismatch")
      throw new Problem(`Only commits by ${server.name} <${server.email}> are signed. Check user.name, user.email and the author of this commit.`);
    throw error;
  }
  // Trust nothing: the answer has to be this key's signature for exactly this commit.
  const right = typeof answer.signature === "string" && (await verifyMessage(publicKey, payload, answer.signature)) &&
    (await objectId("commit", withSignature(payload, answer.signature))) === answer.commit;
  if (!right) throw new Problem("The service returned a wrong signature, so nothing was committed. Check the service before you continue.");
  writeFileSync(file + ".sig", answer.signature, { flag: "wx" });
}

/** Everything except signing stays with ssh-keygen and needs no network. */
export async function actAsSshKeygen(args: string[]): Promise<number> {
  if (args[1] !== "sign") return spawnSync("ssh-keygen", args, { stdio: "inherit", windowsHide: true }).status ?? 1;
  await sign(args);
  return 0;
}
