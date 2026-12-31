import { now } from "./encoding.ts";
import { LIMITS, type Env } from "./types.ts";

/** Expired requests, pairings and grants stay readable for a day. Run this on a schedule. */
export async function cleanup(env: Env): Promise<void> {
  const at = now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM records WHERE expires_at <= ?1 AND (kind IN ('intent', 'session', 'invite') OR expires_at <= ?1 - 86400)").bind(at),
    env.DB.prepare("DELETE FROM attempts WHERE ends_at <= ?").bind(at),
    env.DB.prepare("DELETE FROM events WHERE at <= ?").bind(at - LIMITS.logRetention),
  ]);
}
