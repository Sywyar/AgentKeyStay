// How often strangers may write. Computers with a token and signed-in browsers are not counted.
// The count is in the database because Cloudflare's own rate limits count each connection apart.
import { encode, now } from "../core/encoding.ts";
import { Refused } from "../core/errors.ts";
import { keyed } from "../core/records.ts";
import { LIMITS, type Env } from "../core/types.ts";

/** One IPv6 connection usually has a whole /64 network, so its addresses count together. */
export const network = (address: string) => (address.includes(":") ? address.split("::")[0]!.split(":").slice(0, 4).join(":") : address);

/** False once the limit is reached. Then nothing is written, so this cannot use up what the database allows in a day. */
async function count(env: Env, key: string, limit: number, amount = 1): Promise<boolean> {
  const counted = await env.DB.prepare(
    `INSERT INTO attempts (key, count, ends_at) VALUES (?1, ?2, ?3 + 60)
     ON CONFLICT (key) DO UPDATE SET
       count = iif(ends_at > ?3, count + ?2, ?2),
       ends_at = iif(ends_at > ?3, ends_at, ?3 + 60)
     WHERE ends_at <= ?3 OR count + ?2 <= ?4
     RETURNING count`,
  ).bind(key, amount, now(), limit).first();
  return counted !== null;
}

function demand(allowed: boolean): void {
  if (!allowed) throw new Refused(429, "too_many_attempts");
}

/** For everything that a sender without a token or session can store or start. The address itself is not stored. */
export async function countVisitor(env: Env, req: Request): Promise<void> {
  const address = network(req.headers.get("CF-Connecting-IP") ?? "");
  demand(await count(env, encode(await keyed(env, "agentkeystay/visitor/v1:" + address)), LIMITS.attempts));
}

/**
 * For all requests from environments that are not paired, by the number of repositories. Each one costs up to
 * four calls to GitHub. GitHub allows 5000 an hour, and paired computers need them as well.
 */
export async function countRequest(env: Env, { targets }: Record<string, unknown>): Promise<void> {
  const amount = Array.isArray(targets) ? Math.min(Math.max(targets.length, 1), LIMITS.targets) : 1;
  demand(await count(env, "requests", LIMITS.unpairedTargets, amount));
}

/** Whether a stranger's request may still notify the owner in this minute. */
export const countNotice = (env: Env): Promise<boolean> => count(env, "notices", LIMITS.unpairedNotices);
