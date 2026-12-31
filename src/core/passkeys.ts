import { verifyRegistration } from "../webauthn/index.ts";
import { digest, encode, equal, isDigest, now, plainText, random, randomId } from "./encoding.ts";
import { Refused } from "./errors.ts";
import { event } from "./events.ts";
import { commit, failIf, insert, list, open, read, remove, store, type Broken, type Sealed } from "./records.ts";
import { newSession, SIGNED_OUT, type NewSession } from "./sessions.ts";
import { LIMITS, type Env, type Passkey, type Settings } from "./types.ts";

/** Stored next to intents: both are a challenge that waits for one answer. */
type StoredRegistration = {
  type: "registration";
  challenge: string;
  /** Digest of the setup code that allowed this, or the session and name that the owner confirmed. */
  setup: string | null;
  sessionId: string | null;
  name: string;
};

/** Remembers which setup code was used. It stays when passkeys are deleted, so the code works only once. */
type SetupMarker = { digest: string };
type FoundMarker = Sealed<SetupMarker> | Broken | null;

const openMarker = (env: Env): Promise<FoundMarker> => open<SetupMarker>(env, "settings", "setup");
const used = (env: Env, marker: FoundMarker) =>
  marker !== null && (!("value" in marker) || !env.SETUP_DIGEST || marker.value.digest === env.SETUP_DIGEST);

/** The origin that passkeys are bound to. Its host name is the RP ID. */
export const siteOrigin = (env: Env) => new URL(env.ORIGIN).origin;

/** True until the first passkey is registered, also when the setup code has expired. */
export async function needsSetup(env: Env): Promise<boolean> {
  return !used(env, await openMarker(env)) && (await list(env, "passkey")).length === 0;
}

async function requireSetup(env: Env): Promise<{ code: string; marker: FoundMarker }> {
  const marker = await openMarker(env);
  const open = isDigest(env.SETUP_DIGEST) && now() < Number(env.SETUP_EXPIRES) && !used(env, marker);
  if (!open) throw new Refused(403, "setup_closed");
  return { code: env.SETUP_DIGEST!, marker };
}

export async function startSetup(env: Env, code: unknown) {
  const setup = await requireSetup(env);
  if (typeof code !== "string" || !equal(await digest(code), setup.code)) throw new Refused(403, "invalid_setup_code");
  return startRegistration(env, { setup: setup.code, sessionId: null, name: "" });
}

export async function startRegistration(env: Env, by: Pick<StoredRegistration, "setup" | "sessionId" | "name">) {
  const registrationId = randomId();
  const challenge = encode(random(32));
  const value: StoredRegistration = { type: "registration", challenge, ...by };
  await commit(env, [insert(env, "intent", registrationId, value, { expiresAt: now() + LIMITS.intentLifetime })]);
  return { registrationId, publicKey: await registrationOptions(env, challenge) };
}

/** What a browser needs to make a passkey. */
export async function registrationOptions(env: Env, challenge: string) {
  return {
    rp: { id: new URL(siteOrigin(env)).hostname, name: "AgentKeyStay" },
    // A new one each time. A password manager keeps one passkey for each user ID and syncs it, so a passkey made on
    // another device would replace the one that has to confirm it. The page puts in the name of the device.
    user: { id: randomId(), name: "Owner", displayName: "Owner" },
    challenge,
    pubKeyCredParams: [-7, -8, -257].map((alg) => ({ type: "public-key", alg })),
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
    attestation: "none",
    excludeCredentials: (await list<Passkey>(env, "passkey")).map(({ id }) => ({ type: "public-key", id })),
    timeout: LIMITS.intentLifetime * 1000,
  };
}

/** Stores a new passkey. The one from setup also starts a session. */
export async function finishRegistration(
  env: Env, input: Record<string, unknown>, sessionId: string | null,
): Promise<{ session?: NewSession }> {
  const id = typeof input.registrationId === "string" ? input.registrationId : "";
  const stored = await read<StoredRegistration>(env, "intent", id);
  if (stored?.value.type !== "registration") throw new Refused(404, "intent_not_found");
  if (stored.expiresAt! <= now()) throw new Refused(410, "intent_expired");
  const setup = stored.value.setup === null ? null : await requireSetup(env);
  if (setup ? setup.code !== stored.value.setup : stored.value.sessionId !== sessionId) {
    throw setup ? new Refused(403, "setup_closed") : new Refused(401, "no_session");
  }

  const key = await verifyRegistration(input, { origin: siteOrigin(env), challenge: stored.value.challenge });
  const name = stored.value.name || plainText(input.name, 60) || "Passkey";
  const passkey: Passkey = { ...key, name, createdAt: now(), lastUsedAt: now() };
  const changes = [remove(env, stored), insert(env, "passkey", key.id, passkey), event(env, "passkey.added", { name })];
  let session: NewSession | undefined;
  if (setup) {
    const started = await newSession(env, key.id);
    session = started.session;
    const marker: SetupMarker = { digest: setup.code };
    changes.push(started.changes, store(env, "settings", "setup", setup.marker, marker));
    const settings: Settings = { id: "main", paused: false };
    if (!(await open(env, "settings", "main"))) changes.push(insert(env, "settings", "main", settings));
  } else {
    // The owner may be removing the passkey behind this session at this very moment.
    changes.push(failIf(env, SIGNED_OUT, sessionId));
  }
  if (!(await commit(env, changes))) throw new Refused(409, "conflict");
  return session ? { session } : {};
}
