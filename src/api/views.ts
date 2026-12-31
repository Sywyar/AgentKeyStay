import { now } from "../core/encoding.ts";
import { lastLogged, latestEvents } from "../core/events.ts";
import { activeGrants, whyEnded } from "../core/grants.ts";
import { statusOf } from "../core/pairings.ts";
import { list, read, type Kind } from "../core/records.ts";
import { loadRules } from "../core/rules.ts";
import { findSession } from "../core/sessions.ts";
import { loadSettings } from "../core/settings.ts";
import { LIMITS } from "../core/types.ts";
import type { AccessRequest, Device, Env, Grant, Pairing, Passkey, PushSubscriptionRecord } from "../core/types.ts";
import { sessionToken } from "./http.ts";

export { needsSetup } from "../core/passkeys.ts";

const DAY = 86400;

/** The status is computed. Decided and expired ones stay readable for a day after their time. */
async function load<T extends AccessRequest | Pairing>(env: Env, kind: Kind, id: string): Promise<T | null> {
  const value = (await read<T>(env, kind, id))?.value;
  return value && value.expiresAt + DAY > now() ? { ...value, status: statusOf(value) } : null;
}

export const loadRequest = (env: Env, id: string) => load<AccessRequest>(env, "request", id);
export const loadPairing = (env: Env, id: string) => load<Pairing>(env, "pairing", id);

/** What became of an approved request. Its grant has the same id. */
export async function loadOutcome(env: Env, id: string): Promise<{ live: boolean; signed: number }> {
  const grant = (await read<Grant>(env, "grant", id))?.value;
  return { live: !!grant && !(await whyEnded(env, grant)), signed: grant?.signed ?? 0 };
}

/** A paired computer has the id of its pairing. */
export const isPaired = async (env: Env, id: string) => (await read<Device>(env, "device", id)) !== null;

export const loadSession = (env: Env, req: Request) => findSession(env, sessionToken(env, req));

const values = async <T extends { createdAt?: number }>(env: Env, kind: Kind): Promise<T[]> =>
  (await list<T>(env, kind)).map(({ value }) => value).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));

/** Until the first signature. The log forgets after a while, so a service that is older than its log does not count as new. */
async function hasNeverSigned(env: Env, known: { createdAt: number }[]): Promise<boolean> {
  const start = now() - LIMITS.logRetention;
  return known.every(({ createdAt }) => createdAt > start) && (await lastLogged(env, "commit.signed")) === null;
}

export async function loadDashboard(env: Env) {
  const [settings, grants, requests, devices, passkeys, { rules }, push] = await Promise.all([
    loadSettings(env),
    activeGrants(env),
    values<AccessRequest>(env, "request"),
    values<Device>(env, "device"),
    values<Passkey>(env, "passkey"),
    loadRules(env),
    values<PushSubscriptionRecord>(env, "push"),
  ]);
  const paired = new Set(devices.map(({ id }) => id));
  const pending = requests.filter((r) => statusOf(r) === "pending" && (!r.deviceId || paired.has(r.deviceId)));
  // Read last, so that an invalid record found above is already in the log.
  const [events, isNew] = await Promise.all([latestEvents(env, 50), hasNeverSigned(env, [...devices, ...passkeys])]);
  return { settings, grants, pending, devices, passkeys, rules, push, events, isNew };
}
