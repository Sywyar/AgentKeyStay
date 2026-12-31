// The owner's private GitHub App: creating it, keeping its key and showing what it can reach.
import { canonical, decode, encode, equal, now, random, utf8 } from "../core/encoding.ts";
import { commit, event, keyed, open, read, Refused, remove, retry, siteOrigin, store } from "../core/index.ts";
import type { Change, Env } from "../core/types.ts";
import { appToken, github, importAppKey, type Reply } from "./github.ts";
import { signer } from "./signer.ts";
import { keyLine } from "./ssh.ts";

type Account = { id: number; login: string };
type Connection = {
  appId: number;
  clientId: string;
  slug: string;
  owner: Account;
  /** The private key of the app, encrypted with VAULT_KEY. */
  iv: string;
  key: string;
  createdAt: number;
};

async function vault(env: Env): Promise<CryptoKey> {
  const raw = decode(env.VAULT_KEY);
  if (raw?.length !== 32) throw new Refused(503, "not_configured");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// Ties the encrypted key to the app it belongs to.
const cipher = (iv: Uint8Array, { appId, clientId, slug, owner }: Omit<Connection, "iv" | "key">) =>
  ({ name: "AES-GCM", iv, additionalData: utf8(canonical(["agentkeystay/github/v1", appId, clientId, slug, owner.id])) });

export const isConnected = async (env: Env): Promise<boolean> => (await read(env, "connection", "main")) !== null;

// Signing the token takes longer than anything else in a request, so it is used again while this instance
// lives. It never leaves the memory, and it belongs to exactly one stored connection.
let recent: { connection: string; token: string; expiresAt: number } | undefined;

/** The app and a token that speaks for it. */
export async function loadApp(env: Env): Promise<{ app: Connection; token: string }> {
  const connection = await read<Connection>(env, "connection", "main");
  if (!connection) throw new Refused(503, "github_not_connected");
  const app = connection.value;
  if (recent?.connection === connection.mac && recent.expiresAt > now() + 60) return { app, token: recent.token };
  const key = await vault(env);
  const pem = await crypto.subtle.decrypt(cipher(decode(app.iv)!, app), key, decode(app.key)!).catch(() => null);
  if (!pem) throw new Refused(503, "github_not_connected"); // VAULT_KEY was replaced.
  recent = { connection: connection.mac, ...(await appToken(app.clientId, new TextDecoder().decode(pem))) };
  return { app, token: recent.token };
}

const STATE_LIFETIME = 3600; // GitHub accepts the code for one hour.
const stateMac = async (env: Env, expires: string) => encode(await keyed(env, "agentkeystay/github-state/v1:" + expires));

/** Only a signed-in owner sees this value, so its return shows that the owner started the connection. */
async function newState(env: Env): Promise<string> {
  const expires = String(now() + STATE_LIFETIME);
  return `${expires}.${await stateMac(env, expires)}`;
}

async function requireState(env: Env, state: string): Promise<void> {
  const [, expires, mac] = /^(\d{10})\.([\w-]{43})$/.exec(state) ?? [];
  if (!expires || !equal(await stateMac(env, expires), mac!)) throw new Refused(403, "invalid_state");
  if (Number(expires) <= now()) throw new Refused(410, "state_expired");
}

const allowed: Record<string, string> = { contents: "write", metadata: "read", workflows: "write" };

/** Trades the one-time code for the app that GitHub just created. Its other secrets are not kept. */
async function fetchApp(code: string): Promise<{ app: Omit<Connection, "iv" | "key">; pem: string }> {
  const { status, data } = await github(null, "POST", `/app-manifests/${code}/conversions`);
  if (status !== 201) throw new Refused(409, "invalid_code");
  const permissions = Object.entries((data?.permissions ?? {}) as Record<string, string>);
  const usable =
    Number.isSafeInteger(data?.id) && data.id > 0 &&
    typeof data.client_id === "string" && /^[\w.-]{1,100}$/.test(data.client_id) &&
    typeof data.slug === "string" && /^[a-z0-9][a-z0-9-]{0,99}$/.test(data.slug) &&
    Number.isSafeInteger(data.owner?.id) && typeof data.owner.login === "string" && /^[\w-]{1,100}$/.test(data.owner.login) &&
    data.permissions?.contents === "write" && permissions.every(([name, level]) => allowed[name] === level) &&
    typeof data.pem === "string";
  if (!usable) throw new Refused(403, "unexpected_app");
  await importAppKey(data.pem);
  const { id: appId, client_id: clientId, slug, owner } = data;
  return { app: { appId, clientId, slug, owner: { id: owner.id, login: owner.login }, createdAt: now() }, pem: data.pem };
}

export const connect: Change = {
  kind: "github.connect",
  fields: ["code", "state"],
  async prepare({ code, state }, env) {
    await requireState(env, state!);
    if (!/^[\w-]{8,200}$/.test(code!)) throw new Refused(400, "invalid_code");
    const found = await open<Connection>(env, "connection", "main");
    if (found && "value" in found) throw new Refused(409, "already_connected");
    const key = await vault(env);
    return {
      content: null,
      async apply() {
        const { app, pem } = await fetchApp(code!);
        const iv = random(12);
        const sealed = new Uint8Array(await crypto.subtle.encrypt(cipher(iv, app), key, utf8(pem)));
        const value: Connection = { ...app, iv: encode(iv), key: encode(sealed) };
        const done = await commit(env, [store(env, "connection", "main", found, value), event(env, "github.connected", { name: app.owner.login })]);
        if (!done) throw new Refused(409, "already_connected");
      },
    };
  },
};

export async function disconnect(env: Env): Promise<void> {
  await retry(async () => {
    const found = await read<Connection>(env, "connection", "main");
    if (!found) return true;
    return (await commit(env, [remove(env, found), event(env, "github.disconnected", { name: found.value.owner.login })])) || null;
  });
}

/** What the connection page shows. Null means that GitHub did not say. */
export type GitHubView = {
  publicKey: string | null;
  signer: { name: string; email: string } | null;
  /** For the form that creates the app: without and with access to workflow files. */
  create: { state: string; manifests: [plain: string, workflows: string] } | null;
  app: {
    slug: string;
    owner: string;
    state: "ready" | "deleted" | "unknown";
    /** `all`: every repository of the account, also later ones. */
    repositories: { count: number; names: string[]; all: boolean } | null;
    workflows: boolean | null;
    /** What the account uses the public key for. GitHub's form offers "Authentication Key" first, which does not verify commits. */
    key: "signing" | "login" | "missing" | null;
  } | null;
};

function manifest(env: Env, name: string, workflows: boolean): string {
  const origin = siteOrigin(env);
  return JSON.stringify({
    name,
    url: origin,
    description: "Lets AgentKeyStay read the repositories you choose and issue push tokens.",
    public: false,
    // GitHub wants an address here even though no events are sent.
    hook_attributes: { url: origin + "/github", active: false },
    request_oauth_on_install: false,
    default_permissions: { contents: "write", ...(workflows && { workflows: "write" }) },
    default_events: [],
    redirect_url: origin + "/github/callback",
    setup_url: origin + "/github",
    setup_on_update: true,
  });
}

const INSTALLATIONS = "/app/installations?per_page=100";
/** The owner's own installation in the answer to `INSTALLATIONS`. */
const ownInstallation = ({ data }: Reply, owner: Account) => (data as any[]).find((one) => one.account?.id === owner.id && !one.suspended_at);

/** A token that can list repositories and nothing else. Null when GitHub refuses. */
async function listingToken(app: string, installation: { id: number }): Promise<string | null> {
  const { status, data } = await github(app, "POST", `/app/installations/${Number(installation.id)}/access_tokens`, { permissions: { metadata: "read" } });
  return status === 201 ? String(data.token) : null;
}

const PAGE = 100;
const MAX_PAGES = 10;

/** Every repository that the app can use. Null when GitHub did not say. */
export async function listRepositories(env: Env): Promise<{ id: string; name: string }[] | null> {
  try {
    const { app: record, token: app } = await loadApp(env);
    const found = await github(app, "GET", INSTALLATIONS);
    if (found.status !== 200) return null;
    const installation = ownInstallation(found, record.owner);
    if (!installation) return [];
    const token = await listingToken(app, installation);
    if (!token) return null;
    const load = (page: number) => github(token, "GET", `/installation/repositories?per_page=${PAGE}&page=${page}`);
    const first = await load(1);
    const pages = first.status === 200 ? Math.min(Math.ceil(first.data.total_count / PAGE), MAX_PAGES) : 0;
    const replies = [first, ...(await Promise.all(Array.from({ length: Math.max(pages - 1, 0) }, (_, i) => load(i + 2))))];
    await github(token, "DELETE", "/installation/token");
    if (replies.some(({ status }) => status !== 200)) return null;
    return replies.flatMap(({ data }) => data.repositories as any[]).filter((one) => !one.archived).map((one) => ({ id: String(one.id), name: String(one.full_name) }));
  } catch {
    return null;
  }
}

async function inspect(env: Env, publicKey: string | null): Promise<GitHubView["app"]> {
  const record = await read<Connection>(env, "connection", "main");
  if (!record) return null;
  const { slug, owner } = record.value;
  const view: NonNullable<GitHubView["app"]> = { slug, owner: owner.login, state: "unknown", repositories: null, workflows: null, key: null };
  try {
    const { token: app } = await loadApp(env);
    const found = await github(app, "GET", INSTALLATIONS);
    if (found.status === 401 || found.status === 404) return { ...view, state: "deleted" };
    if (found.status !== 200) return view;
    view.state = "ready";
    const installation = ownInstallation(found, owner);
    if (!installation) return { ...view, repositories: { count: 0, names: [], all: false } };
    view.workflows = installation.permissions?.workflows === "write";
    const token = await listingToken(app, installation);
    if (!token) return view;
    const account = `/users/${encodeURIComponent(installation.account.login)}`;
    const [repositories, keys] = await Promise.all([
      github(token, "GET", "/installation/repositories?per_page=30"),
      github(token, "GET", `${account}/ssh_signing_keys?per_page=100`),
    ]);
    if (repositories.status === 200)
      view.repositories = { count: repositories.data.total_count, names: repositories.data.repositories.map((one: { name: string }) => one.name), all: installation.repository_selection === "all" };
    const listed = (reply: Reply) => reply.status === 200 && (reply.data as { key: string }[]).some(({ key }) => key.split(" ").slice(0, 2).join(" ") === publicKey);
    if (keys.status === 200 && publicKey)
      view.key = listed(keys) ? "signing" : listed(await github(token, "GET", `${account}/keys?per_page=100`)) ? "login" : "missing";
    await github(token, "DELETE", "/installation/token");
  } catch {
    // The page still helps without these details.
  }
  return view;
}

export async function loadGitHub(env: Env): Promise<GitHubView> {
  const own = signer(env);
  const publicKey = own && keyLine(own.publicKey);
  const app = await inspect(env, publicKey);
  const name = "AgentKeyStay-" + Array.from(random(6), (byte) => "abcdefghjkmnpqrstuvwxyz23456789"[byte % 31]).join("");
  return {
    publicKey,
    signer: own && own.identity,
    app,
    create: app ? null : { state: await newState(env), manifests: [manifest(env, name, false), manifest(env, name, true)] },
  };
}
