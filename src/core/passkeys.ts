import { verifyRegistration } from "../webauthn/index.ts";
import { digest, encode, equal, isDigest, now, plainText, random, randomId } from "./encoding.ts";
import { Refused } from "./errors.ts";
import { event } from "./events.ts";
import { commit, failIf, insert, list, open, read, remove, retry, store, update, type Broken, type Sealed } from "./records.ts";
import { newSession, SIGNED_OUT, type NewSession } from "./sessions.ts";
import { LIMITS, type Env, type Passkey, type Settings } from "./types.ts";

/** Stored next to intents: both are a challenge that waits for one answer. */
type StoredRegistration = {
  type: "registration";
  challenge: string;
  /** Digest of the setup code that allowed this, or the session in which the owner confirmed it. */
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

export async function startSetup(env: Env, code: unknown, name: unknown) {
  const setup = await requireSetup(env);
  if (typeof code !== "string" || !equal(await digest(code), setup.code)) throw new Refused(403, "invalid_setup_code");
  return startRegistration(env, { setup: setup.code, sessionId: null, name: plainText(name, 60) });
}

export async function startRegistration(env: Env, by: Pick<StoredRegistration, "setup" | "sessionId" | "name">) {
  const registrationId = randomId();
  const publicKey = await registrationOptions(env, by.name);
  const value: StoredRegistration = { type: "registration", ...by, challenge: publicKey.challenge, name: publicKey.user.name };
  await commit(env, [insert(env, "intent", registrationId, value, { expiresAt: now() + LIMITS.intentLifetime })]);
  return { registrationId, publicKey };
}

/** Two devices of the same kind would look the same in the list, so a name that is taken gets a number. */
export function freeName(wish: string, others: Sealed<Passkey>[]): string {
  const taken = new Set(others.map(({ value }) => value.name.toLowerCase()));
  for (let n = 1; ; n++) {
    const end = n === 1 ? "" : ` ${n}`;
    const name = plainText(wish || "Passkey", 60 - end.length) + end;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

/** What a browser needs to make a passkey. The password manager shows it under the same name as the settings do. */
export async function registrationOptions(env: Env, wish: string) {
  const passkeys = await list<Passkey>(env, "passkey");
  const name = freeName(wish, passkeys);
  return {
    rp: { id: new URL(siteOrigin(env)).hostname, name: "AgentKeyStay" },
    // A new ID each time. A password manager keeps one passkey for each user ID and syncs it, so a passkey made on
    // another device would replace the one that has to confirm it.
    user: { id: randomId(), name, displayName: name },
    challenge: encode(random(32)),
    pubKeyCredParams: [-7, -8, -257].map((alg) => ({ type: "public-key", alg })),
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
    attestation: "none",
    excludeCredentials: passkeys.map(({ id }) => ({ type: "public-key", id })),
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
  const { name } = stored.value;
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

/** Only changes what the lists show. The password manager keeps the name from the start. */
export async function renamePasskey(env: Env, id: unknown, wish: unknown): Promise<void> {
  if (!plainText(wish, 60)) throw new Refused(400, "invalid_input");
  await retry(async () => {
    const all = await list<Passkey>(env, "passkey");
    const passkey = all.find((one) => one.id === id);
    if (!passkey) throw new Refused(404, "not_found");
    const before = passkey.value.name;
    const name = freeName(plainText(wish, 60), all.filter((one) => one !== passkey));
    if (name === before) return true;
    return (await commit(env, [update(env, passkey, { ...passkey.value, name }), event(env, "passkey.renamed", { name: `${before} → ${name}` })])) || null;
  });
}
