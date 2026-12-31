// Opens a PKCS #12 keystore in the browser. Its password never leaves the page, and neither do keys that were not chosen.
import type { Bytes } from "../core/encoding.ts";
import { equal } from "../core/encoding.ts";
import { certificateModulus, fingerprint, inside, keyModulus, read, type Node } from "./der.ts";

export type Entry = { name: string; key: Bytes; certificate: Bytes; fingerprint: string };
/** format: another kind of file, or one with ciphers that browsers do not have. */
export type Reason = "format" | "password" | "empty" | "not_rsa";

const problem = (reason: Reason) => new Error(reason);

const hex = ({ body }: Node) => Array.from(body, (byte) => byte.toString(16).padStart(2, "0")).join("");
const PKCS = "2a864886f70d01";
const DATA = PKCS + "0701";
const ENCRYPTED = PKCS + "0706";
const PBES2 = PKCS + "050d";
const PBKDF2 = PKCS + "050c";
const NAME = PKCS + "0914";
const X509 = PKCS + "091601";
const [PLAIN_KEY, KEY, CERTIFICATE] = ["01", "02", "03"].map((kind) => PKCS + "0c0a01" + kind);
const hashes: Record<string, string> = { "2a864886f70d0207": "SHA-1", "2a864886f70d0209": "SHA-256", "2a864886f70d020a": "SHA-384", "2a864886f70d020b": "SHA-512" };
const lengths: Record<string, number> = { "60864801650304012a": 256, "608648016503040116": 192, "608648016503040102": 128 };

const integer = ({ body }: Node) => body.reduce((value, byte) => value * 256 + byte, 0);

/** Password-based encryption as keytool and OpenSSL use it today: PBKDF2 and AES. Older files use RC2 or Triple DES. */
async function decrypt(algorithm: Node, content: Bytes, password: string): Promise<Bytes> {
  const [scheme, settings] = read(algorithm.body);
  if (!scheme || hex(scheme) !== PBES2) throw problem("format");
  const [derivation, cipher] = [inside(settings, 0), inside(settings, 1)];
  const [salt, iterations, ...options] = read(inside(derivation, 1).body);
  const prf = options.find(({ tag }) => tag === 0x30);
  const [hash, length] = [prf ? hashes[hex(inside(prf, 0))] : "SHA-1", lengths[hex(inside(cipher, 0))]];
  if (hex(inside(derivation, 0)) !== PBKDF2 || !salt || !iterations || !hash || !length) throw problem("format");
  const secret = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash, salt: salt.body, iterations: integer(iterations) }, secret, { name: "AES-CBC", length }, false, ["decrypt"]);
  const opened = await crypto.subtle.decrypt({ name: "AES-CBC", iv: inside(cipher, 1).body }, key, content).catch(() => null);
  if (!opened) throw problem("password");
  try {
    read(new Uint8Array(opened)); // A wrong password can leave something that only looks right at its end.
  } catch {
    throw problem("password");
  }
  return new Uint8Array(opened);
}

/** The name that the owner gave to an entry. */
function nameOf(attributes: Node | undefined): string {
  const found = attributes && read(attributes.body).find((one) => hex(inside(one, 0)) === NAME);
  return found ? new TextDecoder("utf-16be").decode(inside(found, 1, 0).body) : "";
}

/** Every RSA key that has a certificate, whatever their order. */
export async function openKeystore(file: Bytes, password: string): Promise<Entry[]> {
  const keys: { name: string; key: Bytes }[] = [];
  const certificates: Bytes[] = [];
  try {
    const parts = inside(read(file)[0], 1);
    if (hex(inside(parts, 0)) !== DATA) throw problem("format");
    for (const part of read(inside(read(inside(parts, 1, 0).body)[0]).body)) {
      const kind = hex(inside(part, 0));
      if (kind !== DATA && kind !== ENCRYPTED) throw problem("format");
      const encrypted = kind === ENCRYPTED && inside(part, 1, 0, 1);
      const content = encrypted ? await decrypt(inside(encrypted, 1), inside(encrypted, 2).body, password) : inside(part, 1, 0).body;
      for (const bag of read(inside(read(content)[0]).body)) {
        const [type, value] = [hex(inside(bag, 0)), inside(bag, 1, 0)];
        const name = nameOf(read(bag.body)[2]);
        if (type === KEY) keys.push({ name, key: await decrypt(inside(value, 0), inside(value, 1).body, password) });
        else if (type === PLAIN_KEY) keys.push({ name, key: value.all });
        else if (type === CERTIFICATE && hex(inside(value, 0)) === X509) certificates.push(inside(value, 1, 0).body);
      }
    }
  } catch (error) {
    throw error instanceof Error && ["format", "password"].includes(error.message) ? error : problem("format");
  }
  if (!keys.length || !certificates.length) throw problem("empty");

  const known = certificates.flatMap((certificate) => attempt(() => ({ certificate, modulus: certificateModulus(certificate) })));
  const usable = keys.flatMap(({ name, key }) => attempt(() => ({ name, key, modulus: keyModulus(key) }))).filter(({ modulus }) => modulus.length >= 256);
  if (!usable.length) throw problem("not_rsa");
  const entries = usable.flatMap(({ name, key, modulus }, i) => {
    const own = known.find((one) => equal(one.modulus, modulus));
    return own ? [{ name: name || String(i + 1), key, certificate: own.certificate }] : [];
  });
  if (!entries.length) throw problem("empty");
  return Promise.all(entries.map(async (one) => ({ ...one, fingerprint: await fingerprint(one.certificate) })));
}

/** Nothing for keys and certificates of another kind. */
function attempt<T>(find: () => T): T[] {
  try {
    return [find()];
  } catch {
    return [];
  }
}
