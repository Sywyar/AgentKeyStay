import { decode, type Bytes } from "../core/encoding.ts";
import { Refused } from "../core/index.ts";
import type { Env } from "../core/types.ts";
import { validIdentity, type Identity } from "./object.ts";

export type Signer = { identity: Identity; privateKey: CryptoKey; publicKey: Bytes };

/** The configured key and the name it signs for. Null when the deployment is incomplete. */
export function signer(env: Env): Signer | null {
  const publicKey = decode(env.SIGNING_PUBLIC_KEY);
  const identity = { name: env.SIGNER_NAME ?? "", email: env.SIGNER_EMAIL ?? "" };
  const privateKey = env.SIGNING_KEY;
  return privateKey && publicKey?.length === 32 && validIdentity(identity) ? { identity, privateKey, publicKey } : null;
}

export function requireSigner(env: Env): Signer {
  const found = signer(env);
  if (!found) throw new Refused(503, "not_configured");
  return found;
}
