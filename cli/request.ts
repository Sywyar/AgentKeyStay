// Grants that are asked for by hand. An environment that is not paired gets its access this way.
import { hostname } from "node:os";
import { resolve } from "node:path";
import { LIMITS } from "../src/core/types.ts";
import { connect, credentialHelper, explainIdentity } from "./connect.ts";
import { chosenService, currentBranch, currentRemote, currentRepository, enter, gitText, isRepository, pushAddress } from "./git.ts";
import { readSigner } from "./pair.ts";
import { call, decision, Problem, ServiceError } from "./service.ts";
import { approval, ask, keyOf, over, usual, type BranchTarget } from "./sign.ts";
import { dropTicket, loadServer, loadTicket, loadTickets, type Server, type Ticket } from "./store.ts";
import { text } from "./text.ts";

type Options = { server?: string; repo?: string; branch?: string; hours?: string; reason?: string; name?: string; push?: boolean; workflow?: boolean; handoff?: boolean };

/** The seconds left for each target that has a grant which allows enough. */
async function secondsLeft(targets: BranchTarget[], permissions: string[]): Promise<Map<BranchTarget, number>> {
  // Targets that were asked for together share a ticket.
  const shared = new Map<string, { ticket: Ticket; members: BranchTarget[] }>();
  for (const target of targets) {
    const ticket = loadTicket(keyOf(target));
    if (!ticket || !permissions.every((one) => ticket.permissions?.includes(one))) continue;
    const known = shared.get(ticket.id);
    if (known) known.members.push(target);
    else shared.set(ticket.id, { ticket, members: [target] });
  }
  const left = new Map<BranchTarget, number>();
  for (const { ticket, members } of shared.values())
    try {
      const { id, token } = ticket.waiting ? await approval(members, ticket, true) : ticket;
      const { grant } = await call(members[0]!.server.url, "/v1/requests/" + id, token);
      for (const target of members) {
        if (grant) left.set(target, grant.expiresAt - Date.now() / 1000);
        else dropTicket(keyOf(target));
      }
    } catch (error) {
      if (!(error instanceof ServiceError && over.has(error.code))) throw error;
      for (const target of members) dropTicket(keyOf(target));
    }
  return left;
}

/** Asks once for the repositories in all of the folders, or for the one in the current folder. */
export async function request(names: string[], options: Options): Promise<void> {
  const folders = [...new Set((names.length ? names : ["."]).map((name) => resolve(name)))];
  const several = folders.length > 1;
  const connected = new Set(folders.map((folder) => (enter(folder, names.length > 0), gitText("config", "agentkeystay.server"))));
  connected.delete("");
  if (options.server === undefined && connected.size > 1) throw new Problem(text.request.severalServices);
  const url = chosenService(options.server, [...connected][0]);
  const hours = Number(options.hours ?? 1);
  if (!Number.isInteger(hours) || hours < 1 || hours > 24) throw new Problem(text.request.badHours);
  if (options.repo !== undefined && !/^[^/\s]+\/[^/\s]+$/.test(options.repo)) throw new Problem(text.request.badRepository);
  if (options.repo !== undefined && several) throw new Problem(text.request.oneRepository);

  // Changing workflow files is of no use without pushing them.
  const push = !!(options.push || options.workflow);
  const permissions = ["sign", ...(push ? ["push"] : []), ...(options.workflow ? ["workflow"] : []), ...(options.handoff ? ["handoff"] : [])];
  const known = loadServer(url);
  const server: Server = known ?? { url, token: null, client: options.name ?? hostname(), name: "", email: "", publicKey: "" };
  const targets = new Map<string, BranchTarget>();
  const wanted = new Set(permissions);
  const places = folders.map((folder) => {
    enter(folder, true);
    const branch = options.branch ?? currentBranch();
    const repository = options.repo ?? currentRepository(branch);
    const remote = currentRemote(branch);
    const address = pushAddress(remote);
    if (push && !address) throw new Problem(text.git.noRemote(remote));
    const type = gitText("rev-parse", "--verify", "--quiet", "HEAD") ? "git.branch" : "git.initial";
    // The first commit has a grant of its own.
    if (several && type === "git.initial") throw new Problem(text.request.noCommits(folder));
    for (const one of usual()) wanted.add(one);
    const key = keyOf({ server, repository, branch, type }).join("\n");
    // Two folders can hold the same branch.
    const target = targets.get(key) ?? { server, repository, branch, type };
    targets.set(key, target);
    return { folder, target, remote, address };
  });

  const all = [...targets.values()];
  let left = await secondsLeft(all, permissions);
  const missing = all.filter((target) => !left.has(target));
  if (missing.length > LIMITS.targets) throw new Problem(text.request.tooMany(LIMITS.targets));
  if (missing.length) {
    const ticket = await ask(missing, [...wanted], options.reason ?? "", hours * 3600);
    if (ticket.waiting) await approval(missing, ticket, true);
    left = await secondsLeft(all, permissions);
  }
  if (left.size < all.length) throw new Problem(text.sign.expired);

  const ready = { ...server, ...(await readSigner(url, loadTicket(keyOf(all[0]!))!.token)) };
  const unset = { "user.name": ready.name, "user.email": ready.email };
  for (const { folder, target, remote, address } of places) {
    enter(folder, true);
    const { repository, branch } = target;
    connect(ready, false, {
      // A remote that goes through a proxy does not show which repository it is.
      ...(options.repo && { "agentkeystay.repository": repository }),
      ...(push && {
        "agentkeystay.push": "true",
        // The empty value leaves out helpers from other settings, which would be asked first.
        "credential.https://github.com.helper": ["", credentialHelper],
        "credential.https://github.com.useHttpPath": "true",
        // The token works only over HTTPS. Fetching stays as it is.
        ...(!/^https:\/\/github\.com\//i.test(address) && { [`remote.${remote}.pushurl`]: `https://github.com/${repository}.git` }),
      }),
      ...Object.fromEntries(Object.entries(unset).filter(([name]) => !gitText("config", name))),
    });
    console.log(text.request.ready(branch, repository, Math.max(1, Math.round(left.get(target)! / 60)), push));
    explainIdentity(ready, false);
  }
  console.log(text.request.finish);
}

/** Ends when the owner has decided. An agent runs this in the background, so nobody has to tell it. */
export async function wait(codes: string[]): Promise<void> {
  const [given] = codes;
  if (!given || codes.length > 1) throw new Problem(text.wait.oneCode);
  const code = given.toUpperCase();
  const ticket = loadTickets().find((one) => one.code === code);
  if (!ticket) throw new Problem(text.wait.unknown(code));
  console.log(text.waiting);
  // What to do with the answer is up to the command that asked. It finds the same request again.
  const status = await decision(ticket.key[0]!, "/v1/requests/" + ticket.id, ticket.token).catch((error) => {
    if (error instanceof ServiceError && over.has(error.code)) return "expired";
    throw error;
  });
  if (status !== "approved") throw new Problem(status === "rejected" ? text.sign.rejected : text.sign.expired);
  console.log(text.wait.approved);
}

/** Ends every grant that this computer holds for the current repository, also for others that it was given for. */
export async function end(): Promise<void> {
  if (!isRepository()) throw new Problem(text.request.noRepository);
  const repository = currentRepository(gitText("branch", "--show-current")).toLowerCase();
  const tickets = loadTickets();
  const ended = new Map(tickets.filter(({ key }) => key[1] === repository).map((ticket) => [ticket.id, ticket]));
  for (const { id, key, token } of ended.values()) {
    await call(key[0]!, "/v1/grants/end", token, {}).catch((error) => (error instanceof ServiceError && over.has(error.code) ? null : Promise.reject(error)));
    for (const ticket of tickets) if (ticket.id === id) dropTicket(ticket.key);
  }
  console.log(text.end.done(ended.size));
}
