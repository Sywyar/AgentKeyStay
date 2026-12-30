import { concat, decode, encode, equal, sha256, utf8, type Bytes } from "../core/encoding.ts";
import { Refused } from "../core/errors.ts";
import { decodeCbor } from "./cbor.ts";
import { coseToSpki, importKey, isAlgorithm, verifySignature, type Algorithm } from "./keys.ts";

/** What this server asked for. `challenge` is base64url. */
export type Expected = { origin: string; challenge: string };

/** Fields from the browser, all base64url and untrusted. */
export type Assertion = { clientDataJSON?: unknown; authenticatorData?: unknown; signature?: unknown };
export type Registration = {
  id?: unknown; clientDataJSON?: unknown; authenticatorData?: unknown; publicKey?: unknown; publicKeyAlgorithm?: unknown;
};

const FLAG = { present: 1, verified: 4, backupEligible: 8, backedUp: 16, credential: 64, extensions: 128 };

const refuse = (code: string): never => {
  throw new Refused(403, code);
};
const bytes = (value: unknown): Bytes => decode(value) ?? refuse("invalid_passkey_data");

function checkClientData(raw: Bytes, type: string, expected: Expected): void {
  let data: Record<string, unknown> | null = null;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw));
  } catch {
    // Refused below.
  }
  if (typeof data !== "object" || data === null || data.type !== type) return refuse("invalid_passkey_data");
  if (data.origin !== expected.origin || (data.crossOrigin !== undefined && data.crossOrigin !== false)) refuse("wrong_origin");
  if (typeof data.challenge !== "string" || !equal(data.challenge, expected.challenge)) refuse("wrong_challenge");
}

async function checkAuthenticatorData(data: Bytes, expected: Expected) {
  if (data.length < 37) refuse("invalid_passkey_data");
  if (!equal(data.subarray(0, 32), await sha256(utf8(new URL(expected.origin).hostname)))) refuse("wrong_rp_id");
  const flags = data[32]!;
  if (!(flags & FLAG.present) || !(flags & FLAG.verified)) refuse("user_not_verified");
  if (flags & FLAG.backedUp && !(flags & FLAG.backupEligible)) refuse("invalid_passkey_data");
  return { flags, signCount: new DataView(data.buffer, data.byteOffset).getUint32(33), synced: !!(flags & FLAG.backupEligible) };
}

/** Checks a signed answer from a known passkey. Returns the new sign counter. */
export async function verifyAssertion(
  input: Assertion, expected: Expected, passkey: { publicKey: string; algorithm: Algorithm; signCount: number },
): Promise<{ signCount: number }> {
  const [clientData, data, signature] = [bytes(input.clientDataJSON), bytes(input.authenticatorData), bytes(input.signature)];
  checkClientData(clientData, "webauthn.get", expected);
  const { signCount } = await checkAuthenticatorData(data, expected);
  const signed = concat(data, await sha256(clientData));
  if (!(await verifySignature(bytes(passkey.publicKey), passkey.algorithm, signature, signed))) refuse("bad_signature");
  // Passkeys without a counter always send 0. Any other counter must grow, or the passkey may be a copy.
  if ((signCount || passkey.signCount) && signCount <= passkey.signCount) refuse("sign_count");
  return { signCount };
}

/** Checks a new passkey. The key comes from the authenticator data and must match what the browser reported. */
export async function verifyRegistration(input: Registration, expected: Expected) {
  const [id, clientData, data, publicKey] =
    [bytes(input.id), bytes(input.clientDataJSON), bytes(input.authenticatorData), bytes(input.publicKey)];
  checkClientData(clientData, "webauthn.create", expected);
  const { flags, signCount, synced } = await checkAuthenticatorData(data, expected);
  if (!(flags & FLAG.credential) || data.length < 55) refuse("invalid_passkey_data");
  const idEnd = 55 + new DataView(data.buffer, data.byteOffset).getUint16(53);
  if (idEnd === 55 || idEnd > 55 + 1023 || !equal(data.subarray(55, idEnd), id)) refuse("invalid_passkey_data");
  const key = readKey(data, idEnd, !!(flags & FLAG.extensions));
  if (!key || !isAlgorithm(input.publicKeyAlgorithm) || key.algorithm !== input.publicKeyAlgorithm) return refuse("unsupported_key");
  if (!equal(key.spki, publicKey)) refuse("key_mismatch");
  try {
    await importKey(key.spki, key.algorithm);
  } catch {
    refuse("unsupported_key");
  }
  return { id: encode(id), publicKey: encode(key.spki), algorithm: key.algorithm, signCount, synced };
}

/** The key must be followed by the announced extensions and nothing else. */
function readKey(data: Uint8Array, start: number, extensions: boolean) {
  try {
    const { value, end } = decodeCbor(data, start);
    const last = extensions ? decodeCbor(data, end).end : end;
    return last === data.length ? coseToSpki(value) : null;
  } catch {
    return null;
  }
}
