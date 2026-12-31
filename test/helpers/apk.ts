// Invented Android packages, a key for them, and a check of the signature that shares no code with the service.
import assert from "node:assert/strict";
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { crc32, deflateRawSync } from "node:zlib";

const cat = (...parts: Uint8Array[]) => Buffer.concat(parts);
const le = (...values: number[]) => {
  const bytes = Buffer.alloc(4 * values.length);
  values.forEach((value, i) => bytes.writeUInt32LE(value >>> 0, 4 * i));
  return bytes;
};
const short = (...values: number[]) => {
  const bytes = Buffer.alloc(2 * values.length);
  values.forEach((value, i) => bytes.writeUInt16LE(value, 2 * i));
  return bytes;
};
const sized = (...parts: Uint8Array[]) => cat(le(cat(...parts).length), ...parts);

const NONE = 0xffffffff;
export type Build = {
  id: string; version: string; build: number; minSdk: number; debuggable: boolean;
  /** Bytes of other content before and after the manifest. */
  before: number; after: number;
  stored: boolean;
  /** Called with the finished parts of the compiled manifest, to spoil one of them. */
  spoil: (manifest: Buffer) => Buffer;
  /** Gives the version code a second time, with another value. */
  twice: boolean;
  /** Names of more entries that hold the same manifest. */
  more: string[];
};

/** A compiled manifest as Android's build tools write it. */
export function manifestOf({ id = "com.example.weather", version = "1.4.1", build = 27, minSdk = 29, debuggable = false, twice = false, spoil = (manifest: Buffer) => manifest }: Partial<Build> = {}): Buffer {
  const names = ["versionCode", "versionName", "minSdkVersion", "debuggable", "package", "http://schemas.android.com/apk/res/android", "manifest", "uses-sdk", "application", version, id];
  const offsets: number[] = [];
  let pool: Buffer = Buffer.alloc(0);
  for (const name of names) {
    offsets.push(pool.length);
    pool = cat(pool, short(name.length), Buffer.from(name, "utf16le"), short(0));
  }
  pool = cat(pool, Buffer.alloc((4 - (pool.length % 4)) % 4));
  const start = 28 + offsets.length * 4;
  const attribute = (name: number, kind: number, value: number) => cat(le(name === 4 ? NONE : 5, name, kind === 3 ? value : NONE), short(8), Buffer.of(0, kind), le(value));
  const open = (tag: number, ...attributes: Buffer[]) => cat(short(0x102, 16), le(36 + attributes.length * 20, 1, NONE, NONE, tag, 0x00140014, attributes.length, 0), ...attributes);
  const close = (tag: number) => cat(short(0x103, 16), le(24, 1, NONE, NONE, tag));
  const body = cat(
    le(0x001c0001, start + pool.length, offsets.length, 0, 0, start, 0, ...offsets), pool,
    le(0x00080180, 24, 0x0101021b, 0x0101021c, 0x0101020c, 0x0101000f),
    open(6, attribute(0, 16, build), attribute(1, 3, 9), attribute(4, 3, 10), ...(twice ? [attribute(0, 16, build + 1)] : [])),
    open(7, attribute(2, 16, minSdk)), close(7),
    open(8, attribute(3, 18, debuggable ? NONE : 0)), close(8),
    close(6),
  );
  return spoil(cat(le(0x00080003, 8 + body.length), body));
}

export function unsignedApk(options: Partial<Build> = {}): Buffer {
  const { before = 0, after = 100, stored = false, more = [] } = options;
  let entries: Buffer = Buffer.alloc(0);
  let directory: Buffer = Buffer.alloc(0);
  let count = 0;
  const add = (name: string, content: Buffer, pack: boolean) => {
    const data = pack ? deflateRawSync(content) : content;
    const facts = cat(short(20, 0, pack ? 8 : 0, 0, 0), le(crc32(content), data.length, content.length), short(name.length, 0));
    directory = cat(directory, le(0x02014b50), short(20), facts, short(0, 0, 0), le(0, entries.length), Buffer.from(name));
    entries = cat(entries, le(0x04034b50), facts, Buffer.from(name), data);
    count++;
  };
  const manifest = manifestOf(options);
  if (before) add("assets/before.bin", Buffer.alloc(before, 7), false);
  add("AndroidManifest.xml", manifest, !stored);
  for (const name of more) add(name, manifest, false);
  if (after) add("classes.dex", Buffer.alloc(after, 1), false);
  return cat(entries, directory, le(0x06054b50, 0), short(count, count), le(directory.length, entries.length), short(0));
}

const CHUNK = 1024 * 1024;
const sha512 = (...parts: Uint8Array[]) => createHash("sha512").update(cat(...parts)).digest();
const chunks = (part: Buffer) => Array.from({ length: Math.ceil(part.length / CHUNK) }, (_, i) => part.subarray(i * CHUNK, (i + 1) * CHUNK));
export const digests = (part: Buffer) => cat(...chunks(part).map((chunk) => sha512(Buffer.of(0xa5), sized(chunk))));

/** The three parts that a signature covers. */
export function sections(apk: Buffer) {
  const end = apk.length - 22;
  const start = apk.readUInt32LE(end + 16);
  return { entries: apk.subarray(0, start), directory: apk.subarray(start, end), end: apk.subarray(end) };
}

/** What the command line sends. Every part can be replaced. */
export function uploadOf(apk: Buffer, tokenDigest: string, over: Record<string, string | Buffer> = {}): FormData {
  const { entries, directory, end } = sections(apk);
  const first = Math.floor(Math.max(0, entries.indexOf("AndroidManifest.xml") - 30) / CHUNK);
  const parts = { tokenDigest, first: String(first), digests: digests(entries), chunks: entries.subarray(first * CHUNK, (first + 1) * CHUNK), directory, end, ...over };
  const form = new FormData();
  for (const [name, value] of Object.entries(parts)) typeof value === "string" ? form.set(name, value) : form.set(name, new Blob([Uint8Array.from(value)]), name);
  return form;
}

const der = (tag: number, ...parts: Uint8Array[]): Buffer => {
  const body = cat(...parts);
  return cat(body.length < 128 ? Buffer.of(tag, body.length) : Buffer.of(tag, 0x82, body.length >> 8, body.length & 255), body);
};

/** A key and a certificate for it, as keytool would make them. */
export function androidKey() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const algorithm = der(0x30, Buffer.from("06092a864886f70d01010d0500", "hex"));
  const name = der(0x30, der(0x31, der(0x30, Buffer.from("0603550403", "hex"), der(0x0c, Buffer.from("Weather")))));
  const time = (text: string) => der(0x18, Buffer.from(text));
  const content = der(0x30, der(2, Buffer.of(1)), algorithm, name, der(0x30, time("20260101000000Z"), time("20560101000000Z")), name, publicKey.export({ type: "spki", format: "der" }));
  const certificate = der(0x30, content, algorithm, der(3, Buffer.of(0), sign("sha512", content, privateKey)));
  return { certificate, pkcs8: privateKey.export({ type: "pkcs8", format: "der" }), jwk: JSON.stringify(privateKey.export({ format: "jwk" })), spki: publicKey.export({ type: "spki", format: "der" }) };
}
export type AndroidKey = ReturnType<typeof androidKey>;

/** The bytes that are signed for this package, built from the specification. */
export function toSign(apk: Buffer, { certificate }: AndroidKey): Buffer {
  const { entries, directory, end } = sections(apk);
  const all = cat(digests(entries), digests(directory), digests(end));
  const digest = sha512(Buffer.of(0x5a), le(all.length / 64), all);
  return cat(sized(sized(le(0x0104), sized(digest))), sized(sized(certificate)), le(24, 0x7fffffff, 0));
}
export const signedBy = (key: AndroidKey, data: Buffer, signature: Buffer) => verify("sha512", data, createPublicKey({ key: key.spki, type: "spki", format: "der" }), signature);

/** Checks a signed package the way a phone does, and returns the package without its signature. */
export function checkSigned(apk: Buffer, key: AndroidKey): Buffer {
  const { entries: signed, directory, end } = sections(apk);
  assert.equal(signed.subarray(-16).toString(), "APK Sig Block 42");
  const size = Number(signed.readBigUInt64LE(signed.length - 24));
  const start = signed.length - size - 8;
  assert.equal(Number(signed.readBigUInt64LE(start)), size);
  assert.equal(Number(signed.readBigUInt64LE(start + 8)), size - 32, "one block and nothing else");
  assert.equal(signed.readUInt32LE(start + 16), 0xf05368c0);
  let at = start + 20;
  const next = (from: Buffer, position: number) => from.subarray(position + 4, position + 4 + from.readUInt32LE(position));
  const signer = next(next(signed, at), 0);
  at = 0;
  const data = next(signer, at);
  at += 4 + data.length;
  assert.deepEqual([signer.readUInt32LE(at), signer.readUInt32LE(at + 4)], [24, 0x7fffffff]);
  at += 8;
  const signatures = next(signer, at);
  at += 4 + signatures.length;
  assert.deepEqual(next(signer, at), key.spki);
  assert.equal(at + 4 + key.spki.length, signer.length);
  assert.equal(signatures.readUInt32LE(4), 0x0104);
  const original = Buffer.from(end);
  original.writeUInt32LE(start, 16);
  const unsigned = cat(signed.subarray(0, start), directory, original);
  assert.deepEqual(data, toSign(unsigned, key));
  assert.ok(signedBy(key, data, next(signatures, 8)));
  return unsigned;
}
