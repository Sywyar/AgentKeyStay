import { hostname, platform, release } from "node:os";
import { resolve } from "node:path";
import { validIdentity } from "../src/git/object.ts";
import { keyLine, parseKeyLine } from "../src/git/ssh.ts";
import { connect, disconnect, explainIdentity } from "./connect.ts";
import { chosenService, enter, gitText } from "./git.ts";
import { call, decision, newToken, pageFor, Problem, readOrigin, ServiceError } from "./service.ts";
import { dropTicket, loadServer, loadServers, loadTickets, type Server } from "./store.ts";
import { text } from "./text.ts";

/** What the service signs for, asked with the token of a computer or a grant. */
export async function readSigner(url: string, token: string): Promise<Pick<Server, "name" | "email" | "publicKey">> {
  const { name, email, publicKey } = await call(url, "/v1/signer", token);
  const key = parseKeyLine(String(publicKey));
  if (!key || !validIdentity({ name, email })) throw new Problem(text.pair.badKey);
  return { name, email, publicKey: keyLine(key) };
}

async function newPairing(url: string, label: string): Promise<Server> {
  const { token, tokenDigest } = newToken();
  const systems: Partial<Record<NodeJS.Platform, string>> = { win32: "Windows", darwin: "macOS", linux: "Linux" };
  const started = await call(url, "/v1/pairings", null, { name: label, system: `${systems[platform()] ?? platform()} ${release()}`, tokenDigest });
  console.log(`${text.pair.start(url)}\n${text.link(pageFor(url, "p", started), started.code)}${text.pair.compare}\n${text.waiting}`);
  const status = await decision(url, "/v1/pairings/" + started.id, token);
  if (status !== "approved") throw new Problem(status === "rejected" ? text.pair.rejected : text.pair.expired);
  return { url, token, ...(await readSigner(url, token)) };
}

/** Sets up the repositories in the folders, the one in the current folder, or everything on this computer. */
export async function pair(names: string[], options: { server?: string; name?: string; global?: boolean }): Promise<void> {
  if (options.global && names.length) throw new Problem(text.pair.oneWay);
  const folders = (names.length ? names : ["."]).map((name) => resolve(name));
  if (!options.global) for (const folder of folders.toReversed()) enter(folder, names.length > 0);
  const url = chosenService(options.server);
  // Another repository on a computer that is already paired needs no new pairing.
  const token = loadServer(url)?.token;
  const signer = token && (await readSigner(url, token).catch((error) => (error instanceof ServiceError ? null : Promise.reject(error))));
  const server = signer ? { url, token, ...signer } : await newPairing(url, options.name ?? hostname());
  for (const folder of folders) {
    if (!options.global) enter(folder, true);
    connect(server, !!options.global);
  }
  console.log(text.pair.done(!!options.global));
  explainIdentity(server, !!options.global);
  // Only shown. What agents read belongs to the person at the computer.
  if (!signer) console.log(`\n${text.pair.skill}\n  npx skills add Sywyar/AgentKeyStay -g`);
}

/** Ends the access of this computer and puts the Git settings back, even when the service is gone. */
export async function unpair(options: { server?: string }): Promise<void> {
  const servers = loadServers();
  const wanted = options.server ? readOrigin(options.server) : servers.length === 1 ? servers[0]!.url : gitText("config", "agentkeystay.server");
  const server = servers.find(({ url }) => url === wanted);
  if (!server) throw new Problem(options.server || !servers.length ? text.unpair.notPaired : text.unpair.which(servers.map(({ url }) => url)));
  const { url, token } = server;
  const tickets = loadTickets().filter(({ key }) => key[0] === url);
  const calls = token ? [call(url, "/v1/unpair", token, {})] : tickets.map((ticket) => call(url, "/v1/grants/end", ticket.token, {}));
  const answers = await Promise.allSettled(calls);
  // A token that the service does not know has no access that could be left.
  const open = answers.some((one) => one.status === "rejected" && !(one.reason instanceof ServiceError && ["unknown_device", "invalid_token"].includes(one.reason.code)));
  for (const { key } of tickets) dropTicket(key);
  const left = disconnect(url);
  console.log(text.unpair.done(url) + (open ? "\n" + text.unpair.leftOver(url + (token ? "/manage/computers" : "/manage")) : ""));
  if (left.length) throw new Problem(text.unpair.notRestored(left));
}
