// Notes in which one agent leaves its progress for the next one in the same repository.
import { lstatSync, readFileSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { LIMITS, MAIN_HANDOFF } from "../src/core/types.ts";
import { chosenService, currentRepository, gitText, isRepository } from "./git.ts";
import { call, Problem, ServiceError } from "./service.ts";
import { over, withGrant, type Target } from "./sign.ts";
import { loadServer, loadTickets, readJson, writePrivate, type Server } from "./store.ts";
import { text } from "./text.ts";

type Options = { save?: string; version?: string; versions?: boolean; server?: string; repo?: string; as?: string };
type Facts = { version: number; client: string; paired: boolean; savedAt: number };
type Answer = Facts & { name: string; text: string; versions: Facts[]; others: (Facts & { name: string })[] };

/** Which version of each handoff was read last in this working copy. Saving over a newer one is refused. */
const seenFile = () => gitText("rev-parse", "--git-path", "agentkeystay-handoff");
type Seen = { repository: string; versions: Record<string, number> };

const author = ({ client, paired }: Facts) => (paired ? client : `${client} (${text.handoff.unpaired})`);

const inWords = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";

function readText(path: string): string {
  // A repository can contain a link to any file on this computer.
  if (path !== "-" && lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() && statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Problem(text.handoff.isLink(path));
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(readFileSync(path === "-" ? 0 : path));
  } catch (error) {
    throw new Problem(error instanceof TypeError ? text.service.errors.handoff_not_text! : text.handoff.notFound(path));
  }
}

/** Uses a grant that covers the handoff together with other work, if there is one. */
async function withAccess<T>(target: Target, use: (token: string) => Promise<T>): Promise<T> {
  const { server, repository } = target;
  const shared = loadTickets().find(({ key, permissions, waiting }) => key[0] === server.url && key[1] === repository.toLowerCase() && !waiting && permissions?.includes("handoff"));
  if (shared)
    try {
      return await use(shared.token);
    } catch (error) {
      if (!(error instanceof ServiceError && over.has(error.code))) throw error;
    }
  // Work that is not paired can take a day with one approval: it is read first and saved last.
  return withGrant(target, ["handoff"], "", ({ token }) => use(token), server.token ? undefined : LIMITS.grantMax);
}

export async function handoff([name = MAIN_HANDOFF, ...rest]: string[], options: Options): Promise<void> {
  const t = text.handoff;
  if (rest.length) throw new Problem(t.oneName);
  if ([options.save, options.version, options.versions].filter((one) => one !== undefined).length > 1) throw new Problem(t.one);
  if (options.version !== undefined && !/^[1-9]\d{0,8}$/.test(options.version)) throw new Problem(t.badVersion);
  if (!isRepository()) throw new Problem(text.request.noRepository);
  const url = chosenService(options.server);
  const server: Server = loadServer(url) ?? { url, token: null, client: options.as ?? hostname(), name: "", email: "", publicKey: "" };
  const repository = options.repo ?? currentRepository(gitText("branch", "--show-current"));
  const target: Target = { server, repository, type: "handoff" };
  const place = [url, repository.toLowerCase()].join(" ");
  const stored = readJson<Seen>(seenFile());
  const seen = new Map(stored?.repository === place ? Object.entries(stored.versions ?? {}) : []);
  const remember = (name: string, version: number) =>
    writePrivate(seenFile(), JSON.stringify({ repository: place, versions: Object.fromEntries(seen.set(name, version)) } satisfies Seen) + "\n");

  if (options.save !== undefined) {
    const content = readText(options.save);
    const base = seen.get(name.normalize("NFC")) ?? 0;
    const saved = await withAccess(target, (token) => call(url, "/v1/handoff", token, { repository, name, base, text: content }));
    remember(saved.name, saved.version);
    return console.log(t.saved(repository, saved.name, saved.version));
  }

  const query = new URLSearchParams({ repository, name, ...(options.version && { version: options.version }) });
  const found: Answer = await withAccess(target, (token) => call(url, "/v1/handoff?" + query, token));
  const others = found.others.map((one) => `  ${one.name}  (${inWords(one.savedAt)}, ${author(one)})`);
  if (others.length && !options.versions) console.error(t.others(others.join("\n")));
  if (!found.version) return console.log(t.none(repository, found.name));
  if (options.versions) return console.log(found.versions.map((one) => `${String(one.version).padStart(4)}  ${inWords(one.savedAt)}  ${author(one)}`).join("\n"));
  if (!options.version) remember(found.name, found.version);
  // Apart from the text, so that the output can go into a file.
  console.error(t.shown(repository, found.name, found.version, inWords(found.savedAt), author(found)));
  process.stdout.write(found.text.endsWith("\n") ? found.text : found.text + "\n");
}
