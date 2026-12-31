import { now, plainText, randomId } from "../core/encoding.ts";
import { Refused } from "../core/errors.ts";
import { event, takeInvalid } from "../core/events.ts";
import { commit, insert, list, read, remove, retry, update, type Sealed } from "../core/records.ts";
import { loadSettings } from "../core/settings.ts";
import type { Env, Notice, Notifier, PushSubscriptionRecord as Subscription, SendResult } from "../core/types.ts";
import { validSubscription } from "../push/index.ts";
import { countNotice } from "./limits.ts";

const drop = (env: Env, subscription: Sealed<Subscription>) =>
  commit(env, [remove(env, subscription), event(env, "push.removed", { name: subscription.value.name })]);

async function deliver(env: Env, notifier: Notifier, notice: Notice, to: Sealed<Subscription>[]): Promise<SendResult[]> {
  if (!to.length) return [];
  const results = await notifier.send(notice, to.map(({ value }) => value));
  for (const { id, outcome } of results) {
    const subscription = to.find((s) => s.id === id);
    if (!subscription) continue;
    if (outcome === "gone") await drop(env, subscription);
    if (outcome === "sent") await commit(env, [update(env, subscription, { ...subscription.value, lastSentAt: now() })]);
  }
  return results;
}

/** Anyone who knows the address can cause this kind, so the owner has to want it, and it stays rare. */
const wanted = async (env: Env, { kind }: Notice) =>
  kind !== "unpaired" || ((await loadSettings(env)).notifyUnpaired === true && (await countNotice(env)));

/** Tells the owner in the background. A failure here never reaches the caller. */
export function notify(env: Env, ctx: ExecutionContext, notifier: Notifier, notice: Notice): void {
  const send = async () => {
    if (await wanted(env, notice)) await deliver(env, notifier, notice, await list<Subscription>(env, "push"));
  };
  ctx.waitUntil(send().catch(() => console.error("notification failed")));
}

/** Sends an alert when a stored record failed authentication since the last call. */
export function reportInvalid(env: Env, ctx: ExecutionContext, notifier: Notifier): void {
  if (takeInvalid()) notify(env, ctx, notifier, { kind: "alert", event: "record.invalid" });
}

export async function subscribe(env: Env, input: Record<string, unknown>): Promise<string> {
  const valid = validSubscription(input);
  if (!valid) throw new Refused(400, "invalid_subscription");
  const name = plainText(input.name, 60) || "Browser";
  const language = input.language === "zh" ? "zh" : "en";
  return retry(async () => {
    const known = (await list<Subscription>(env, "push")).find(({ value }) => value.endpoint === valid.endpoint);
    if (known) return (await commit(env, [update(env, known, { ...known.value, ...valid, name, language })])) ? known.id : null;
    const id = randomId();
    const value: Subscription = { id, name, ...valid, language, createdAt: now() };
    return (await commit(env, [insert(env, "push", id, value), event(env, "push.added", { name })])) ? id : null;
  });
}

export async function unsubscribe(env: Env, id: string): Promise<void> {
  await retry(async () => {
    const subscription = await read<Subscription>(env, "push", id);
    return !subscription || (await drop(env, subscription)) || null;
  });
}

/** The owner waits for this one, so its result is the answer. */
export async function sendTest(env: Env, notifier: Notifier, id: string): Promise<void> {
  const subscription = await read<Subscription>(env, "push", id);
  if (!subscription) throw new Refused(404, "not_found");
  const [result] = await deliver(env, notifier, { kind: "test" }, [subscription]);
  if (result?.outcome !== "sent") throw new Refused(502, result?.outcome === "gone" ? "push_gone" : "push_failed");
}
