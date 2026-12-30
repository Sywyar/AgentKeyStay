import { now } from "./encoding.ts";
import { Refused } from "./errors.ts";
import { event } from "./events.ts";
import { commit, open, read, retry, store, type Sealed } from "./records.ts";
import type { Env, Settings } from "./types.ts";

export const switchedOff = (env: Env) => env.SIGNING?.trim().toLowerCase() === "off";

/**
 * Setup stores this record. If it is missing or invalid later, signing counts as paused,
 * so that deleting or editing the row cannot undo a pause.
 */
export async function loadSettings(env: Env): Promise<Settings> {
  const settings = await read<Settings>(env, "settings", "main");
  return settings?.value ?? { id: "main", paused: true };
}

/** Refuses while signing is off or paused. Commit with `unchanged(result)` to exclude a pause in between. */
export async function requireSigning(env: Env): Promise<Sealed<Settings>> {
  if (switchedOff(env)) throw new Refused(403, "signing_off");
  const settings = await read<Settings>(env, "settings", "main");
  if (!settings || settings.value.paused) throw new Refused(403, "signing_paused");
  return settings;
}

export async function setPaused(env: Env, paused: boolean): Promise<void> {
  await retry(async () => {
    const found = await open<Settings>(env, "settings", "main");
    if (found && "value" in found && found.value.paused === paused) return true;
    const value: Settings = paused ? { id: "main", paused, pausedAt: now() } : { id: "main", paused };
    const changes = [store(env, "settings", "main", found, value), event(env, paused ? "signing.paused" : "signing.resumed", {})];
    return (await commit(env, changes)) || null;
  });
}
