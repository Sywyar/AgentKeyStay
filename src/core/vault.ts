// Encryption for what only the Worker may read. VAULT_KEY is not in the database.
import { canonical, decode, encode, random, utf8, type Bytes } from "./encoding.ts";
import { Refused } from "./errors.ts";
import type { Env } from "./types.ts";

export type Locked = { iv: string; body: string };

export async function vaultKey(env: Env): Promise<CryptoKey> {
  const raw = decode(env.VAULT_KEY);
  if (raw?.length !== 32) throw new Refused(503, "not_configured");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt", "unwrapKey"]);
}

const cipher = (iv: Bytes, about: unknown[]) => ({ name: "AES-GCM", iv, additionalData: utf8(canonical(about)) });

/** Encrypts a text or a key. It can only be opened together with the same facts `about` it. */
export async function lock(env: Env, about: unknown[], content: string | Bytes): Promise<Locked> {
  const iv = random(12);
  const body = await crypto.subtle.encrypt(cipher(iv, about), await vaultKey(env), typeof content === "string" ? utf8(content) : content);
  return { iv: encode(iv), body: encode(new Uint8Array(body)) };
}

/** Null when anything was changed, or VAULT_KEY was replaced. */
export async function unlock(env: Env, about: unknown[], { iv, body }: Locked): Promise<string | null> {
  const [key, start, content] = [await vaultKey(env), decode(iv), decode(body)];
  const opened = start && content && (await crypto.subtle.decrypt(cipher(start, about), key, content).catch(() => null));
  return opened && new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(opened);
}

/** Opens a private key in PKCS #8, ready to sign. The runtime decrypts it itself, so the program never holds the key in a readable form. Null as above. */
export async function unlockKey(env: Env, about: unknown[], { iv, body }: Locked, algorithm: SubtleCryptoImportKeyAlgorithm): Promise<CryptoKey | null> {
  const [key, start, content] = [await vaultKey(env), decode(iv), decode(body)];
  return start && content && crypto.subtle.unwrapKey("pkcs8", content, key, cipher(start, about), algorithm, false, ["sign"]).catch(() => null);
}
