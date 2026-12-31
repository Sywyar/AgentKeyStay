// Creates and upgrades the service in the owner's Cloudflare account. Every step can be repeated after an interruption.
import { createHash, randomBytes, webcrypto } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validIdentity, type Identity } from "../src/git/object.ts";
import { cloudflare, CloudflareError, NEW_TOKEN_PAGE, TOKENS_PAGE, type Cloudflare } from "./cloudflare.ts";
import { gitText } from "./git.ts";
import { Problem } from "./service.ts";
import type { Terminal } from "./terminal.ts";
import { text } from "./text.ts";
import { version } from "./version.ts";

export type Release = { version: string; worker: string; migrations: { name: string; sql: string }[] };
type Named = { id: string; name: string };
type Binding = { type: string; name: string; text?: string; id?: string; database_id?: string };
/** What is needed to work on one service. */
type Target = { api: Cloudflare; account: string; name: string; script: string; zones: Named[] };
type Service = { origin: string; database: string; bindings: string[]; version: string };

const COMPATIBILITY_DATE = "2026-12-08";
const SETUP_LIFETIME = 3600;
const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** The parts of the npm package that end up in Cloudflare. */
export function loadRelease(): Release {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const folder = join(here, "..", "migrations");
    const names = readdirSync(folder).filter((name) => name.endsWith(".sql")).sort();
    return {
      version,
      worker: readFileSync(join(here, "worker.js"), "utf8"),
      migrations: names.map((name) => ({ name, sql: readFileSync(join(folder, name), "utf8") })),
    };
  } catch {
    throw new Problem(text.setup.incomplete);
  }
}

export async function choose<T extends { name: string }>(terminal: Terminal, title: string, options: T[]): Promise<T> {
  if (options.length === 1) return options[0]!;
  terminal.say(`${title}\n${options.map(({ name }, index) => `  ${index + 1}  ${name}`).join("\n")}`);
  for (;;) {
    const chosen = options[Number(await terminal.ask(text.setup.number, "1")) - 1];
    if (chosen) return chosen;
  }
}

export const agreed = async (terminal: Terminal, question: string) => /^y(es)?$/i.test(await terminal.ask(`${question} (y/n)`));

const unlessMissing = (error: unknown): null => {
  if (error instanceof CloudflareError && error.status === 404) return null;
  throw error;
};

/** The service with this name. Null when nothing has that name yet. */
export async function findService({ api, script, name }: Target): Promise<Service | null> {
  const settings = await api<{ bindings: Binding[] }>("GET", script + "/settings").catch(unlessMissing);
  if (!settings) return null;
  const binding = (type: string, wanted: string) => settings.bindings.find((one) => one.type === type && one.name === wanted);
  const database = binding("d1", "DB");
  const [origin, id] = [binding("plain_text", "ORIGIN")?.text, database?.id ?? database?.database_id];
  if (!origin || !id || !binding("secret_key", "SIGNING_KEY")) throw new Problem(text.setup.otherWorker(name));
  return { origin, database: id, bindings: settings.bindings.map((one) => one.name), version: binding("plain_text", "VERSION")?.text ?? "" };
}

const query = <T>({ api, account }: Target, database: string, sql: string) =>
  api<{ results: T[] }[]>("POST", `/accounts/${account}/d1/database/${database}/query`, { sql });

async function count(target: Target, database: string, what: string): Promise<number> {
  const [answer] = await query<{ n: number }>(target, database, `SELECT count(*) AS n FROM ${what}`);
  return answer!.results[0]!.n;
}

/** Host names are bound to passkeys, so the choice is made once. */
async function chooseAddress({ api, account, name, zones }: Target, terminal: Terminal): Promise<string> {
  const t = text.setup;
  const path = `/accounts/${account}/workers/subdomain`;
  let free = (await api<{ subdomain: string } | null>("GET", path).catch(unlessMissing))?.subdomain;
  const own = zones.slice(0, 5).map((zone) => `keys.${zone.name}`);
  const options = [`${name}.${free ?? `<${t.freeName}>`}.workers.dev`, ...own];
  terminal.say(`${t.address}\n${options.map((host, index) => `  ${index + 1}  ${host}`).join("\n")}`);
  for (;;) {
    const answer = (await terminal.ask(zones.length ? t.addressNumber : t.number, "1")).toLowerCase();
    if (answer === "1") break;
    const host = own[Number(answer) - 2] ?? answer;
    if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,}$/.test(host) || !zoneOf(zones, host)) {
      terminal.say("  " + t.badAddress);
      continue;
    }
    const [used] = await api<{ service: string }[]>("GET", `/accounts/${account}/workers/domains?hostname=${host}`);
    if (!used || used.service === name) return host;
    terminal.say("  " + t.addressUsed(host, used.service));
  }
  while (!free) {
    const wanted = (await terminal.ask(t.subdomain)).toLowerCase();
    free = await api<{ subdomain: string }>("PUT", path, { subdomain: wanted }).then((made) => made.subdomain, (error) => {
      if (!(error instanceof CloudflareError) || error.status === 401 || error.status === 403) throw error;
      terminal.say("  " + error.message);
      return undefined;
    });
  }
  return `${name}.${free}.workers.dev`;
}

const zoneOf = (zones: Named[], host: string) => zones.find((zone) => host === zone.name || host.endsWith("." + zone.name));

async function chooseIdentity(terminal: Terminal): Promise<Identity> {
  const known = (key: string) => {
    try {
      return gitText("config", "--global", key);
    } catch {
      return ""; // Git is not needed for the setup itself.
    }
  };
  const t = text.setup;
  terminal.say(`\n${t.author}`);
  for (;;) {
    const name = await terminal.ask(t.name, known("user.name"));
    const email = await terminal.ask(t.email, known("user.email"));
    if (validIdentity({ name, email })) return { name, email };
    terminal.say("  " + t.badIdentity);
  }
}

/** Brings the tables up to date. Refuses a database that a newer release has already changed. */
async function migrate(target: Target, id: string, migrations: Release["migrations"], check?: (applied: number) => Promise<void>): Promise<void> {
  await query(target, id, "CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY) STRICT");
  const [done] = await query<{ name: string }>(target, id, "SELECT name FROM migrations");
  const applied = new Set(done!.results.map((row) => row.name));
  await check?.(applied.size);
  const known = new Set(migrations.map((one) => one.name));
  if ([...applied].some((one) => !known.has(one))) throw new Problem(text.setup.newer);
  // Each file and its entry in the list take effect together.
  for (const migration of migrations.filter((one) => !applied.has(one.name)))
    await query(target, id, `${migration.sql}\nINSERT INTO migrations (name) VALUES ('${migration.name}');`);
}

/** Finds or creates the database for a new service. */
async function prepareDatabase(target: Target, migrations: Release["migrations"]): Promise<string> {
  const { api, account, name } = target;
  const path = `/accounts/${account}/d1/database`;
  const found = (await api<{ uuid: string; name: string }[]>("GET", `${path}?name=${name}`)).find((one) => one.name === name);
  const id = (found ?? (await api<{ uuid: string }>("POST", path, { name }))).uuid;
  await migrate(target, id, migrations, async (applied) => {
    if (applied && (await count(target, id, "records"))) throw new Problem(text.setup.leftover(name));
  });
  return id;
}

function newSetupCode() {
  const code = base64url(randomBytes(32));
  return { code, digest: createHash("sha256").update(code).digest("base64url"), expires: String(Math.floor(Date.now() / 1000) + SETUP_LIFETIME) };
}

async function upload({ api, script }: Target, release: Release, bindings: object[], options = ""): Promise<void> {
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify({ main_module: "worker.js", compatibility_date: COMPATIBILITY_DATE, bindings })], { type: "application/json" }));
  form.append("worker.js", new Blob([release.worker], { type: "application/javascript+module" }), "worker.js");
  await api("PUT", script + options, form);
}

/** Puts the code of this release in place. Every key and setting stays, unless there is a new one in `more`. */
export async function renew(target: Target, { database, bindings, version: current }: Service, terminal: Terminal, release: Release, more: ({ name: string } & Record<string, unknown>)[] = []): Promise<void> {
  const added = [...more, { type: "plain_text", name: "VERSION", text: release.version }];
  if (current.localeCompare(release.version, "en", { numeric: true }) > 0) throw new Problem(text.setup.newer);
  // The tables come first: the old code works with the new ones, but not the other way round.
  await migrate(target, database, release.migrations);
  terminal.say("  " + text.setup.databaseReady);
  // Nobody has a copy of the keys. Cloudflare carries everything over, or refuses the whole upload.
  const kept = bindings.filter((name) => !added.some((one) => one.name === name));
  await upload(target, release, [...kept.map((name) => ({ type: "inherit", name, version_id: "latest" })), ...added], "?bindings_inherit=strict");
}

/** Makes all keys in memory and hands them over together with the code. Only Cloudflare has them afterwards. */
async function deploy(target: Target, release: Release, database: string, origin: string, { name, email }: Identity) {
  const { subtle } = webcrypto;
  const [signing, push] = await Promise.all([
    subtle.generateKey("Ed25519", true, ["sign", "verify"]) as Promise<webcrypto.CryptoKeyPair>,
    subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]),
  ]);
  const publicKey = base64url(new Uint8Array(await subtle.exportKey("raw", signing.publicKey)));
  const setup = newSetupCode();
  const plain = { ORIGIN: origin, SIGNER_NAME: name, SIGNER_EMAIL: email, SIGNING_PUBLIC_KEY: publicKey, SIGNING: "on", VERSION: release.version };
  const secret = {
    RECORD_KEY: base64url(randomBytes(32)),
    VAULT_KEY: base64url(randomBytes(32)),
    PUSH_KEY: JSON.stringify(await subtle.exportKey("jwk", push.privateKey)),
    SETUP_DIGEST: setup.digest,
    SETUP_EXPIRES: setup.expires,
  };
  await upload(target, release, [
    { type: "d1", name: "DB", id: database },
    ...Object.entries(plain).map(([key, text]) => ({ type: "plain_text", name: key, text })),
    ...Object.entries(secret).map(([key, text]) => ({ type: "secret_text", name: key, text })),
    {
      type: "secret_key", name: "SIGNING_KEY", format: "pkcs8", algorithm: { name: "Ed25519" }, usages: ["sign"],
      key_base64: Buffer.from(await subtle.exportKey("pkcs8", signing.privateKey)).toString("base64"),
    },
  ]);
  return setup.code;
}

async function startCleanup({ api, script }: Target, terminal: Terminal): Promise<void> {
  await api("PUT", script + "/schedules", [{ cron: "17 3 * * *" }]).catch((error) => {
    if (!(error instanceof CloudflareError)) throw error;
    terminal.say(`  ${text.setup.noCleanup} ${error.message}`);
  });
}

/** Makes the service reachable at its one address. */
async function publish({ api, account, name, script, zones }: Target, origin: string): Promise<void> {
  const { hostname } = new URL(origin);
  const free = hostname.endsWith(".workers.dev");
  await api("POST", script + "/subdomain", { enabled: free, previews_enabled: false });
  if (!free)
    await api("PUT", `/accounts/${account}/workers/domains`, { hostname, service: name, zone_id: zoneOf(zones, hostname)?.id }).catch((error) => {
      if (!(error instanceof CloudflareError)) throw error;
      throw new Problem(`${error.message}\n${text.setup.notConnected(hostname)}`);
    });
}

/** A new code for a service that has none in use. The digest comes first: an old code must not get more time. */
async function renewSetup({ api, script }: Target): Promise<string> {
  const setup = newSetupCode();
  for (const [name, text] of [["SETUP_DIGEST", setup.digest], ["SETUP_EXPIRES", setup.expires]])
    await api("PUT", script + "/secrets", { type: "secret_text", name, text });
  return setup.code;
}

export async function answers(origin: string, terminal: Terminal): Promise<boolean> {
  // A name that is looked up too early can stay unknown to this computer for a while.
  await terminal.pause(5000);
  for (let tries = 40; tries; tries--) {
    try {
      const response = await fetch(origin + "/setup", { redirect: "error", signal: AbortSignal.timeout(10_000) });
      if (response.ok && (await response.text()).includes("AgentKeyStay")) return true;
    } catch {
      // Not there yet.
    }
    await terminal.pause(3000);
  }
  return false;
}

/** Has the owner create a token, changes one service with it, and waits until the token is deleted again. */
export async function withToken(name = "agentkeystay", terminal: Terminal, change: (target: Target, account: string) => Promise<string>): Promise<void> {
  const t = text.setup;
  if (!/^[a-z0-9]([a-z0-9-]{0,50}[a-z0-9])?$/.test(name)) throw new Problem(t.badName);

  terminal.say(t.step(1, t.tokenTitle) + "\n" + t.tokenHow(NEW_TOKEN_PAGE));
  terminal.browse(NEW_TOKEN_PAGE);
  const token = await terminal.askHidden(t.token);
  if (!/^[\w-]{20,}$/.test(token)) throw new Problem(t.notToken);
  const api = cloudflare(token);
  const accounts = await api<Named[]>("GET", "/accounts?per_page=50");
  let last: string;
  try {
    if (!accounts.length) throw new Problem(t.noAccount);
    const account = await choose(terminal, t.account, accounts);
    const zones = await api<Named[]>("GET", `/zones?account.id=${account.id}&status=active&per_page=50`);
    last = await change({ api, account: account.id, name, script: `/accounts/${account.id}/workers/scripts/${name}`, zones }, account.name);
  } catch (error) {
    terminal.say(`\n${t.leftToken}\n  ${TOKENS_PAGE}\n`);
    throw error;
  }

  // The token could replace the whole service, so it should not outlive the change.
  terminal.say(t.step(3, t.deleteTitle) + "\n" + t.deleteHow(TOKENS_PAGE));
  terminal.browse(TOKENS_PAGE);
  const refused = () => api("GET", "/accounts?per_page=5").then(() => false, (error) => error instanceof CloudflareError);
  // The change is made, so its result has to appear even after Ctrl+C.
  const gone = await terminal.waitFor(t.deleteWait, refused).catch(() => false);
  terminal.say("  " + (gone ? t.deleted : t.kept));

  // Last, so that it is the only thing left to do.
  terminal.say(last);
}

export const setup = (options: { name?: string; recover?: boolean }, terminal: Terminal, release: Release): Promise<void> =>
  withToken(options.name, terminal, async (target, account) => {
    const t = text.setup;
    const { name } = target;
    const service = await findService(target);
    let origin: string;
    let code: string;
    if (service) {
      ({ origin } = service);
      const passkeys = await count(target, service.database, "records WHERE kind = 'passkey'");
      if (passkeys && !options.recover) throw new Problem(t.exists(origin));
      terminal.say(t.step(2, passkeys ? t.recoverTitle(origin) : t.continueTitle(origin)));
      if (passkeys) {
        if (!(await agreed(terminal, t.remove(passkeys)))) throw new Problem(t.unchanged);
        await query(target, service.database, "DELETE FROM records WHERE kind IN ('passkey', 'session', 'intent', 'invite')");
      }
      await publish(target, origin);
      await startCleanup(target, terminal);
      code = await renewSetup(target);
    } else {
      if (options.recover) throw new Problem(t.noService(name));
      terminal.say(t.step(2, t.createTitle));
      origin = "https://" + (await chooseAddress(target, terminal));
      const author = await chooseIdentity(terminal);
      terminal.say(t.summary(account, name, origin, author));
      if (!(await agreed(terminal, t.create))) throw new Problem(t.notCreated);
      const database = await prepareDatabase(target, release.migrations);
      terminal.say("  " + t.databaseReady);
      code = await deploy(target, release, database, origin, author);
      terminal.say("  " + t.workerReady);
      await publish(target, origin);
      await startCleanup(target, terminal);
    }
    terminal.say("  " + ((await answers(origin, terminal)) ? t.addressReady : t.addressLate));
    return t.done(`${origin}/setup#${code}`);
  });

export const upgrade = (options: { name?: string }, terminal: Terminal, release: Release): Promise<void> =>
  withToken(options.name, terminal, async (target) => {
    const t = text.setup;
    const service = await findService(target);
    if (!service) throw new Problem(t.noService(target.name));
    terminal.say(t.step(2, t.upgradeTitle(service.origin)));
    await renew(target, service, terminal, release);
    terminal.say("  " + t.workerUpgraded);
    await startCleanup(target, terminal);
    terminal.say("  " + ((await answers(service.origin, terminal)) ? t.addressReady : t.addressLate));
    return t.upgraded(service.origin);
  });
