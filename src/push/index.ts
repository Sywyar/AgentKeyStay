import { digest, now, utf8 } from "../core/encoding.ts";
import type { Env, Notifier, SendResult } from "../core/types.ts";
import { encrypt } from "./encrypt.ts";
import { message, timeToLive } from "./message.ts";
import { authorization, loadKey } from "./vapid.ts";

export { validSubscription } from "./subscription.ts";

const TIMEOUT = 8000;

/** Uncompressed P-256 point in base64url for PushManager.subscribe, null when notifications are off. */
export async function vapidPublicKey(env: Env): Promise<string | null> {
  return (await loadKey(env))?.publicKey ?? null;
}

function outcome(status: number): SendResult["outcome"] {
  if (status === 200 || status === 201 || status === 202) return "sent";
  return status === 404 || status === 410 ? "gone" : "failed";
}

/** Status 0 means that no answer was received or nothing was sent. */
export function createNotifier(env: Env, options: { fetch?: typeof fetch } = {}): Notifier {
  const send = options.fetch ?? fetch;
  return {
    async send(notice, subscriptions) {
      const key = await loadKey(env);
      const ttl = timeToLive(notice, now());
      return Promise.all(
        subscriptions.map(async (subscription): Promise<SendResult> => {
          const { id, endpoint, language } = subscription;
          try {
            if (!key || ttl <= 0) return { id, outcome: "failed", status: 0 };
            const { tag, json } = message(notice, language, env.ORIGIN);
            // Hashed because the push service can read this header and the tag contains the request ID.
            const topic = (await digest(tag)).slice(0, 32);
            const response = await send(endpoint, {
              method: "POST",
              headers: {
                Authorization: await authorization(key, new URL(endpoint).origin, env.ORIGIN),
                "Content-Encoding": "aes128gcm",
                "Content-Type": "application/octet-stream",
                TTL: String(ttl),
                Topic: topic,
                Urgency: "high",
              },
              body: await encrypt(utf8(json), subscription),
              redirect: "manual",
              signal: AbortSignal.timeout(TIMEOUT),
            });
            await response.body?.cancel().catch(() => {});
            return { id, outcome: outcome(response.status), status: response.status };
          } catch {
            return { id, outcome: "failed", status: 0 };
          }
        }),
      );
    },
  };
}
