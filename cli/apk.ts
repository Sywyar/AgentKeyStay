// Signs an Android package in GitHub Actions. The file stays there: the service gets digests and the parts that say what it is.
import { createHash, verify, X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { CHUNK, combine, contentStart, digestChunks, END, findManifest, signedData, sized, u32 } from "../src/android/apk.ts";
import { concat } from "../src/core/encoding.ts";
import { Refused } from "../src/core/errors.ts";
import { call, decision, newToken, pageFor, Problem, readOrigin, ServiceError } from "./service.ts";
import { text } from "./text.ts";

const MAGIC = Buffer.from("APK Sig Block 42");
const V3 = 0xf05368c0;
const RSA_SHA512 = 0x0104;

type Sections = { entries: Buffer; directory: Buffer; end: Buffer };

/** The three parts that are signed. The signature goes between the first two. */
function split(apk: Buffer): Sections {
  const end = apk.length - END;
  const start = end > 0 && apk.readUInt32LE(end) === 0x06054b50 ? apk.readUInt32LE(end + 16) : 0;
  if (!start || start + apk.readUInt32LE(end + 12) !== end) throw new Problem(text.apk.notPackage);
  if (apk.subarray(start - MAGIC.length, start).equals(MAGIC)) throw new Problem(text.apk.signed);
  return { entries: apk.subarray(0, start), directory: apk.subarray(start, end), end: apk.subarray(end) };
}

const long = (value: number) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(value));
  return bytes;
};

/** Puts the signature into the file in the form of APK Signature Scheme v3. */
function assemble({ entries, directory, end }: Sections, data: Uint8Array, signature: Uint8Array, publicKey: Uint8Array): Buffer {
  const range = u32(24, 0x7fffffff);
  const signer = sized(sized(data), range, sized(sized(u32(RSA_SHA512), sized(signature))), sized(publicKey));
  const pair = concat(u32(V3), sized(signer));
  const size = long(8 + pair.length + 8 + MAGIC.length);
  const block = concat(size, long(pair.length), pair, size, MAGIC);
  const moved = Buffer.from(end);
  moved.writeUInt32LE(entries.length + block.length, 16);
  return Buffer.concat([entries, block, directory, moved]);
}

/** GitHub's statement about this run, made out to one service only. */
async function identity(server: string): Promise<string> {
  const { ACTIONS_ID_TOKEN_REQUEST_URL: url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: token } = process.env;
  if (!url || !token) throw new Problem(text.apk.noIdentity);
  const response = await fetch(`${url}&audience=${encodeURIComponent(server)}`, { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
  const value = response?.ok ? ((await response.json()) as { value?: unknown }).value : null;
  if (typeof value !== "string") throw new Problem(text.apk.noIdentity);
  return value;
}

/** Everything that the service needs to see for itself, see `Parts` in src/android/apk.ts. */
async function upload({ entries, directory, end }: Sections, digests: Uint8Array): Promise<FormData> {
  const { at, compressed } = findManifest(directory, end);
  const first = Math.floor(at / CHUNK);
  const last = Math.ceil((at + contentStart(entries.subarray(at)) + compressed) / CHUNK);
  const form = new FormData();
  form.set("first", String(first));
  for (const [name, bytes] of Object.entries({ digests, chunks: entries.subarray(first * CHUNK, last * CHUNK), directory, end })) form.set(name, new Blob([bytes as Uint8Array<ArrayBuffer>]), name);
  return form;
}

async function ask(server: string, sections: Sections, digests: Uint8Array, token: string, tokenDigest: string): Promise<void> {
  const form = await upload(sections, digests);
  form.set("tokenDigest", tokenDigest);
  const answer = await call(server, "/v1/packages", await identity(server), form);
  const { id, status } = answer;
  if (status === "approved") return;
  console.log(`AgentKeyStay: ${text.apk.needed}\n  ${pageFor(server, "r", answer)}\n${text.waiting}`);
  const decided = await decision(server, "/v1/requests/" + id, token);
  if (decided !== "approved") throw new Problem(decided === "rejected" ? text.apk.rejected : text.apk.expired);
}

export async function apk([input, output, ...rest]: string[], options: { server?: string }): Promise<void> {
  if (!input || !output || rest.length) throw new Problem(text.apk.usage);
  if (!options.server) throw new Problem(text.noAddress);
  const server = readOrigin(options.server);
  const sections = split(readFileSync(input));
  const digests = await digestChunks(sections.entries);
  const digest = await combine(digests, await digestChunks(sections.directory), await digestChunks(sections.end));
  const { token, tokenDigest } = newToken();
  try {
    await ask(server, sections, digests, token, tokenDigest);
    const answer = await call(server, "/v1/packages/sign", token, {});
    const certificate = new X509Certificate(Buffer.from(String(answer.certificate), "base64url"));
    const signature = Buffer.from(String(answer.signature), "base64url");
    const data = signedData(digest, certificate.raw);
    if (!verify("sha512", data, certificate.publicKey, signature)) throw new Problem(text.apk.wrong);
    const signed = assemble(sections, data, signature, certificate.publicKey.export({ type: "spki", format: "der" }));
    writeFileSync(output, signed);
    const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    console.log(text.apk.done(output, sha256(signed), sha256(certificate.raw)));
  } catch (error) {
    throw error instanceof Refused ? new ServiceError(error.code) : error;
  } finally {
    // Signed or not, nothing else is allowed with this token.
    await call(server, "/v1/grants/end", token, {}).catch(() => null);
  }
}
