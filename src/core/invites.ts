// Adding a device that has no passkey here yet. A signed-in page shows a link, the new device makes a passkey of its
// own, and the owner confirms it with one that is already known. Until then the new one cannot do anything.
import { verifyRegistration } from "../webauthn/index.ts";
import { encode, equal, now, plainText, random, randomCode, randomId, digest, tokenDigest } from "./encoding.ts";
import { Refused } from "./errors.ts";
import { event } from "./events.ts";
import { freeName, registrationOptions, siteOrigin } from "./passkeys.ts";
import { commit, failIf, find, insert, list, read, remove, retry, update, type Sealed } from "./records.ts";
import { newSession, SIGNED_OUT, type NewSession } from "./sessions.ts";
import { LIMITS, type Env, type Passkey } from "./types.ts";

export type Invite = {
  /** Who shows the link. Only this session can confirm. */
  sessionId: string;
  status: "open" | "waiting" | "added";
  /** What the owner has typed next to the link. */
  name?: string;
  /** What the new device has sent. A link takes one answer, so none of this changes once it is there. */
  passkey?: Passkey;
  /** What the new device says it is, such as Chrome on Windows. */
  device?: string;
  code?: string;
  /** Signs the new device in after the owner has confirmed. */
  tokenDigest?: string;
};

type StoredAnswer = { type: "invitation"; challenge: string; inviteId: string; name: string; device: string };

const live = <T>(record: Sealed<T> | null) => (record && record.expiresAt! > now() ? record : null);
const closed = () => new Refused(403, "invite_closed");

/** Replaces an earlier link, so that at most one can be used at any time. */
export async function createInvite(env: Env, sessionId: string): Promise<{ id: string; link: string; expiresAt: number }> {
  const id = randomId();
  const code = randomId();
  const expiresAt = now() + LIMITS.inviteLifetime;
  const invite: Invite = { sessionId, status: "open" };
  await retry(async () => {
    const earlier = await list<Invite>(env, "invite");
    return (await commit(env, [...earlier.map((one) => remove(env, one)), insert(env, "invite", id, invite, { lookup: await digest(code), expiresAt })])) || null;
  });
  // Behind the # the code stays out of requests and logs.
  return { id, link: `${siteOrigin(env)}/device#${code}`, expiresAt };
}

/** For the session that shows the link. */
export async function findInvite(env: Env, id: string, sessionId: string | null): Promise<Sealed<Invite>> {
  const invite = live(await read<Invite>(env, "invite", id));
  if (!invite || invite.value.sessionId !== sessionId) throw new Refused(404, "not_found");
  return invite;
}

export async function cancelInvite(env: Env, id: string, sessionId: string): Promise<void> {
  // Once confirmed, the record only helps the new device to sign in.
  const invite = await findInvite(env, id, sessionId);
  if (invite.value.status !== "added" && !(await commit(env, [remove(env, invite)]))) throw new Refused(409, "conflict");
}

/** Before the new device has answered. Later on, the name comes with the confirmation. */
export async function nameInvite(env: Env, id: string, sessionId: string, wish: unknown): Promise<void> {
  const name = plainText(wish, 60);
  await retry(async () => {
    const invite = await findInvite(env, id, sessionId);
    if (invite.value.status !== "open") return true;
    return (await commit(env, [update(env, invite, { ...invite.value, name } satisfies Invite)])) || null;
  });
}

export async function startAnswer(env: Env, { code, name }: Record<string, unknown>) {
  const invite = typeof code === "string" ? live(await find<Invite>(env, "invite", await digest(code))) : null;
  if (invite?.value.status !== "open") throw closed();
  const registrationId = randomId();
  const device = plainText(name, 60);
  const publicKey = await registrationOptions(env, invite.value.name || device);
  const value: StoredAnswer = { type: "invitation", challenge: publicKey.challenge, inviteId: invite.id, name: publicKey.user.name, device };
  await commit(env, [insert(env, "intent", registrationId, value, { expiresAt: now() + LIMITS.intentLifetime })]);
  return { registrationId, publicKey };
}

/** Keeps the new passkey aside. The code goes to both devices, and the token stays on the new one. */
export async function finishAnswer(env: Env, input: Record<string, unknown>): Promise<{ id: string; code: string; token: string; expiresAt: number }> {
  const stored = await read<StoredAnswer>(env, "intent", typeof input.registrationId === "string" ? input.registrationId : "");
  if (stored?.value.type !== "invitation") throw new Refused(404, "intent_not_found");
  if (stored.expiresAt! <= now()) throw new Refused(410, "intent_expired");
  const { challenge, inviteId, name, device } = stored.value;
  const load = async () => {
    const invite = live(await read<Invite>(env, "invite", inviteId));
    if (invite?.value.status !== "open") throw closed();
    return invite;
  };
  await load();
  const key = await verifyRegistration(input, { origin: siteOrigin(env), challenge });
  const passkey: Passkey = { ...key, name, createdAt: now(), lastUsedAt: now() };
  const code = randomCode();
  const token = "aks_" + encode(random(32));
  const answer = { status: "waiting", passkey, device, code, tokenDigest: (await tokenDigest(token))! } satisfies Partial<Invite>;
  // The owner may be typing a name at this very moment.
  return retry(async () => {
    const invite = await load();
    const done = await commit(env, [remove(env, stored), update(env, invite, { ...invite.value, ...answer } satisfies Invite)]);
    return done ? { id: invite.id, code, token, expiresAt: invite.expiresAt! } : null;
  });
}

/** What the owner confirms: exactly this passkey, with the code that both devices show. */
export function answerOf({ value }: Sealed<Invite>): { passkey: Passkey; code: string } {
  if (value.status !== "waiting") throw new Refused(409, "not_pending");
  return { passkey: value.passkey!, code: value.code! };
}

export async function acceptInvite(env: Env, invite: Sealed<Invite>, wish: string): Promise<void> {
  const { passkey } = answerOf(invite);
  const name = freeName(wish || passkey.name, await list<Passkey>(env, "passkey"));
  const done = await commit(env, [
    update(env, invite, { ...invite.value, status: "added" } satisfies Invite),
    insert(env, "passkey", passkey.id, { ...passkey, name, createdAt: now(), lastUsedAt: now() } satisfies Passkey),
    event(env, "passkey.added", { name }),
    // The passkey behind this session may be removed at this very moment.
    failIf(env, SIGNED_OUT, invite.value.sessionId),
  ]);
  if (!done) throw new Refused(409, "conflict");
}

/** For the new device, with the token that only it has. */
export async function ownInvite(env: Env, id: string, token: string | null): Promise<Sealed<Invite>> {
  const invite = live(await read<Invite>(env, "invite", id));
  const given = await tokenDigest(token);
  if (!given || !invite?.value.tokenDigest || !equal(given, invite.value.tokenDigest)) throw new Refused(404, "not_found");
  return invite;
}

/** Signs the new device in, once. */
export async function enterWithInvite(env: Env, id: string, token: unknown): Promise<NewSession> {
  const invite = await ownInvite(env, id, typeof token === "string" ? token : null);
  if (invite.value.status !== "added") throw new Refused(409, "not_pending");
  const { session, changes } = await newSession(env, invite.value.passkey!.id);
  if (!(await commit(env, [remove(env, invite), changes]))) throw new Refused(409, "conflict");
  return session;
}
