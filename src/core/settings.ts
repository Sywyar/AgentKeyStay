import { now } from "./encoding.ts";
import { Refused } from "./errors.ts";
import { event } from "./events.ts";
import { commit, open, read, retry, store, update, type Sealed } from "./records.ts";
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
    const { pausedAt: _, ...kept } = found && "value" in found ? found.value : {} as Settings;
    const value: Settings = { ...kept, id: "main", paused, ...(paused && { pausedAt: now() }) };
    const changes = [store(env, "settings", "main", found, value), event(env, paused ? "signing.paused" : "signing.resumed", {})];
    return (await commit(env, changes)) || null;
  });
}

/** For settings that do not decide about access. */
export async function changeSettings(env: Env, change: (settings: Settings) => Partial<Settings>): Promise<void> {
  await retry(async () => {
    const settings = await read<Settings>(env, "settings", "main");
    // Writing a new record here could undo a pause.
    if (!settings) throw new Refused(409, "conflict");
    return (await commit(env, [update(env, settings, { ...settings.value, ...change(settings.value) })])) || null;
  });
}

export async function setNotifyUnpaired(env: Env, on: unknown): Promise<void> {
  if (typeof on !== "boolean") throw new Refused(400, "invalid_setting");
  await changeSettings(env, () => ({ notifyUnpaired: on }));
}
