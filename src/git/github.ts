// Requests to GitHub. Only fixed addresses, and no answer or address is ever logged.
import { concat, encode, now, utf8, type Bytes } from "../core/encoding.ts";
import { Refused } from "../core/index.ts";

export type Reply = { status: number; data: any };

const headers = {
  Accept: "application/vnd.github+json",
  "User-Agent": "AgentKeyStay",
  "X-GitHub-Api-Version": "2026-03-10",
};

export async function github(token: string | null, method: "GET" | "POST" | "DELETE", path: string, body?: object): Promise<Reply> {
  try {
    const response = await fetch("https://api.github.com" + path, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: { ...headers, ...(token && { Authorization: "Bearer " + token }), ...(body && { "Content-Type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const limited = response.status === 429 || (response.status === 403 && (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")));
    if (response.status < 500 && !limited) return { status: response.status, data: text ? JSON.parse(text) : null };
  } catch {
    // The error could name the address. The caller only needs to know that there is no answer.
  }
  throw unavailable();
}

export const unavailable = () => new Refused(502, "github_unavailable");

/** One DER element. Every use here is longer than 255 and shorter than 65536 bytes. */
const der = (type: number, ...parts: Uint8Array[]): Bytes => {
  const body = concat(...parts);
  return concat(Uint8Array.of(type, 0x82, body.length >> 8, body.length & 255), body);
};
const version = Uint8Array.of(2, 1, 0);
const rsaEncryption = Uint8Array.of(0x30, 13, 6, 9, 0x2a, 0x86, 0x48, 0x86, 0xf7, 13, 1, 1, 1, 5, 0);

/** GitHub hands out PKCS#1 keys and Web Crypto reads PKCS#8, which puts a fixed header around them. */
export async function importAppKey(pem: string): Promise<CryptoKey> {
  const [, rsa, text] = /^-----BEGIN (RSA )?PRIVATE KEY-----\s+([A-Za-z0-9+/=\s]+)-----END \1?PRIVATE KEY-----\s*$/.exec(pem) ?? [];
  if (!text) throw new Error("Not a private key");
  const raw = Uint8Array.from(atob(text.replace(/\s/g, "")), (c) => c.charCodeAt(0));
  const pkcs8 = rsa ? der(0x30, version, rsaEncryption, der(4, raw)) : raw;
  return crypto.subtle.importKey("pkcs8", pkcs8, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
}

const APP_TOKEN_LIFETIME = 540; // GitHub allows 10 minutes.

/** Proves to GitHub that this is the app. */
export async function appToken(clientId: string, pem: string): Promise<{ token: string; expiresAt: number }> {
  const at = now();
  const expiresAt = at + APP_TOKEN_LIFETIME;
  const part = (value: object) => encode(utf8(JSON.stringify(value)));
  const text = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iss: clientId, iat: at - 60, exp: expiresAt })}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await importAppKey(pem), utf8(text));
  return { token: `${text}.${encode(new Uint8Array(signature))}`, expiresAt };
}
