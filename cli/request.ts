// Grants that are asked for by hand. An environment that is not paired gets its access this way.
import { hostname } from "node:os";
import { connect, credentialHelper, explainIdentity } from "./connect.ts";
import { currentBranch, currentRemote, currentRepository, gitText, isRepository, pushAddress } from "./git.ts";
import { readSigner } from "./pair.ts";
import { call, Problem, readOrigin, ServiceError } from "./service.ts";
import { approval, ask, keyOf, over, type BranchTarget } from "./sign.ts";
import { dropTicket, loadServer, loadTicket, loadTickets, type Server } from "./store.ts";
import { text } from "./text.ts";

type Options = { server?: string; repo?: string; branch?: string; hours?: string; reason?: string; name?: string; push?: boolean; workflow?: boolean };

/** The seconds that the grant for this target has left. Null when a new one is needed. */
async function secondsLeft(target: BranchTarget, permissions: string[]): Promise<number | null> {
  const ticket = loadTicket(keyOf(target));
  if (!ticket || !permissions.every((one) => ticket.permissions?.includes(one))) return null;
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
  const service = options.server ?? gitText("config", "agentkeystay.server");
  if (!service) throw new Problem(text.noAddress("request"));
  const url = readOrigin(service);
  const hours = Number(options.hours ?? 1);
  if (!Number.isInteger(hours) || hours < 1 || hours > 24) throw new Problem(text.request.badHours);
  const branch = options.branch ?? currentBranch();
  if (options.repo !== undefined && !/^[^/\s]+\/[^/\s]+$/.test(options.repo)) throw new Problem(text.request.badRepository);
  const repository = options.repo ?? currentRepository(branch);

  // Changing workflow files is of no use without pushing them.
  const push = !!(options.push || options.workflow);
  const permissions = ["sign", ...(push ? ["push"] : []), ...(options.workflow ? ["workflow"] : [])];
  const remote = currentRemote(branch);
  const address = pushAddress(remote);
  if (push && !address) throw new Problem(text.git.noRemote(remote));

  const known = loadServer(url);
  const server: Server = known ?? { url, token: null, client: options.name ?? hostname(), name: "", email: "", publicKey: "" };
  const target: BranchTarget = { server, repository, branch, type: gitText("rev-parse", "--verify", "--quiet", "HEAD") ? "git.branch" : "git.initial" };
  let left = await secondsLeft(target, permissions);
  if (left === null) {
    const ticket = await ask(target, permissions, options.reason ?? "", hours * 3600);
    if (ticket.waiting) await approval(target, ticket);
    left = await secondsLeft(target, permissions);
  }
  if (left === null) throw new Problem(text.sign.expired);

  const ready = { ...server, ...(await readSigner(url, loadTicket(keyOf(target))!.token)) };
  const unset = { "user.name": ready.name, "user.email": ready.email };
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
  console.log(text.request.ready(branch, repository, Math.max(1, Math.round(left / 60)), push));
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
