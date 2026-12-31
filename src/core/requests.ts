import { canonical, isDigest, now, plainText, randomCode, randomId } from "./encoding.ts";
import { Refused } from "./errors.ts";
import { event } from "./events.ts";
import { subjectsOf, summary } from "./grants.ts";
import { authenticateDevice, requirePending, requireRoom, roomFor } from "./pairings.ts";
import { commit, find, insert, read, unchanged, update, type Sealed } from "./records.ts";
import { covering, decide, restrict } from "./rules.ts";
import { requireSigning } from "./settings.ts";
import { LIMITS, type AccessRequest, type Device, type Env, type Grant, type RequestKind } from "./types.ts";

const grantFor = (request: AccessRequest): Grant => {
  const { id, type, subject, others, deviceId, run, client, tokenDigest } = request;
  const createdAt = now();
  return { id, type, subject, ...(others && { others }), deviceId, ...(run && { run }), client, tokenDigest, signed: 0, createdAt, expiresAt: createdAt + request.duration };
};

const insertGrant = (env: Env, grant: Grant) =>
  insert(env, "grant", grant.id, grant, { lookup: grant.tokenDigest, expiresAt: grant.expiresAt });

function readDuration(value: unknown): number {
  if (value === undefined) return LIMITS.grantDefault;
  if (!Number.isInteger(value) || (value as number) < 60 || (value as number) > LIMITS.grantMax) throw new Refused(400, "invalid_duration");
  return value as number;
}

const question = (request: AccessRequest) => {
  const { type, deviceId, client, duration, reason } = request;
  const about = subjectsOf(request).map(({ repositoryId, branch, tag, app, permissions }) => [repositoryId, branch, tag ?? null, app?.digest ?? null, permissions]);
  return canonical([type, deviceId, client, duration, reason, about]);
};

/**
 * Checks a request, applies the rules and stores it. A rule may approve it at once.
 * When an answer got lost, the client sends the same request again and gets the first one back.
 */
export async function createRequest(
  env: Env, kinds: RequestKind[], input: Record<string, unknown>, deviceToken: string | null,
): Promise<{ request: AccessRequest; repeated: boolean }> {
  const kind = kinds.find(({ type }) => type === input.type);
  if (!kind) throw new Refused(400, "invalid_type");
  if (!isDigest(input.tokenDigest)) throw new Refused(400, "invalid_token_digest");
  const duration = readDuration(input.duration);
  const reason = plainText(input.reason, 500);
  const label = plainText(input.client, 60);
  const device = deviceToken === null ? null : await authenticateDevice(env, deviceToken);
  const settings = await requireSigning(env);
  const paired = device !== null || kind.run !== undefined;
  if (!paired) await requireRoom(env, "request");

  const asked = (await kind.resolve(input, env)).map((subject) => {
    const action = restrict(kind.action(subject), paired);
    return { subject, action, covered: covering(action, subject, paired) };
  });
  const mode = await decide(env, asked);
  // All of them need the same permissions, so only the default branch can make a difference.
  const { subject, action } = asked.find((one) => one.subject.defaultBranch) ?? asked[0]!;
  const others = asked.map((one) => one.subject).filter((one) => one !== subject);

  const at = now();
  const auto = mode === "auto";
  const request: AccessRequest = {
    id: randomId(),
    type: kind.type,
    action,
    subject,
    ...(others.length > 0 && { others }),
    duration,
    reason,
    deviceId: device?.id ?? null,
    ...(kind.run && { run: kind.run }),
    client: device?.name ?? label,
    code: randomCode(),
    tokenDigest: input.tokenDigest,
    status: auto ? "approved" : "pending",
    createdAt: at,
    expiresAt: at + LIMITS.requestLifetime,
    ...(auto && { decidedAt: at }),
  };
  const { id, tokenDigest: lookup, expiresAt } = request;
  const stored = await commit(env, [
    unchanged(env, settings),
    ...(paired ? [] : [roomFor(env, "request")]),
    insert(env, "request", id, request, { lookup, expiresAt }),
    ...(auto ? [insertGrant(env, grantFor(request)), event(env, "request.approved", { ...summary(request), action, auto })] : []),
  ]);
  if (stored) return { request, repeated: false };
  const earlier = (await find<AccessRequest>(env, "request", lookup))?.value;
  if (earlier && earlier.expiresAt > now() && question(earlier) === question(request)) return { request: earlier, repeated: true };
  await requireSigning(env);
  if (!paired) await requireRoom(env, "request");
  throw new Refused(409, "token_reused");
}

/** Refuses a request that can no longer be approved. */
export async function requireApprovable(env: Env, request: AccessRequest): Promise<void> {
  requirePending(request);
  if (request.deviceId && !(await read<Device>(env, "device", request.deviceId))) throw new Refused(409, "device_removed");
}

/** Approves exactly the record that was read. The caller has checked the owner's passkey. */
export async function approveRequest(env: Env, request: Sealed<AccessRequest>): Promise<Grant> {
  const settings = await requireSigning(env);
  await requireApprovable(env, request.value);
  const approved: AccessRequest = { ...request.value, status: "approved", decidedAt: now() };
  const grant = grantFor(approved);
  const done = await commit(env, [
    unchanged(env, settings),
    update(env, request, approved),
    insertGrant(env, grant),
    event(env, "request.approved", { ...summary(approved), action: approved.action, auto: false }),
  ]);
  if (!done) throw new Refused(409, "conflict");
  return grant;
}

export async function rejectRequest(env: Env, id: string): Promise<void> {
  const request = await read<AccessRequest>(env, "request", id);
  if (!request) throw new Refused(404, "not_found");
  requirePending(request.value);
  const rejected: AccessRequest = { ...request.value, status: "rejected", decidedAt: now() };
  const done = await commit(env, [update(env, request, rejected), event(env, "request.rejected", summary(rejected))]);
  if (!done) throw new Refused(409, "conflict");
}
