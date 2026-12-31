// The parts of an APK that its signature covers: https://source.android.com/docs/security/features/apksigning/v3
// The service and the command line share this, so that both build the same signed data.
import { concat, equal, type Bytes } from "../core/encoding.ts";
import { Refused } from "../core/errors.ts";

export const CHUNK = 1024 * 1024;
export const DIGEST = 64;
export const END = 22;
const RSA_SHA512 = 0x0104;
const MAX_MANIFEST = 1024 * 1024;

export function check(ok: unknown, code = "invalid_package"): asserts ok {
  if (!ok) throw new Refused(400, code);
}

export const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export function u32(...values: number[]): Bytes {
  const bytes = new Uint8Array(4 * values.length);
  values.forEach((value, i) => viewOf(bytes).setUint32(4 * i, value, true));
  return bytes;
}

/** Bytes after their length, as the format has them everywhere. */
export function sized(...parts: Uint8Array[]): Bytes {
  const body = concat(...parts);
  return concat(u32(body.length), body);
}

const sha512 = async (...parts: Uint8Array[]): Promise<Bytes> => new Uint8Array(await crypto.subtle.digest("SHA-512", concat(...parts)));

/** One digest for every megabyte that a section has or starts. */
export async function digestChunks(section: Uint8Array): Promise<Bytes> {
  const digests: Bytes[] = [];
  for (let at = 0; at < section.length; at += CHUNK) {
    const chunk = section.subarray(at, at + CHUNK);
    digests.push(await sha512(Uint8Array.of(0xa5), u32(chunk.length), chunk));
  }
  return concat(...digests);
}

/** What Android compares the installed file with. */
export const combine = (...digests: Uint8Array[]): Promise<Bytes> => {
  const all = concat(...digests);
  return sha512(Uint8Array.of(0x5a), u32(all.length / DIGEST), all);
};

/** The bytes to sign: the digest, the certificate, every Android version, and no attributes such as another key. */
export const signedData = (digest: Uint8Array, certificate: Uint8Array): Bytes =>
  concat(sized(sized(u32(RSA_SHA512), sized(digest))), sized(sized(certificate)), u32(24, 0x7fffffff, 0));

export type Entry = { at: number; method: number; compressed: number; size: number; name: Uint8Array };

/** Finds the one manifest in the file's directory, which is also how Android finds it. */
export function findManifest(directory: Uint8Array, end: Uint8Array): Entry {
  const [z, e] = [viewOf(directory), viewOf(end)];
  check(end.length === END && e.getUint32(0, true) === 0x06054b50 && e.getUint32(4, true) === 0 && e.getUint16(20, true) === 0);
  const count = e.getUint16(8, true);
  // The highest number stands for a longer form of the file, which could have a second directory.
  check(count < 0xffff && count === e.getUint16(10, true) && e.getUint32(12, true) === directory.length);
  const wanted = new TextEncoder().encode("AndroidManifest.xml");
  let found: Entry | undefined;
  let at = 0;
  for (let i = 0; i < count; i++) {
    check(at + 46 <= directory.length && z.getUint32(at, true) === 0x02014b50);
    const length = z.getUint16(at + 28, true);
    const name = directory.subarray(at + 46, at + 46 + length);
    if (length === wanted.length && equal(name, wanted)) {
      check(!found && (z.getUint16(at + 8, true) & 1) === 0);
      found = { at: z.getUint32(at + 42, true), method: z.getUint16(at + 10, true), compressed: z.getUint32(at + 20, true), size: z.getUint32(at + 24, true), name };
    }
    at += 46 + length + z.getUint16(at + 30, true) + z.getUint16(at + 32, true);
  }
  check(found && at === directory.length);
  return found;
}

/** Where the content of an entry starts, seen from its own header. */
export function contentStart(header: Uint8Array): number {
  const z = viewOf(header);
  check(header.length >= 30 && z.getUint32(0, true) === 0x04034b50);
  return 30 + z.getUint16(26, true) + z.getUint16(28, true);
}

async function inflate(data: Uint8Array, size: number): Promise<Bytes> {
  const reader = new Blob([data as Bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      length += part.value.length;
      // Stops at once, so that a small file cannot fill the memory.
      check(length <= size);
      parts.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  check(length === size);
  return concat(...parts);
}

/** What the service gets instead of the whole file. Everything else it needs only as a digest. */
export type Parts = {
  /** Digests of all chunks before the directory. */
  digests: Uint8Array;
  /** The chunks that hold the manifest, and the number of the first one. */
  chunks: Uint8Array;
  first: number;
  directory: Uint8Array;
  end: Uint8Array;
};

/** The digest of the whole file, and the manifest that this digest covers. */
export async function openParts({ digests, chunks, first, directory, end }: Parts): Promise<{ digest: Bytes; manifest: Uint8Array }> {
  const entry = findManifest(directory, end);
  const total = viewOf(end).getUint32(16, true);
  const from = first * CHUNK;
  check(Number.isSafeInteger(first) && first >= 0 && digests.length === Math.ceil(total / CHUNK) * DIGEST);
  check(chunks.length > 0 && from + chunks.length <= total);
  const sent = await digestChunks(chunks);
  check(equal(sent, digests.subarray(first * DIGEST, first * DIGEST + sent.length)));

  check(entry.at >= from && entry.size > 0 && entry.size <= MAX_MANIFEST);
  const header = chunks.subarray(entry.at - from);
  const start = contentStart(header);
  check(equal(header.subarray(30, 30 + viewOf(header).getUint16(26, true)), entry.name) && start + entry.compressed <= header.length);
  const content = header.subarray(start, start + entry.compressed);
  check(entry.method === 8 || (entry.method === 0 && entry.size === entry.compressed));
  const manifest = entry.method === 8 ? await inflate(content, entry.size) : content;
  return { digest: await combine(digests, await digestChunks(directory), await digestChunks(end)), manifest };
}
