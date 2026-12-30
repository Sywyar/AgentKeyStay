// Creates the service in the owner's Cloudflare account. Every step can be repeated after an interruption.
import { createHash, randomBytes, webcrypto } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validIdentity, type Identity } from "../src/git/object.ts";
import { keyLine } from "../src/git/ssh.ts";
import { cloudflare, CloudflareError, NEW_TOKEN_PAGE, TOKENS_PAGE, type Cloudflare } from "./cloudflare.ts";
import { gitText } from "./git.ts";
import { Problem } from "./service.ts";
import type { Terminal } from "./terminal.ts";

export type Release = { worker: string; migrations: { name: string; sql: string }[] };
type Named = { id: string; name: string };
type Binding = { type: string; name: string; text?: string; id?: string; database_id?: string };
/** What is needed to work on one service. */
type Target = { api: Cloudflare; account: string; name: string; script: string; zones: Named[] };
type Service = { origin: string; publicKey: string; database: string };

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
      worker: readFileSync(join(here, "worker.js"), "utf8"),
      migrations: names.map((name) => ({ name, sql: readFileSync(join(folder, name), "utf8") })),
    };
  } catch {
    throw new Problem("Parts of the program are missing. Start it with: npx agentkeystay setup");
  }
}

async function choose<T extends Named>(terminal: Terminal, title: string, options: T[]): Promise<T> {
  if (options.length === 1) return options[0]!;
  terminal.say(`\n${title}\n${options.map(({ name }, index) => `  ${index + 1}  ${name}`).join("\n")}`);
  for (;;) {
    const chosen = options[Number(await terminal.ask("Number", "1")) - 1];
    if (chosen) return chosen;
  }
}

const agreed = async (terminal: Terminal, question: string) => /^y(es)?$/i.test(await terminal.ask(`${question} (y/n)`));

const unlessMissing = (error: unknown): null => {
  if (error instanceof CloudflareError && error.status === 404) return null;
  throw error;
};

/** The service with this name. Null when nothing has that name yet. */
async function findService({ api, script, name }: Target): Promise<Service | null> {
  const settings = await api<{ bindings: Binding[] }>("GET", script + "/settings").catch(unlessMissing);
  if (!settings) return null;
  const binding = (type: string, wanted: string) => settings.bindings.find((one) => one.type === type && one.name === wanted);
  const database = binding("d1", "DB");
  const [origin, publicKey, id] = [binding("plain_text", "ORIGIN")?.text, binding("plain_text", "SIGNING_PUBLIC_KEY")?.text, database?.id ?? database?.database_id];
  if (!origin || !publicKey || !id || !binding("secret_key", "SIGNING_KEY"))
    throw new Problem(`Your account already has another Worker named ${name}. Choose a different name with --name.`);
  return { origin, publicKey, database: id };
}

const query = <T>({ api, account }: Target, database: string, sql: string) =>
  api<{ results: T[] }[]>("POST", `/accounts/${account}/d1/database/${database}/query`, { sql });

async function count(target: Target, database: string, what: string): Promise<number> {
  const [answer] = await query<{ n: number }>(target, database, `SELECT count(*) AS n FROM ${what}`);
  return answer!.results[0]!.n;
}

/** Host names are bound to passkeys, so the choice is made once. */
async function chooseAddress({ api, account, name, zones }: Target, terminal: Terminal): Promise<string> {
  const path = `/accounts/${account}/workers/subdomain`;
  let free = (await api<{ subdomain: string } | null>("GET", path).catch(unlessMissing))?.subdomain;
  const own = zones.slice(0, 5).map((zone) => `keys.${zone.name}`);
  const options = [`${name}.${free ?? "<a name you choose>"}.workers.dev`, ...own];
  terminal.say(`\nAddress of the service. Passkeys only work there, so it cannot change later.\n${options.map((host, index) => `  ${index + 1}  ${host}`).join("\n")}`);
  for (;;) {
    const answer = (await terminal.ask(zones.length ? "Number, or any other name on your domains" : "Number", "1")).toLowerCase();
    if (answer === "1") break;
    const host = own[Number(answer) - 2] ?? answer;
    if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,}$/.test(host) || !zoneOf(zones, host)) {
      terminal.say("  This is not a number from the list or a name on one of your domains in Cloudflare.");
      continue;
    }
    const [used] = await api<{ service: string }[]>("GET", `/accounts/${account}/workers/domains?hostname=${host}`);
    if (!used || used.service === name) return host;
    terminal.say(`  ${host} already belongs to the Worker ${used.service}.`);
  }
  while (!free) {
    const wanted = (await terminal.ask("Name for all your workers.dev addresses")).toLowerCase();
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
  terminal.say("\nAuthor of every signed commit");
  for (;;) {
    const name = await terminal.ask("Name", known("user.name"));
    const email = await terminal.ask("Email that is verified on GitHub", known("user.email"));
    if (validIdentity({ name, email })) return { name, email };
    terminal.say("  Enter a name and an email address.");
  }
}

/** Finds or creates the database and brings its tables up to date. */
async function prepareDatabase(target: Target, migrations: Release["migrations"]): Promise<string> {
  const { api, account, name } = target;
  const path = `/accounts/${account}/d1/database`;
  const found = (await api<{ uuid: string; name: string }[]>("GET", `${path}?name=${name}`)).find((one) => one.name === name);
  const id = (found ?? (await api<{ uuid: string }>("POST", path, { name }))).uuid;
  await query(target, id, "CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY) STRICT");
  const [done] = await query<{ name: string }>(target, id, "SELECT name FROM migrations");
  const applied = new Set(done!.results.map((row) => row.name));
  if (applied.size && (await count(target, id, "records")))
    throw new Problem(`The database ${name} holds the records of a service that was deleted. They are of no use without its Worker. Delete the database in Cloudflare, or choose a different name with --name.`);
  // Each file and its entry in the list take effect together.
  for (const migration of migrations.filter((one) => !applied.has(one.name)))
    await query(target, id, `${migration.sql}\nINSERT INTO migrations (name) VALUES ('${migration.name}');`);
  return id;
}

function newSetupCode() {
  const code = base64url(randomBytes(32));
  return { code, digest: createHash("sha256").update(code).digest("base64url"), expires: String(Math.floor(Date.now() / 1000) + SETUP_LIFETIME) };
}

/** Makes all keys in memory and hands them over together with the code. Only Cloudflare has them afterwards. */
async function deploy({ api, script }: Target, release: Release, database: string, origin: string, { name, email }: Identity) {
  const { subtle } = webcrypto;
  const [signing, push] = await Promise.all([
    subtle.generateKey("Ed25519", true, ["sign", "verify"]) as Promise<webcrypto.CryptoKeyPair>,
    subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]),
  ]);
  const publicKey = base64url(new Uint8Array(await subtle.exportKey("raw", signing.publicKey)));
  const setup = newSetupCode();
  const plain = { ORIGIN: origin, SIGNER_NAME: name, SIGNER_EMAIL: email, SIGNING_PUBLIC_KEY: publicKey, SIGNING: "on" };
  const secret = {
    RECORD_KEY: base64url(randomBytes(32)),
    VAULT_KEY: base64url(randomBytes(32)),
    PUSH_KEY: JSON.stringify(await subtle.exportKey("jwk", push.privateKey)),
    SETUP_DIGEST: setup.digest,
    SETUP_EXPIRES: setup.expires,
  };
  const metadata = {
    main_module: "worker.js",
    compatibility_date: COMPATIBILITY_DATE,
    bindings: [
      { type: "d1", name: "DB", id: database },
      ...Object.entries(plain).map(([key, text]) => ({ type: "plain_text", name: key, text })),
      ...Object.entries(secret).map(([key, text]) => ({ type: "secret_text", name: key, text })),
      {
        type: "secret_key", name: "SIGNING_KEY", format: "pkcs8", algorithm: { name: "Ed25519" }, usages: ["sign"],
        key_base64: Buffer.from(await subtle.exportKey("pkcs8", signing.privateKey)).toString("base64"),
      },
    ],
  };
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  form.append("worker.js", new Blob([release.worker], { type: "application/javascript+module" }), "worker.js");
  await api("PUT", script, form);
  return { code: setup.code, publicKey };
}

/** Makes the service reachable at its one address and starts the daily cleanup. */
async function publish({ api, account, name, script, zones }: Target, origin: string, terminal: Terminal): Promise<void> {
  const { hostname } = new URL(origin);
  const free = hostname.endsWith(".workers.dev");
  await api("POST", script + "/subdomain", { enabled: free, previews_enabled: false });
  if (!free)
    await api("PUT", `/accounts/${account}/workers/domains`, { hostname, service: name, zone_id: zoneOf(zones, hostname)?.id }).catch((error) => {
      if (!(error instanceof CloudflareError)) throw error;
      throw new Problem(`${error.message}\n${hostname} could not be connected. If it has a DNS record, remove that in Cloudflare and run the command again.`);
    });
  await api("PUT", script + "/schedules", [{ cron: "17 3 * * *" }]).catch((error) => {
    if (!(error instanceof CloudflareError)) throw error;
    terminal.say(`  The daily cleanup is off. ${error.message}`);
  });
}

/** A new code for a service that has none in use. The digest comes first: an old code must not get more time. */
async function renewSetup({ api, script }: Target): Promise<string> {
  const setup = newSetupCode();
  for (const [name, text] of [["SETUP_DIGEST", setup.digest], ["SETUP_EXPIRES", setup.expires]])
    await api("PUT", script + "/secrets", { type: "secret_text", name, text });
  return setup.code;
}

async function answers(origin: string, terminal: Terminal): Promise<boolean> {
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

/** The token could replace the whole service, so it should not outlive the setup. */
async function untilDeleted(api: Cloudflare, terminal: Terminal): Promise<void> {
  terminal.say(`\nDelete the token "AgentKeyStay setup" now. It could replace the service.\n  ${TOKENS_PAGE}\nWaiting until it is gone. Press Ctrl+C to skip this check.`);
  for (let tries = 300; tries; tries--) {
    await terminal.pause(3000);
    try {
      await api("GET", "/accounts?per_page=5");
    } catch (error) {
      if (error instanceof CloudflareError) return terminal.say("The token is gone.");
    }
  }
}

export async function setup(options: { name?: string; recover?: boolean }, terminal: Terminal, release: Release): Promise<void> {
  const name = options.name ?? "agentkeystay";
  if (!/^[a-z0-9]([a-z0-9-]{0,50}[a-z0-9])?$/.test(name)) throw new Problem("The name can only have lowercase letters, digits and hyphens.");

  terminal.say(`Create a token in Cloudflare. The form is filled in: choose "Continue to summary", then "Create Token".\n  ${NEW_TOKEN_PAGE}`);
  terminal.browse(NEW_TOKEN_PAGE);
  const token = await terminal.askHidden("Paste the token, it stays hidden");
  if (!/^[\w-]{20,}$/.test(token)) throw new Problem("This is not a Cloudflare token.");
  const api = cloudflare(token);
  const accounts = await api<Named[]>("GET", "/accounts?per_page=50");
  if (!accounts.length) throw new Problem("The token has no access to an account.");
  const account = await choose(terminal, "Account", accounts);
  const zones = await api<Named[]>("GET", `/zones?account.id=${account.id}&status=active&per_page=50`);
  const target: Target = { api, account: account.id, name, script: `/accounts/${account.id}/workers/scripts/${name}`, zones };

  let service = await findService(target);
  let code: string;
  if (service) {
    const passkeys = await count(target, service.database, "records WHERE kind = 'passkey'");
    if (passkeys && !options.recover)
      throw new Problem(`The service is already set up: ${service.origin}\nIf you lost every passkey, add --recover.`);
    if (passkeys) {
      if (!(await agreed(terminal, `\nRemove ${passkeys === 1 ? "the passkey" : `all ${passkeys} passkeys`} of ${service.origin}?`))) throw new Problem("Nothing was changed.");
      await query(target, service.database, "DELETE FROM records WHERE kind IN ('passkey', 'session', 'intent')");
    } else terminal.say(`\nContinuing the setup of ${service.origin}`);
    await publish(target, service.origin, terminal);
    code = await renewSetup(target);
  } else {
    if (options.recover) throw new Problem(`Your account has no service named ${name}.`);
    const host = await chooseAddress(target, terminal);
    const identity = await chooseIdentity(terminal);
    const origin = "https://" + host;
    terminal.say(`\n  Account   ${account.name}\n  Worker    ${name}\n  Database  ${name}\n  Address   ${origin}\n  Commits   ${identity.name} <${identity.email}>`);
    if (!(await agreed(terminal, "Create this service?"))) throw new Problem("Nothing was created.");
    const database = await prepareDatabase(target, release.migrations);
    const made = await deploy(target, release, database, origin, identity);
    service = { origin, database, publicKey: made.publicKey };
    code = made.code;
    await publish(target, origin, terminal);
  }

  terminal.say("\nWaiting for the address to work...");
  const ready = await answers(service.origin, terminal);
  terminal.say(`${ready ? "Ready." : "It does not answer yet. A new address can take a few minutes."} Open this link within an hour and register your passkey:\n\n  ${service.origin}/setup#${code}\n
Public key for GitHub, also on the management page:\n  ${keyLine(Buffer.from(service.publicKey, "base64url"))} AgentKeyStay`);
  await untilDeleted(api, terminal);
}
