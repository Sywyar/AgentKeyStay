import { concat, type Bytes } from "../core/encoding.ts";

export type Algorithm = -7 | -8 | -257;

const hex = (text: string) => Uint8Array.from(text.match(/../g)!, (byte) => parseInt(byte, 16));
const imports = {
  [-7]: { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" },
  [-8]: { name: "Ed25519" },
  [-257]: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
};

export const isAlgorithm = (value: unknown): value is Algorithm => value === -7 || value === -8 || value === -257;

export const importKey = (spki: Bytes, algorithm: Algorithm) =>
  crypto.subtle.importKey("spki", spki, imports[algorithm], false, ["verify"]);

export async function verifySignature(spki: Bytes, algorithm: Algorithm, signature: Bytes, data: Bytes): Promise<boolean> {
  const raw = algorithm === -7 ? derToRaw(signature) : signature;
  return raw !== null && crypto.subtle.verify(imports[algorithm], await importKey(spki, algorithm), raw, data);
}

/** ECDSA signatures arrive as DER, WebCrypto wants r and s as 32 bytes each. */
export function derToRaw(der: Uint8Array): Bytes | null {
  const raw = new Uint8Array(64);
  if (der[0] !== 0x30 || der[1] !== der.length - 2) return null;
  let at = 2;
  for (const end of [32, 64]) {
    const length = der[at + 1];
    if (der[at] !== 0x02 || !length) return null;
    const value = der.subarray(at + 2, at + 2 + length);
    at += 2 + length;
    // Positive and in the shortest form.
    if (value.length !== length || value[0]! & 0x80 || (value[0] === 0 && length > 1 && !(value[1]! & 0x80))) return null;
    const digits = value[0] === 0 ? value.subarray(1) : value;
    if (digits.length > 32) return null;
    raw.set(digits, end - digits.length);
  }
  return at === der.length ? raw : null;
}

function der(tag: number, ...content: Uint8Array[]): Bytes {
  const body = concat(...content);
  const n = body.length;
  const length = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return concat(Uint8Array.of(tag, ...length), body);
}

const integer = (bytes: Uint8Array) => der(0x02, bytes[0]! & 0x80 ? concat(Uint8Array.of(0), bytes) : bytes);

/** Rebuilds the SPKI form of a COSE key, or null when the key is not one of the supported kinds. */
export function coseToSpki(cose: unknown): { algorithm: Algorithm; spki: Bytes } | null {
  if (!(cose instanceof Map)) return null;
  const part = (label: number, size?: number) => {
    const value: unknown = cose.get(label);
    return value instanceof Uint8Array && (size === undefined || value.length === size) ? value : null;
  };
  const [type, algorithm, curve] = [cose.get(1), cose.get(3), cose.get(-1)];
  if (type === 2 && algorithm === -7 && curve === 1) {
    const [x, y] = [part(-2, 32), part(-3, 32)];
    return x && y && { algorithm, spki: concat(hex("3059301306072a8648ce3d020106082a8648ce3d03010703420004"), x, y) };
  }
  if (type === 1 && algorithm === -8 && curve === 6) {
    const x = part(-2, 32);
    return x && { algorithm, spki: concat(hex("302a300506032b6570032100"), x) };
  }
  if (type === 3 && algorithm === -257) {
    const [n, e] = [part(-1), part(-2)];
    // 2048 to 4096 bits, without leading zeros.
    if (!n || !e || n.length < 256 || n.length > 512 || !(n[0]! & 0x80) || !e[0] || e.length > 4) return null;
    const key = der(0x30, integer(n), integer(e));
    return { algorithm, spki: der(0x30, hex("300d06092a864886f70d0101010500"), der(0x03, Uint8Array.of(0), key)) };
  }
  return null;
}
