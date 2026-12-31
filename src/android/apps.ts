// The Android apps that this service has keys for. Each key is encrypted in the database, and every change needs a passkey.
import { decode, equal, now, sha256, type Bytes } from "../core/encoding.ts";
import { commit, event, list, lock, open, read, Refused, remove, store, unlockKey, type Locked } from "../core/index.ts";
import type { Change, Env } from "../core/types.ts";
import { certificateModulus, keyModulus } from "./der.ts";

export type App = {
  id: string;
  repository: string;
  /** Null for a key in the variables of the Worker, which only have the name. */
  repositoryId: number | null;
  certificate: Bytes;
  /** The key, ready to sign. Nobody can export this object. */
  key(): Promise<CryptoKey>;
};

/** `iv` and `key` are the private key, encrypted with VAULT_KEY. */
type StoredApp = { repository: string; repositoryId: number; certificate: string; iv: string; key: string; createdAt: number };

// Ties the encrypted key to its app and certificate.
const about = (id: string, certificate: string) => ["agentkeystay/android/v1", id, certificate];

const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" };

// Opened keys by the MAC of their record, to be used again while this instance lives. Every request still reads the
// records, so a key that was replaced or removed is never found here, and the next request forgets it.
const opened = new Map<string, CryptoKey>();

/** Up to 0.1.2, the terminal put the key of one app into the variables of the Worker. Only the terminal can remove it. */
export function oldApp({ ANDROID_APP: id, ANDROID_REPOSITORY: repository, ANDROID_CERTIFICATE, ANDROID_SIGNING_KEY: key }: Env): App | null {
  const certificate = decode(ANDROID_CERTIFICATE);
  return id && repository && certificate?.length && key ? { id, repository, repositoryId: null, certificate, key: async () => key } : null;
}

/** Every app that this service signs for, by name. A key that was added on the management page replaces the old one. */
export async function loadApps(env: Env): Promise<App[]> {
  const records = await list<StoredApp>(env, "app");
  for (const mac of opened.keys()) if (!records.some((record) => record.mac === mac)) opened.delete(mac);
  const apps: App[] = records.map(({ id, mac, value }) => ({
    id, repository: value.repository, repositoryId: value.repositoryId, certificate: decode(value.certificate)!,
    async key() {
      const key = opened.get(mac) ?? (await unlockKey(env, about(id, value.certificate), { iv: value.iv, body: value.key }, algorithm));
      if (!key) throw new Refused(503, "android_not_configured"); // VAULT_KEY was replaced.
      opened.set(mac, key);
      return key;
    },
  }));
  const old = oldApp(env);
  if (old && !apps.some(({ id }) => id === old.id)) apps.push(old);
  return apps.sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** A repository keeps its number when it is renamed. */
export const isFrom = (app: App, { repository, repositoryId }: { repository: string; repositoryId: number }): boolean =>
  app.repositoryId === null ? app.repository.toLowerCase() === repository.toLowerCase() : app.repositoryId === repositoryId;

/** The fingerprint of a certificate, written as keytool and the Play Console do. */
export const fingerprint = async (certificate: Bytes) =>
  Array.from(await sha256(certificate), (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(":");

const isAppId = (value: unknown): value is string => typeof value === "string" && value.length <= 200 && /^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/.test(value);

/**
 * Encrypts a key before the owner confirms it, because what waits for a passkey is stored in the meantime.
 * Without that confirmation, the result is of no use to anyone.
 */
export async function sealKey(env: Env, { app, certificate, key }: Record<string, unknown>): Promise<Locked> {
  const [x509, pkcs8] = [decode(certificate), decode(key)];
  if (!isAppId(app) || !x509 || !pkcs8) throw new Refused(400, "invalid_input");
  try {
    await crypto.subtle.importKey("pkcs8", pkcs8, algorithm, false, ["sign"]);
    const own = keyModulus(pkcs8);
    if (own.length < 256 || !equal(certificateModulus(x509), own)) throw new Error("Unusable");
  } catch {
    throw new Refused(400, "invalid_key");
  }
  return lock(env, about(app, certificate as string), pkcs8);
}

function readRepository({ repository, repositoryId }: Record<string, string>): Pick<StoredApp, "repository" | "repositoryId"> {
  if (!/^[A-Za-z0-9-]{1,39}\/[\w.-]{1,100}$/.test(repository!) || !/^[1-9]\d{0,15}$/.test(repositoryId!)) throw new Refused(400, "invalid_input");
  return { repository: repository!, repositoryId: Number(repositoryId) };
}

/** Applies a change if the record is still the one that the owner has seen. */
async function save(env: Env, changes: Parameters<typeof commit>[1]): Promise<void> {
  if (!(await commit(env, changes))) throw new Refused(409, "conflict");
}

const missing = () => new Refused(404, "not_found");

const withKey = (kind: "android.add" | "android.replace"): Change => ({
  kind,
  fields: ["app", "repository", "repositoryId", "certificate", "iv", "key"],
  maxLength: 12_000,
  async prepare(input, env) {
    const { app, certificate, iv, key } = input as Record<"app" | "certificate" | "iv" | "key", string>;
    const value = { ...readRepository(input), certificate, iv, key };
    // Only `sealKey` can have made it, and only for this app and certificate.
    if (!isAppId(app) || !(await unlockKey(env, about(app, certificate), { iv, body: key }, algorithm))) throw new Refused(400, "invalid_input");
    const found = await open<StoredApp>(env, "app", app);
    const exists = (found && "value" in found) || oldApp(env)?.id === app;
    if (kind === "android.add" && exists) throw new Refused(409, "app_exists");
    if (kind === "android.replace" && !exists) throw missing();
    return {
      content: found?.mac ?? null,
      apply: () => save(env, [
        store(env, "app", app, found, { ...value, createdAt: now() } satisfies StoredApp),
        event(env, kind === "android.add" ? "app.added" : "app.changed", { app, repository: value.repository }),
      ]),
    };
  },
});

const move: Change = {
  kind: "android.move",
  fields: ["app", "repository", "repositoryId"],
  async prepare(input, env) {
    const [found, target] = [await read<StoredApp>(env, "app", input.app!), readRepository(input)];
    if (!found) throw missing();
    return {
      content: found.mac,
      apply: () => save(env, [store(env, "app", found.id, found, { ...found.value, ...target }), event(env, "app.changed", { app: found.id, repository: target.repository })]),
    };
  },
};

const removeApp: Change = {
  kind: "android.remove",
  fields: ["app"],
  async prepare({ app }, env) {
    const found = await read<StoredApp>(env, "app", app!);
    if (!found) throw missing();
    // The service would go back to it.
    if (oldApp(env)?.id === found.id) throw new Refused(409, "old_key_left");
    return { content: found.mac, apply: () => save(env, [remove(env, found), event(env, "app.removed", { app: found.id, repository: found.value.repository })]) };
  },
};

export const appChanges: Change[] = [withKey("android.add"), withKey("android.replace"), move, removeApp];
