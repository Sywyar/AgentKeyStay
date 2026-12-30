// Private files of the command line: the servers this computer knows and the grants in use.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const { APPDATA, XDG_CONFIG_HOME } = process.env;
export const folder = join((process.platform === "win32" && APPDATA) || XDG_CONFIG_HOME || join(homedir(), ".config"), "agentkeystay");

/** Written next to the target and moved into place, so that no one ever reads half a file. */
export function writePrivate(path: string, content: string | Buffer, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const draft = `${path}.${randomUUID()}`;
  writeFileSync(draft, content, { mode, flag: "wx" });
  renameSync(draft, path);
}

export function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/** A service that Git uses here, and what it signs for. Without a token this computer is not paired and calls itself `client`. */
export type Server = { url: string; token: string | null; client?: string; name: string; email: string; publicKey: string };

const serverFile = (url: string) => join(folder, "servers", new URL(url).host.replace(/[^\w.-]/g, "_") + ".json");
export const loadServer = (url: string) => readJson<Server>(serverFile(url));
export const dropServer = (url: string) => rmSync(serverFile(url), { force: true });
export const saveServer = (server: Server) => writePrivate(serverFile(server.url), JSON.stringify(server, null, 2) + "\n");

/** Every readable JSON file in one of the folders. */
function loadAll<T>(name: string): T[] {
  try {
    return readdirSync(join(folder, name)).filter((file) => file.endsWith(".json")).flatMap((file) => readJson<T>(join(folder, name, file)) ?? []);
  } catch {
    return []; // There is no such folder yet.
  }
}
export const loadServers = () => loadAll<Server>("servers");

/** A grant, or a request that still waits for the owner. */
export type Ticket = { id: string; token: string; url: string; code: string; permissions: string[]; waiting: boolean };

const DAY = 86400_000;
const ticketFile = (key: string[]) => join(folder, "grants", createHash("sha256").update(JSON.stringify(key)).digest("hex") + ".json");
export const loadTickets = () => loadAll<Ticket & { key: string[] }>("grants").filter(({ key }) => Array.isArray(key));
export const loadTicket = (key: string[]) => readJson<Ticket>(ticketFile(key));
export const dropTicket = (key: string[]) => rmSync(ticketFile(key), { force: true });
export function saveTicket(key: string[], ticket: Ticket): void {
  const path = ticketFile(key);
  writePrivate(path, JSON.stringify({ ...ticket, key }) + "\n");
  // No grant lasts longer than a day.
  for (const name of readdirSync(dirname(path))) {
    const file = join(dirname(path), name);
    if ((statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) < Date.now() - 2 * DAY) rmSync(file, { force: true });
  }
}
