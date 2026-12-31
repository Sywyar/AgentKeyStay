// The exact bytes of Git objects. The command line uses this file as well.
import { concat, INVISIBLE, utf8, type Bytes } from "../core/encoding.ts";
import { Refused } from "../core/errors.ts";

export type Identity = { name: string; email: string };

export const MAX_COMMIT = 64 * 1024;

const isOid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{40}$/.test(value) && !/^0+$/.test(value);

/** A full commit ID, checked before it is sent to GitHub. */
export function readOid(value: unknown): string {
  if (!isOid(value)) throw new Refused(400, "invalid_commit_id");
  return value;
}

/** A branch or tag name that means the same to Git, GitHub and the reader of the approval page. */
export function readName(value: unknown): string {
  const ok =
    typeof value === "string" &&
    utf8(value).length <= 200 &&
    value.normalize("NFC") === value &&
    /^[\p{L}\p{M}\p{N}\p{P}\p{S}]+$/u.test(value) &&
    value.replace(INVISIBLE, "") === value &&
    !/[\\~^:?*[]|\.\.|@\{|^-|^@$|^refs\/|^HEAD$|^[0-9a-f]{40}$/i.test(value) &&
    value.split("/").every((part) => part !== "" && !part.startsWith(".") && !/\.(lock)?$/i.test(part));
  if (!ok) throw new Refused(400, "invalid_name");
  return value;
}

const oneLine = /^[^<>\p{Cc}\p{Zl}\p{Zp}]+$/u;
/** The email also has to be safe in the list of keys that Git trusts, where some characters have a meaning. */
export const validIdentity = ({ name, email }: Partial<Identity>): boolean =>
  !!name && !!email && name.trim() === name && oneLine.test(name) && oneLine.test(email) && /^[^\s*?,"!#]+@[^\s*?,"!#]+$/.test(email);

/**
 * Reads an unsigned commit and refuses everything that a plain `git commit`, merge or rebase would not write.
 * Returns only what the caller has to check against other facts.
 */
export function readCommit(bytes: Uint8Array, signer: Identity): { parents: string[] } {
  if (bytes.length > MAX_COMMIT) throw new Refused(413, "too_large");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Refused(400, "invalid_message");
  }
  const end = text.indexOf("\n\n");
  const found = /^tree ([0-9a-f]{40})\n((?:parent [0-9a-f]{40}\n)*)author ([^\n]+)\ncommitter ([^\n]+)$/.exec(text.slice(0, Math.max(end, 0)));
  const parents = found?.[2]!.split("\n").filter(Boolean).map((line) => line.slice(7)) ?? [];
  if (!found || parents.length > 2 || ![found[1], ...parents].every(isOid) || new Set(parents).size !== parents.length)
    throw new Refused(400, "unsupported_commit");
  const prefix = `${signer.name} <${signer.email}> `;
  for (const line of [found[3]!, found[4]!])
    if (!line.startsWith(prefix) || !/^(0|[1-9]\d{0,11}) [+-]\d{4}$/.test(line.slice(prefix.length))) throw new Refused(403, "identity_mismatch");
  const message = text.slice(end + 2);
  if (!message.trim() || /[^\P{Cc}\t\n]/u.test(message)) throw new Refused(400, "invalid_message");
  return { parents };
}

const endOfHeader = (bytes: Uint8Array) => bytes.findIndex((byte, i) => byte === 10 && bytes[i + 1] === 10) + 1;

/** The object Git writes: the signature is a header, with its lines indented, before the blank line. */
export function withSignature(commit: Uint8Array, signature: string): Bytes {
  const at = endOfHeader(commit);
  return concat(commit.subarray(0, at), utf8(`gpgsig ${signature.trimEnd().replace(/\n/g, "\n ")}\n`), commit.subarray(at));
}

/** The reverse of `withSignature`. Null for a commit without a signature. */
export function splitSignature(commit: Uint8Array): { payload: Bytes; signature: string } | null {
  const at = endOfHeader(commit);
  const header = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(commit.subarray(0, at));
  const found = /^gpgsig (.*(?:\n .*)*)\n/m.exec(header);
  if (!found) return null;
  const before = utf8(header.slice(0, found.index));
  const length = utf8(found[0]).length;
  return {
    payload: concat(commit.subarray(0, before.length), commit.subarray(before.length + length)),
    signature: found[1]!.replace(/\n /g, "\n") + "\n",
  };
}

/** An annotated tag whose message is its name, so that approving a tag approves its whole content. */
export const tagObject = (tag: string, commit: string, signer: Identity, at: number): Bytes =>
  utf8(`object ${commit}\ntype commit\ntag ${tag}\ntagger ${signer.name} <${signer.email}> ${at} +0000\n\n${tag}\n`);

export async function objectId(type: "commit" | "tag", bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-1", concat(utf8(`${type} ${bytes.length}\0`), bytes));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
