// Grants that are asked for by hand. An environment that is not paired gets its access this way.
import { hostname } from "node:os";
import { connect, explainIdentity } from "./connect.ts";
import { currentBranch, currentRepository, gitText, isRepository } from "./git.ts";
import { readSigner } from "./pair.ts";
import { call, Problem, readOrigin, ServiceError } from "./service.ts";
import { approval, ask, keyOf, over, type Target } from "./sign.ts";
import { dropTicket, loadServer, loadTicket, loadTickets, type Server } from "./store.ts";
import { text } from "./text.ts";

type Options = { server?: string; repo?: string; branch?: string; hours?: string; reason?: string; name?: string };

/** The seconds that the grant for this target has left. Null when a new one is needed. */
async function secondsLeft(target: Target): Promise<number | null> {
  const ticket = loadTicket(keyOf(target));
  if (!ticket) return null;
  try {
    const { id, token } = ticket.waiting ? await approval(target, ticket) : ticket;
    const { grant } = await call(target.server.url, "/v1/requests/" + id, token);
    if (grant) return grant.expiresAt - Date.now() / 1000;
  } catch (error) {
    if (!(error instanceof ServiceError && over.has(error.code))) throw error;
  }
  dropTicket(keyOf(target));
  return null;
}

export async function request(options: Options): Promise<void> {
  if (!isRepository()) throw new Problem(text.request.noRepository);
  const address = options.server ?? gitText("config", "agentkeystay.server");
  if (!address) throw new Problem(text.noAddress("request"));
  const url = readOrigin(address);
  const hours = Number(options.hours ?? 1);
  if (!Number.isInteger(hours) || hours < 1 || hours > 24) throw new Problem(text.request.badHours);
  const branch = options.branch ?? currentBranch();
  if (options.repo !== undefined && !/^[^/\s]+\/[^/\s]+$/.test(options.repo)) throw new Problem(text.request.badRepository);
  const repository = options.repo ?? currentRepository(branch);

  const known = loadServer(url);
  const server: Server = known ?? { url, token: null, client: options.name ?? hostname(), name: "", email: "", publicKey: "" };
  const target: Target = { server, repository, branch, type: gitText("rev-parse", "--verify", "--quiet", "HEAD") ? "git.branch" : "git.initial" };
  let left = await secondsLeft(target);
  if (left === null) {
    const ticket = await ask(target, options.reason ?? "", hours * 3600);
    if (ticket.waiting) await approval(target, ticket);
    left = await secondsLeft(target);
  }
  if (left === null) throw new Problem(text.sign.expired);

  const ready = { ...server, ...(await readSigner(url, loadTicket(keyOf(target))!.token)) };
  const unset = { "user.name": ready.name, "user.email": ready.email };
  connect(ready, false, {
    // A remote that goes through a proxy does not show which repository it is.
    ...(options.repo && { "agentkeystay.repository": repository }),
    ...Object.fromEntries(Object.entries(unset).filter(([name]) => !gitText("config", name))),
  });
  console.log(text.request.ready(branch, repository, Math.max(1, Math.round(left / 60))));
  explainIdentity(ready);
}

/** Ends every grant that this computer holds for the current repository. */
export async function end(): Promise<void> {
  if (!isRepository()) throw new Problem(text.request.noRepository);
  const repository = currentRepository(gitText("branch", "--show-current")).toLowerCase();
  const tickets = loadTickets().filter(({ key }) => key[1] === repository);
  for (const { key, token } of tickets) {
    await call(key[0]!, "/v1/grants/end", token, {}).catch((error) => (error instanceof ServiceError && over.has(error.code) ? null : Promise.reject(error)));
    dropTicket(key);
  }
  console.log(text.end.done(tickets.length));
}
