// Sender identification for Web Push (RFC 8292).
import { concat, decode, encode, now, utf8 } from "../core/encoding.ts";
import type { Env } from "../core/types.ts";

export type VapidKey = { publicKey: string; privateKey: CryptoKey };

const LIFETIME = 12 * 3600;

let loaded: { secret: string; key: VapidKey | null } | undefined;

/** Null when notifications are off or the key cannot be used. Every management page asks for it, so it is read once. */
export async function loadKey({ PUSH_KEY: secret }: Env): Promise<VapidKey | null> {
  if (!secret) return null;
  if (loaded?.secret !== secret) loaded = { secret, key: await readKey(secret) };
  return loaded.key;
}

async function readKey(secret: string): Promise<VapidKey | null> {
  try {
    const { kty, crv, x, y, d } = JSON.parse(secret) as JsonWebKey;
    const publicX = decode(x);
    const publicY = decode(y);
    if (publicX?.length !== 32 || publicY?.length !== 32 || !d) return null;
    // Only the key material is passed on, so key_ops or ext in the secret cannot cause a refusal.
    const jwk = { kty, crv, x, y, d } as JsonWebKey;
    const privateKey = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    return { publicKey: encode(concat(Uint8Array.of(4), publicX, publicY)), privateKey };
  } catch {
    return null;
  }
}

// Apple asks senders not to make a new token more than once per hour.
const tokens = new Map<string, { token: string; expires: number }>();

export async function authorization(key: VapidKey, audience: string, origin: string): Promise<string> {
  const slot = [key.publicKey, audience, origin].join(" ");
  let entry = tokens.get(slot);
  if (!entry || entry.expires - now() < LIFETIME / 2) {
    const expires = now() + LIFETIME;
    const claims = { aud: audience, exp: expires, ...(origin.startsWith("https://") && { sub: origin }) };
    const input = [{ typ: "JWT", alg: "ES256" }, claims].map((part) => encode(utf8(JSON.stringify(part)))).join(".");
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, utf8(input));
    entry = { token: input + "." + encode(new Uint8Array(signature)), expires };
    tokens.set(slot, entry);
  }
  return `vapid t=${entry.token}, k=${key.publicKey}`;
}
