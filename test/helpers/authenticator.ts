// A passkey in software. Every part of an answer can be changed to test refusals.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

export const b64 = (data: Uint8Array | string) => Buffer.from(data as Uint8Array).toString("base64url");
export const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest();

export type Tweak = {
  origin?: string;
  rpId?: string;
  challenge?: string;
  type?: string;
  crossOrigin?: boolean;
  flags?: number;
  counter?: number;
  corrupt?: boolean;
};

type Cbor = number | Buffer | string | boolean | Map<number | string, Cbor>;

export function cbor(value: Cbor): Buffer {
  const head = (major: number, n: number) =>
    n < 24 ? Buffer.of((major << 5) | n) : n < 256 ? Buffer.of((major << 5) | 24, n) : Buffer.of((major << 5) | 25, n >> 8, n & 255);
  if (typeof value === "boolean") return Buffer.of(value ? 0xf5 : 0xf4);
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (value instanceof Map) return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
  return Buffer.concat([head(2, value.length), value]);
}

function makeKey(algorithm: number): { privateKey: KeyObject; publicKey: KeyObject; cose: Map<number, Cbor> } {
  const part = (value: string | undefined) => Buffer.from(value!, "base64url");
  if (algorithm === -8) {
    const pair = generateKeyPairSync("ed25519");
    const jwk = pair.publicKey.export({ format: "jwk" });
    return { ...pair, cose: new Map<number, Cbor>([[1, 1], [3, -8], [-1, 6], [-2, part(jwk.x)]]) };
  }
  if (algorithm === -257) {
    const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = pair.publicKey.export({ format: "jwk" });
    return { ...pair, cose: new Map<number, Cbor>([[1, 3], [3, -257], [-1, part(jwk.n)], [-2, part(jwk.e)]]) };
  }
  const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = pair.publicKey.export({ format: "jwk" });
  return { ...pair, cose: new Map<number, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, part(jwk.x)], [-3, part(jwk.y)]]) };
}

export function authenticator(options: { algorithm?: number; origin?: string; counter?: number } = {}) {
  const { algorithm = -7, origin = "https://keys.example.com" } = options;
  const { privateKey, publicKey, cose } = makeKey(algorithm);
  const id = randomBytes(20);
  let counter = options.counter ?? 0;

  const clientData = (type: string, challenge: string, tweak: Tweak) =>
    Buffer.from(JSON.stringify({
      type: tweak.type ?? type,
      challenge: tweak.challenge ?? challenge,
      origin: tweak.origin ?? origin,
      crossOrigin: tweak.crossOrigin ?? false,
    }));
  const header = (flags: number, tweak: Tweak) => {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(tweak.counter ?? counter);
    return Buffer.concat([sha256(tweak.rpId ?? new URL(origin).hostname), Buffer.of(tweak.flags ?? flags), count]);
  };

  return {
    id: b64(id),
    credentialId: id,
    cose,
    spki: publicKey.export({ type: "spki", format: "der" }),
    /** Answers navigator.credentials.create(). `credential` replaces what follows the header. */
    create(challenge: string, tweak: Tweak & { credential?: Buffer } = {}) {
      const size = Buffer.of(id.length >> 8, id.length & 255);
      const credential = tweak.credential ?? Buffer.concat([Buffer.alloc(16), size, id, cbor(cose)]);
      return {
        id: b64(id),
        clientDataJSON: b64(clientData("webauthn.create", challenge, tweak)),
        authenticatorData: b64(Buffer.concat([header(0x45, tweak), credential])),
        publicKey: b64(publicKey.export({ type: "spki", format: "der" })),
        publicKeyAlgorithm: algorithm,
      };
    },
    /** Answers navigator.credentials.get(). */
    get(challenge: string, tweak: Tweak = {}) {
      if (counter) counter++;
      const client = clientData("webauthn.get", challenge, tweak);
      const data = header(0x05, tweak);
      const signature = sign(algorithm === -8 ? null : "sha256", Buffer.concat([data, sha256(client)]), privateKey);
      if (tweak.corrupt) signature[signature.length - 1]! ^= 1;
      return { id: b64(id), clientDataJSON: b64(client), authenticatorData: b64(data), signature: b64(signature) };
    },
  };
}

export type Authenticator = ReturnType<typeof authenticator>;
