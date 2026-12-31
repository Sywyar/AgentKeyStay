import { now, tokenDigest } from "./encoding.ts";
import { Refused } from "./errors.ts";
import { event, listed } from "./events.ts";
import { statusOf } from "./pairings.ts";
import { commit, find, list, read, retry, unchanged, update, type Sealed, type Statements } from "./records.ts";
import { requireSigning } from "./settings.ts";
import type { AccessRequest, Device, Env, EventKind, Grant, Subject } from "./types.ts";

/** Everything that a request or grant is for. */
export const subjectsOf = ({ subject, others = [] }: Pick<Grant, "subject" | "others">) => [subject, ...others];

/** The client says where it is working. This stops a mix-up, not a client that lies. */
export const isIn = (subject: Subject, repository: unknown) => typeof repository === "string" && repository.toLowerCase() === subject.repository.toLowerCase();

/** The facts about a request or grant that the log shows. */
export function summary(one: Pick<Grant, "subject" | "others" | "client" | "deviceId" | "run">) {
  const all = subjectsOf(one);
  const names = (key: "repository" | "branch") => listed([...new Set(all.map((subject) => subject[key]))]);
  return { repository: names("repository"), branch: names("branch"), tag: one.subject.tag, app: one.subject.app?.id, version: one.subject.app?.version, client: one.client, ...(!one.deviceId && !one.run && { paired: false }) };
}

/** Null when the grant is live, otherwise why it is not. Does not look at the pause switch. */
export async function whyEnded(env: Env, grant: Grant): Promise<string | null> {
  if (grant.endedAt) return "grant_ended";
  if (grant.expiresAt <= now()) return "grant_expired";
  if (grant.deviceId && !(await read<Device>(env, "device", grant.deviceId))) return "device_removed";
  return null;
}

/**
 * Turns a request token into its live grant. Refuses every token that may not sign right now.
 * Pass the result to `recordSignature` after signing.
 */
export async function authenticateGrant(env: Env, token: string | null): Promise<Sealed<Grant>> {
  const lookup = await tokenDigest(token);
  if (!lookup) throw new Refused(401, "invalid_token");
  const grant = await find<Grant>(env, "grant", lookup);
  if (!grant) {
    const request = await find<AccessRequest>(env, "request", lookup);
    if (!request) throw new Refused(401, "invalid_token");
    const status = statusOf(request.value);
    throw new Refused(403, status === "approved" ? "grant_ended" : "request_" + status);
  }
  const reason = await whyEnded(env, grant.value);
  if (reason) throw new Refused(403, reason);
  await requireSigning(env);
  return grant;
}

type Detail = Record<string, string | number | boolean>;

/** Applies `changes` and logs them, but only while the grant is live and still the one that was read. */
async function use(env: Env, grant: Sealed<Grant>, kind: EventKind, detail: Detail, changes: (Statements | Promise<Statements>)[]): Promise<boolean> {
  const settings = await requireSigning(env);
  const reason = await whyEnded(env, grant.value);
  if (reason) throw new Refused(403, reason);
  return commit(env, [unchanged(env, settings), ...changes, event(env, kind, { ...summary(grant.value), ...detail })]);
}

/**
 * Counts and logs a signature, together with `changes`. Call it before returning the signature, and discard
 * the signature unless this returns true. False means that the grant changed since `authenticateGrant`.
 */
export const recordSignature = (
  env: Env, grant: Sealed<Grant>, kind: "commit.signed" | "tag.signed" | "package.signed", detail: Detail, changes: (Statements | Promise<Statements>)[] = [],
): Promise<boolean> => use(env, grant, kind, detail, [update(env, grant, { ...grant.value, signed: grant.value.signed + 1 }), ...changes]);

/** Logs what a grant was used for besides signing. The same rules as for `recordSignature` apply. */
export const recordUse = (env: Env, grant: Sealed<Grant>, kind: "token.issued" | "handoff.saved", detail: Detail, changes: Statements = []): Promise<boolean> =>
  use(env, grant, kind, detail, [unchanged(env, grant), changes]);

const end = async (env: Env, grant: Sealed<Grant>, kind: "grant.ended" | "grant.revoked") =>
  grant.value.endedAt !== undefined ||
  commit(env, [update(env, grant, { ...grant.value, endedAt: now() }), event(env, kind, summary(grant.value))]);

export async function revokeGrant(env: Env, id: string): Promise<void> {
  await retry(async () => {
    const grant = await read<Grant>(env, "grant", id);
    if (!grant) throw new Refused(404, "not_found");
    return (await end(env, grant, "grant.revoked")) || null;
  });
}

/** The client is done. A request that is still waiting is withdrawn, so that it cannot be approved later. */
export async function endGrant(env: Env, token: string | null): Promise<void> {
  const lookup = await tokenDigest(token);
  if (!lookup) throw new Refused(401, "invalid_token");
  await retry(async () => {
    const grant = await find<Grant>(env, "grant", lookup);
    if (grant) return (await end(env, grant, "grant.ended")) || null;
    const request = await find<AccessRequest>(env, "request", lookup);
    if (!request) throw new Refused(401, "invalid_token");
    if (request.value.status !== "pending") return true;
    const withdrawn: AccessRequest = { ...request.value, status: "rejected", decidedAt: now() };
    return (await commit(env, [update(env, request, withdrawn)])) || null;
  });
}

/** Grants that work now, except for a pause. */
export async function activeGrants(env: Env): Promise<Grant[]> {
  const [grants, devices] = await Promise.all([list<Grant>(env, "grant"), list<Device>(env, "device")]);
  const known = new Set(devices.map((device) => device.id));
  return grants.map((grant) => grant.value).filter((grant) => !grant.endedAt && (!grant.deviceId || known.has(grant.deviceId)));
}
