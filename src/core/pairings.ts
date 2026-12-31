import { isDigest, now, plainText, randomCode, randomId, tokenDigest } from "./encoding.ts";
import { Refused } from "./errors.ts";
import { event } from "./events.ts";
import { commit, failIf, find, insert, list, read, remove, retry, unchanged, update, type Kind, type Sealed } from "./records.ts";
import { requireSigning } from "./settings.ts";
import { LIMITS, type Device, type Env, type Grant, type Pairing, type RequestStatus } from "./types.ts";

type Waiting = { status: RequestStatus; expiresAt: number };

/** A pending request or pairing past its time reads as expired. */
export const statusOf = (value: Waiting): RequestStatus =>
  value.status === "pending" && value.expiresAt <= now() ? "expired" : value.status;

export function requirePending(value: Waiting): void {
  if (statusOf(value) !== "pending") throw new Refused(409, "not_pending");
}

// Reading the stored text is enough for counting. A forged row can only block, never allow. Those that were
// decided count as well, up to twice as many: anyone can reject what they asked for themselves, and ask again.
const crowded = `(SELECT count(*) FILTER (WHERE json_extract(body, '$.status') = 'pending') >= ?3 OR count(*) >= 2 * ?3 FROM records
  WHERE kind = ?1 AND expires_at > ?2 AND CASE WHEN json_valid(body) THEN json_extract(body, '$.deviceId') IS NULL END)`;

/** Limits what environments that are not paired can leave waiting. Checked early, and again when storing. */
export async function requireRoom(env: Env, kind: Kind): Promise<void> {
  const row = await env.DB.prepare(`SELECT ${crowded} AS full`).bind(kind, now(), LIMITS.pendingUnpaired).first<{ full: number }>();
  if (row?.full) throw new Refused(429, "too_many_pending");
}

export const roomFor = (env: Env, kind: Kind) => failIf(env, crowded, kind, now(), LIMITS.pendingUnpaired);

export async function createPairing(env: Env, input: Record<string, unknown>): Promise<Pairing> {
  if (!isDigest(input.tokenDigest)) throw new Refused(400, "invalid_token_digest");
  await requireRoom(env, "pairing");
  const at = now();
  const pairing: Pairing = {
    id: randomId(),
    name: plainText(input.name, 60),
    system: plainText(input.system, 60),
    code: randomCode(),
    tokenDigest: input.tokenDigest,
    status: "pending",
    createdAt: at,
    expiresAt: at + LIMITS.requestLifetime,
  };
  const { id, tokenDigest: lookup, expiresAt } = pairing;
  if (await commit(env, [roomFor(env, "pairing"), insert(env, "pairing", id, pairing, { lookup, expiresAt })])) return pairing;
  // The answer to the first try got lost, see createRequest.
  const earlier = (await find<Pairing>(env, "pairing", lookup))?.value;
  if (earlier && earlier.expiresAt > now() && earlier.name === pairing.name && earlier.system === pairing.system) return earlier;
  await requireRoom(env, "pairing");
  throw new Refused(409, "token_reused");
}

export async function rejectPairing(env: Env, id: string): Promise<void> {
  const pairing = await read<Pairing>(env, "pairing", id);
  if (!pairing) throw new Refused(404, "not_found");
  requirePending(pairing.value);
  if (!(await commit(env, [update(env, pairing, { ...pairing.value, status: "rejected" })]))) throw new Refused(409, "conflict");
}

/** The device takes over the pairing's id and token. */
export async function approvePairing(env: Env, pairing: Sealed<Pairing>, name: string): Promise<Device> {
  const settings = await requireSigning(env);
  requirePending(pairing.value);
  const { id, system, tokenDigest: lookup } = pairing.value;
  const device: Device = { id, name, system, tokenDigest: lookup, createdAt: now(), lastUsedAt: now() };
  const done = await commit(env, [
    unchanged(env, settings),
    update(env, pairing, { ...pairing.value, status: "approved" }),
    insert(env, "device", id, device, { lookup }),
    event(env, "device.added", { name, system }),
  ]);
  if (!done) throw new Refused(409, "conflict");
  return device;
}

export async function authenticateDevice(env: Env, token: string): Promise<Device> {
  const lookup = await tokenDigest(token);
  const device = lookup && (await find<Device>(env, "device", lookup));
  if (!device) throw new Refused(401, "unknown_device");
  const value = { ...device.value, lastUsedAt: now() };
  // Display only: once a minute is enough, and losing a race does not matter.
  if (value.lastUsedAt - device.value.lastUsedAt >= 60) await commit(env, [update(env, device, value)]);
  return value;
}

/** Grants of a device are only valid while it exists. Ending them as well keeps the records honest. */
export async function removeDevice(env: Env, id: string): Promise<void> {
  await retry(async () => {
    const device = await read<Device>(env, "device", id);
    if (!device) throw new Refused(404, "not_found");
    return (await commit(env, [remove(env, device), event(env, "device.removed", { name: device.value.name })])) || null;
  });
  await retry(async () => {
    const grants = (await list<Grant>(env, "grant")).filter(({ value }) => value.deviceId === id && !value.endedAt);
    if (!grants.length) return true;
    return (await commit(env, grants.map((grant) => update(env, grant, { ...grant.value, endedAt: now() })))) || null;
  });
}
