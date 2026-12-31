// Encryption for what only the Worker may read. VAULT_KEY is not in the database.
import { canonical, decode, encode, random, utf8, type Bytes } from "./encoding.ts";
import { Refused } from "./errors.ts";
import type { Env } from "./types.ts";

export type Locked = { iv: string; body: string };

export async function vaultKey(env: Env): Promise<CryptoKey> {
  const raw = decode(env.VAULT_KEY);
  if (raw?.length !== 32) throw new Refused(503, "not_configured");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

const cipher = (iv: Bytes, about: unknown[]) => ({ name: "AES-GCM", iv, additionalData: utf8(canonical(about)) });

/** Encrypts `text`. It can only be opened together with the same facts `about` it. */
export async function lock(env: Env, about: unknown[], text: string): Promise<Locked> {
  const iv = random(12);
  const body = await crypto.subtle.encrypt(cipher(iv, about), await vaultKey(env), utf8(text));
  return { iv: encode(iv), body: encode(new Uint8Array(body)) };
}

/** Null when anything was changed, or VAULT_KEY was replaced. */
export async function unlock(env: Env, about: unknown[], { iv, body }: Locked): Promise<string | null> {
  const [key, start, content] = [await vaultKey(env), decode(iv), decode(body)];
  const opened = start && content && (await crypto.subtle.decrypt(cipher(start, about), key, content).catch(() => null));
  return opened && new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(opened);
}
