import { digest, encode, now, random, randomId } from "./encoding.ts";
import { commit, find, insert, read, remove } from "./records.ts";
import { LIMITS, type Env, type Passkey } from "./types.ts";

type Session = { passkeyId: string; createdAt: number };
export type NewSession = { token: string; expiresAt: number };

export async function newSession(env: Env, passkeyId: string) {
  const token = encode(random(32));
  const createdAt = now();
  const expiresAt = createdAt + LIMITS.sessionLifetime;
  const value: Session = { passkeyId, createdAt };
  const session: NewSession = { token, expiresAt };
  return { session, changes: await insert(env, "session", randomId(), value, { lookup: await digest(token), expiresAt }) };
}

/** A session ends with its time or with the passkey that started it. */
export async function findSession(env: Env, token: string | null): Promise<{ id: string; expiresAt: number } | null> {
  const session = token && (await find<Session>(env, "session", await digest(token)));
  if (!session || !session.expiresAt || session.expiresAt <= now()) return null;
  if (!(await read<Passkey>(env, "passkey", session.value.passkeyId))) return null;
  return { id: session.id, expiresAt: session.expiresAt };
}

export async function endSession(env: Env, id: string): Promise<void> {
  const session = await read<Session>(env, "session", id);
  if (session) await commit(env, [remove(env, session)]);
}
