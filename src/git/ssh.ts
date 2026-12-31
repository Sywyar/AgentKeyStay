// SSH signatures as Git uses them: PROTOCOL.sshsig of OpenSSH, Ed25519 only.
import { concat, equal, sha256, utf8, type Bytes } from "../core/encoding.ts";

const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** A string in the SSH wire format: its length as 32 bits, then its bytes. */
function field(value: Uint8Array | string): Bytes {
  const bytes = typeof value === "string" ? utf8(value) : value;
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, bytes.length);
  return concat(size, bytes);
}

const MAGIC = utf8("SSHSIG");
// Namespace "git", nothing reserved, SHA-512.
const CONTEXT = concat(field("git"), field(""), field("sha512"));

const keyBlob = (publicKey: Uint8Array) => concat(field("ssh-ed25519"), field(publicKey));

/** The public key as it is added to GitHub. */
export const keyLine = (publicKey: Uint8Array) => "ssh-ed25519 " + base64(keyBlob(publicKey));

/** How GitHub and ssh-keygen name a key. */
export const fingerprint = async (publicKey: Uint8Array) => "SHA256:" + base64(await sha256(keyBlob(publicKey))).replace(/=+$/, "");

/** The 32 key bytes of such a line, or null. */
export function parseKeyLine(line: string): Bytes | null {
  try {
    const blob = Uint8Array.from(atob(line.trim().split(/\s+/)[1] ?? ""), (c) => c.charCodeAt(0));
    const key = blob.slice(-32);
    return key.length === 32 && equal(blob, keyBlob(key)) ? key : null;
  } catch {
    return null;
  }
}

async function signedData(message: Uint8Array): Promise<Bytes> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-512", message as Bytes));
  return concat(MAGIC, CONTEXT, field(hash));
}

function armor(publicKey: Uint8Array, signature: Uint8Array): string {
  const blob = concat(MAGIC, Uint8Array.of(0, 0, 0, 1), field(keyBlob(publicKey)), CONTEXT, field(concat(field("ssh-ed25519"), field(signature))));
  return `-----BEGIN SSH SIGNATURE-----\n${base64(blob).match(/.{1,70}/g)!.join("\n")}\n-----END SSH SIGNATURE-----\n`;
}

async function check(publicKey: Uint8Array, signature: Uint8Array, data: Uint8Array): Promise<boolean> {
  const key = await crypto.subtle.importKey("raw", publicKey as Bytes, "Ed25519", false, ["verify"]);
  return crypto.subtle.verify("Ed25519", key, signature as Bytes, data as Bytes);
}

/** Signs and checks the result, so that a public key which does not match the private one is noticed at once. */
export async function signMessage(privateKey: CryptoKey, publicKey: Uint8Array, message: Uint8Array): Promise<string | null> {
  const data = await signedData(message);
  const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, data));
  return (await check(publicKey, signature, data)) ? armor(publicKey, signature) : null;
}

/** Accepts only the exact form that `signMessage` produces, for exactly this key. */
export async function verifyMessage(publicKey: Uint8Array, message: Uint8Array, signature: string): Promise<boolean> {
  try {
    const blob = atob(signature.trimEnd().split("\n").slice(1, -1).join(""));
    const raw = Uint8Array.from(blob.slice(-64), (c) => c.charCodeAt(0));
    if (raw.length !== 64 || armor(publicKey, raw) !== signature.trimEnd() + "\n") return false;
    return await check(publicKey, raw, await signedData(message));
  } catch {
    return false;
  }
}
