import { Refused } from "./errors.ts";

export type Bytes = Uint8Array<ArrayBuffer>;

export const now = () => Math.floor(Date.now() / 1000);
export const utf8 = (text: string): Bytes => new TextEncoder().encode(text) as Bytes;

export function concat(...parts: Uint8Array[]): Bytes {
  const all = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

// Part of the Workers runtime and much faster for long content. Node 24 and TypeScript's library do not have it yet.
type Base64 = { alphabet: "base64url"; omitPadding: true };
const base64url: Base64 = { alphabet: "base64url", omitPadding: true };
const { fromBase64 } = Uint8Array as { fromBase64?(text: string, options: Base64): Bytes };

export function encode(bytes: Uint8Array & { toBase64?(options: Base64): string }): string {
  if (bytes.toBase64) return bytes.toBase64(base64url);
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Strict base64url: no padding, no other characters, one spelling per value. */
export function decode(text: unknown): Bytes | null {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const bytes = fromBase64?.(text, base64url) ?? Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  return encode(bytes) === text ? bytes : null;
}

export async function sha256(data: Uint8Array): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as Bytes));
}

export const digest = async (text: string) => encode(await sha256(utf8(text)));

export const isDigest = (value: unknown): value is string => decode(value)?.length === 32;

/** Compares without revealing where two values differ. */
export function equal(a: Uint8Array | string, b: Uint8Array | string): boolean {
  const x = typeof a === "string" ? utf8(a) : a;
  const y = typeof b === "string" ? utf8(b) : b;
  if (x.length !== y.length) return false;
  let difference = 0;
  for (let i = 0; i < x.length; i++) difference |= x[i]! ^ y[i]!;
  return difference === 0;
}

/** JSON with sorted keys and no spaces. Undefined properties are left out. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : 1));
    return "{" + entries.map(([k, v]) => JSON.stringify(k) + ":" + canonical(v)).join(",") + "}";
  }
  const text = JSON.stringify(value);
  if (text === undefined || (typeof value === "number" && !Number.isFinite(value))) throw new TypeError("Not JSON");
  return text;
}

export const random = (size: number): Bytes => crypto.getRandomValues(new Uint8Array(size));
export const randomId = () => encode(random(16));

/** Readable code such as "K7M-4XQ", without letters and digits that look alike. */
export function randomCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const text = Array.from(random(6), (byte) => alphabet[byte % 32]).join("");
  return text.slice(0, 3) + "-" + text.slice(3);
}

/** Characters that take part in a text without being seen. */
export const INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu;

/** Untrusted text for display: one line, no control or direction characters, limited length. */
export function plainText(value: unknown, max: number): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new Refused(400, "invalid_input");
  const text = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]+/gu, " ").replace(INVISIBLE, "").trim();
  return [...text].slice(0, max).join("");
}

/** SHA-256 of a client token, or null when it does not look like one. */
export async function tokenDigest(token: string | null): Promise<string | null> {
  return token !== null && /^aks_[A-Za-z0-9_-]{43}$/.test(token) ? digest(token) : null;
}
