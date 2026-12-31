// Called by Git in place of ssh-keygen, through the gpg.ssh.program setting.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { objectId, splitSignature, withSignature } from "../src/git/object.ts";
import { parseKeyLine, verifyMessage } from "../src/git/ssh.ts";
import { currentBranch, currentRepository, git, gitText, readCommits } from "./git.ts";
import { call, decision, newToken, pageFor, Problem, readOrigin, ServiceError } from "./service.ts";
import { dropTicket, loadServer, loadTicket, loadTickets, saveTicket, type Server, type Ticket } from "./store.ts";
import { text } from "./text.ts";

type Place = { server: Server; repository: string };
export type BranchTarget = Place & { type: "git.branch" | "git.initial"; branch: string };
export type Target = BranchTarget | (Place & { type: "git.tag"; tag: string; commit: string }) | (Place & { type: "handoff" });

/** Server, repository, branch or tag, and type. A tag on another commit is another request. */
export const keyOf = (target: Target) => {
  const { server, repository, type } = target;
  const which = type === "git.tag" ? [target.tag, type, target.commit] : type === "handoff" ? ["", type] : [target.branch, type];
  return [server.url, repository.toLowerCase(), ...which];
};

/** What a commit asks for by itself. After "request --push", the push that follows needs access as well. */
export const usual = () => (gitText("config", "--type=bool", "agentkeystay.push") === "true" ? ["sign", "push"] : ["sign"]);

// The grant is over. A new one may be possible, so this is not an error yet.
export const over = new Set(["grant_ended", "grant_expired", "device_removed", "invalid_token", "request_expired", "request_rejected", "grant_used"]);

/** Ends a grant or withdraws a request, and forgets it. It goes on while another repository here still uses it. */
export async function endGrant(target: Target): Promise<void> {
  const ticket = loadTicket(keyOf(target));
  if (ticket && loadTickets().filter(({ id }) => id === ticket.id).length === 1) await call(target.server.url, "/v1/grants/end", ticket.token, {}).catch(() => null);
  dropTicket(keyOf(target));
}

/** Sends one request, which can be for several branches at once. */
export async function ask(targets: Target[], permissions: string[], reason: string, duration?: number): Promise<Ticket> {
  const { server, ...first } = targets[0]!;
  const subject = targets.length > 1 ? { type: "git.branch", targets: (targets as BranchTarget[]).map(({ repository, branch }) => ({ repository, branch })) } : first;
  const { token, tokenDigest } = newToken();
  const answer = await call(server.url, "/v1/requests", server.token, { ...subject, permissions, reason, duration, client: server.client, tokenDigest });
  const { id, status, code } = answer;
  const url = pageFor(server.url, "r", answer);
  // This one replaces a grant that did not allow enough.
  for (const target of targets) await endGrant(target);
  const ticket = { id, token, url, code, permissions, waiting: status !== "approved" };
  for (const target of targets) saveTicket(keyOf(target), ticket);
  return ticket;
}

/**
 * Returns once the grant can be used. At a terminal it waits. Otherwise it stops at once, because Git shows
 * the output of this program only after it has ended, and an agent has to pass the link on.
 * `outside` means that the command was not started in the repository, where a short form set up only there is unknown.
 */
export async function approval(targets: Target[], ticket: Ticket, outside = false): Promise<Ticket> {
  const { server, type } = targets[0]!;
  const again = type === "git.tag" || type === "handoff" ? text.again : text.sign.again;
  const path = "/v1/requests/" + ticket.id;
  let { status } = await call(server.url, path, ticket.token);
  const needed = targets.map((target) => target.type === "git.tag"
    ? text.tag.needed(target.tag, target.commit.slice(0, 7), target.repository)
    : target.type === "handoff" ? text.handoff.needed(target.repository)
    : text.sign.needed(target.branch, target.repository, ticket.permissions.includes("push")));
  const link = `${needed.join("\n")}\n${text.link(ticket.url, ticket.code)}`;
  if (status === "pending") {
    if (!process.stdout.isTTY) {
      const short = gitText("config", ...(outside ? ["--global"] : []), "alias.keystay");
      throw new Problem(`${link}${again}\n${text.wait.how(`${short ? "git keystay" : "npx --yes agentkeystay"} wait ${ticket.code}`)}`);
    }
    process.stdout.write(`AgentKeyStay: ${link}${text.waiting}\n`);
    status = await decision(server.url, path, ticket.token);
  }
  if (status === "approved") {
    const ready = { ...ticket, waiting: false };
    for (const target of targets) saveTicket(keyOf(target), ready);
    return ready;
  }
  for (const target of targets) dropTicket(keyOf(target));
  throw new Problem(status === "rejected" ? text.sign.rejected : text.sign.expired);
}

/** Uses the grant for this target if there is one that allows enough, and asks for one otherwise. */
export async function withGrant<T>(target: Target, permissions: string[], reason: string, use: (ticket: Ticket) => Promise<T>, duration?: number): Promise<T> {
  let ticket = loadTicket(keyOf(target));
  if (ticket && permissions.every((one) => ticket!.permissions?.includes(one)))
    try {
      return await use(ticket.waiting ? await approval([target], ticket) : ticket);
    } catch (error) {
      if (!(error instanceof ServiceError && over.has(error.code))) throw error;
      dropTicket(keyOf(target));
    }
  if (target.type === "git.branch" || target.type === "git.initial") permissions = [...new Set([...usual(), ...permissions])];
  ticket = await ask([target], permissions, reason, duration);
  return use(ticket.waiting ? await approval([target], ticket) : ticket);
}

/** The service sees only the commit itself, so what a merge brings in has to be checked here. */
async function checkMerged(first: string, second: string, publicKey: Uint8Array): Promise<void> {
  // Commits that are already on a remote are nothing new.
  const found = git(["rev-list", second, "--not", first, "--remotes"]);
  if (!found) throw new Problem(text.git.unreadable);
  const ids = found.toString().split("\n").filter(Boolean);
  for (const [id, commit] of readCommits(ids)) {
    const parts = splitSignature(commit);
    if (!parts || !(await verifyMessage(publicKey, parts.payload, parts.signature)))
      throw new Problem(text.sign.unsignedMerge(id.slice(0, 7)));
  }
}

export function findServer(): Server {
  const address = gitText("config", "agentkeystay.server");
  const server = address ? loadServer(readOrigin(address)) : null;
  if (!server) throw new Problem(text.sign.notPaired);
  return server;
}

/** Whether one of the people in a commit or tag is the owner. One matching part is enough, and so is a header that cannot be read. */
function namesOwner(header: string, isCommit: boolean, { name, email }: Server): boolean {
  const people = [...header.matchAll(/^(?:author|committer|tagger) (.*)<(.*)> \d+ [+-]\d{4}$/gm)];
  const same = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase();
  return people.length !== (isCommit ? 2 : 1) || people.some(([, one, address]) => same(one!, name) || same(address!, email));
}

const sshKeygen = (args: string[]) => spawnSync("ssh-keygen", args, { stdio: "inherit", windowsHide: true }).status ?? 1;

async function sign(args: string[]): Promise<number> {
  const file = args.at(-1)!;
  const save = (signature: string) => writeFileSync(file + ".sig", signature, { flag: "wx" });
  const payload = readFileSync(file);
  const [header = "", ...rest] = payload.toString().split("\n\n");
  const isCommit = header.startsWith("tree ");
  const server = findServer();
  const publicKey = parseKeyLine(server.publicKey);
  const chosen = parseKeyLine(readFileSync(args[args.indexOf("-f") + 1]!, "utf8"));
  const ours = !!publicKey && !!chosen && Buffer.from(publicKey).equals(chosen);
  if (!namesOwner(header, isCommit, server)) {
    // Someone else's key signs as it would without this program.
    if (!ours) return sshKeygen(args);
    // Git's settings cannot depend on who commits. An empty signature makes Git create the commit without one.
    if (isCommit) return save(""), 0;
  }
  if (!isCommit) throw new Problem(text.sign.onlyCommits);
  if (!ours) throw new Problem(text.sign.otherKey);

  const parents = [...header.matchAll(/^parent (\w+)$/gm)].map(([, id]) => id!);
  const branch = currentBranch();
  const repository = currentRepository(branch);
  const target: Target = { server, repository, branch, type: parents.length ? "git.branch" : "git.initial" };
  const body = { repository, branch, commit: payload.toString("base64url") };
  if (parents.length === 2) await checkMerged(parents[0]!, parents[1]!, publicKey);
  let answer: { commit: string; signature: string };
  try {
    answer = await withGrant(target, ["sign"], rest.join("\n\n").trim().split("\n")[0]!, ({ token }) => call(server.url, "/v1/sign", token, body));
  } catch (error) {
    if (error instanceof ServiceError && error.code === "identity_mismatch")
      throw new Problem(text.sign.otherIdentity(server));
    throw error;
  }
  // Trust nothing: the answer has to be this key's signature for exactly this commit.
  const right = typeof answer.signature === "string" && (await verifyMessage(publicKey, payload, answer.signature)) &&
    (await objectId("commit", withSignature(payload, answer.signature))) === answer.commit;
  if (!right) throw new Problem(text.sign.wrongSignature);
  save(answer.signature);
  return 0;
}

/** Everything except signing stays with ssh-keygen and needs no network. */
export async function actAsSshKeygen(args: string[]): Promise<number> {
  return args[1] === "sign" ? sign(args) : sshKeygen(args);
}
