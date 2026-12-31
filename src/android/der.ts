// Reads DER, as far as keys, certificates and keystores need it. Used by the Worker and in the browser.
import { sha256, type Bytes } from "../core/encoding.ts";

export type Node = { tag: number; body: Bytes; all: Bytes };

/** The elements that follow each other in these bytes. Throws when they do not fill them exactly. */
export function read(bytes: Bytes): Node[] {
  const nodes: Node[] = [];
  for (let at = 0; at < bytes.length; ) {
    let [start, size] = [at + 2, bytes[at + 1] ?? NaN];
    if (size > 0x80 && size <= 0x84) {
      const end = start + (size & 0x7f);
      for (size = 0; start < end; start++) size = size * 256 + (bytes[start] ?? NaN);
    } else if (size >= 0x80) size = NaN;
    const end = start + size;
    if (!(end <= bytes.length)) throw new Error("Not DER");
    nodes.push({ tag: bytes[at]!, body: bytes.subarray(start, end), all: bytes.subarray(at, end) });
    at = end;
  }
  return nodes;
}

/** One element inside of others: its place in each of them. */
export function inside(node: Node | undefined, ...path: number[]): Node {
  for (const place of path) node = node && read(node.body)[place];
  if (!node) throw new Error("Not DER");
  return node;
}

/** The public half of an RSA key without leading zeros: an integer, or the wrapped key it is in. */
function modulus(key: Node, place: number): Bytes {
  const { tag, body } = inside(key, place);
  if (tag !== 2) throw new Error("Not an RSA key");
  return body.subarray(body.findIndex((byte) => byte !== 0));
}

/** From a private key in PKCS #8. */
export const keyModulus = (pkcs8: Bytes) => modulus(read(inside(read(pkcs8)[0], 2).body)[0]!, 1);

/** From an X.509 certificate. Its first field, the version, can be missing. */
export function certificateModulus(certificate: Bytes): Bytes {
  const content = inside(read(certificate)[0], 0);
  const publicKey = inside(content, inside(content, 0).tag === 0xa0 ? 6 : 5);
  return modulus(read(inside(publicKey, 1).body.subarray(1))[0]!, 0);
}

/** The fingerprint of a certificate, written as keytool and the Play Console do. */
export const fingerprint = async (certificate: Bytes) =>
  Array.from(await sha256(certificate), (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(":");
