// Message encryption for Web Push (RFC 8291) with the aes128gcm coding (RFC 8188), one record.
import { concat, decode, random, utf8 } from "../core/encoding.ts";

const RECORD_SIZE = 4096;
/** Push services must accept a 4096-byte body: 86 bytes of header, the text, a delimiter and a 16-byte tag. */
export const MAX_TEXT = RECORD_SIZE - 86 - 17;

const P256 = { name: "ECDH", namedCurve: "P-256" };

async function hkdf(salt: Uint8Array, secret: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

/** `fixed` exists only to reproduce the RFC test vector. Every real message needs a new key pair and salt. */
export async function encrypt(
  text: Uint8Array,
  receiver: { p256dh: string; auth: string },
  fixed?: { keys: CryptoKeyPair; salt: Uint8Array },
): Promise<Uint8Array> {
  const theirs = decode(receiver.p256dh);
  const auth = decode(receiver.auth);
  if (!theirs || !auth) throw new Error("invalid subscription keys");
  if (text.length > MAX_TEXT) throw new Error("message too long");

  const keys = fixed?.keys ?? ((await crypto.subtle.generateKey(P256, false, ["deriveBits"])) as CryptoKeyPair);
  const salt = fixed?.salt ?? random(16);
  const ours = new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);
  const peer = await crypto.subtle.importKey("raw", theirs, P256, false, []);
  // workers-types calls the member $public, the runtime calls it public.
  const agreement = { name: "ECDH", public: peer } as unknown as SubtleCryptoDeriveKeyAlgorithm;
  const shared = new Uint8Array(await crypto.subtle.deriveBits(agreement, keys.privateKey, 256));

  const secret = await hkdf(auth, shared, concat(utf8("WebPush: info\0"), theirs, ours), 32);
  const contentKey = await hkdf(salt, secret, utf8("Content-Encoding: aes128gcm\0"), 16);
  const iv = await hkdf(salt, secret, utf8("Content-Encoding: nonce\0"), 12);

  const aes = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["encrypt"]);
  // 0x02 marks the last record.
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, concat(text, Uint8Array.of(2)));

  const sizes = new Uint8Array(5);
  new DataView(sizes.buffer).setUint32(0, RECORD_SIZE);
  sizes[4] = ours.length;
  return concat(salt, sizes, ours, new Uint8Array(sealed));
}
