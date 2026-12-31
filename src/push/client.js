// Turns notifications on and off in this browser. Used by the management page.

const SAVED_ID = "agentkeystay.push";
const SUBSCRIBE_TIMEOUT = 20_000;

const supported = () =>
  isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

// Only iPhone and iPad have navigator.standalone. It is false in a browser tab, where push is missing.
const inIosTab = () => navigator.standalone === false;

async function current() {
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** The ID that the server gave to this browser, null before that. */
export const ownId = () => localStorage.getItem(SAVED_ID);

/**
 * The browser does not notice when its subscription is removed on the server, for example from another
 * device. Pass the IDs the server still has to get "off" in that case.
 *
 * @param {string[]} [registered]
 * @returns {Promise<"unsupported" | "needs-home-screen" | "blocked" | "off" | "on">}
 */
export async function state(registered) {
  if (!supported()) return inIosTab() ? "needs-home-screen" : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  if (Notification.permission !== "granted") return "off";
  if (!(await current())) return "off";
  return registered && !registered.includes(ownId()) ? "off" : "on";
}

const post = (path, body) =>
  fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

function decode(key) {
  return Uint8Array.from(atob(key.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
}

function sameKey(subscription, key) {
  const used = subscription.options?.applicationServerKey;
  if (!used) return true; // not reported by this browser
  const bytes = new Uint8Array(used);
  return bytes.length === key.length && bytes.every((byte, i) => byte === key[i]);
}

/** Where Google services are blocked, Chrome may try for a very long time instead of failing. */
async function subscribe(registration, key) {
  const attempt = registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DOMException("No answer from the push service", "TimeoutError")), SUBSCRIBE_TIMEOUT);
  });
  try {
    return await Promise.race([attempt, timeout]);
  } catch (error) {
    // A late success must not leave a subscription that the server does not know.
    attempt.then((late) => late.unsubscribe()).catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

const failed = (reason, detail = {}) => ({ ok: false, reason, ...detail });

/**
 * Call it directly from a click: the permission prompt needs the click and is opened before any waiting.
 *
 * Reasons: "unsupported", "needs-home-screen", "denied" (blocked for this site), "dismissed" (prompt closed
 * without an answer), "push-unreachable" (the browser cannot reach its push service, for example Chrome where
 * Google services are blocked), "not-configured" (the server has no push key), "signed-out", "server".
 *
 * @param {{name: string, language: "zh" | "en"}} options
 * @returns {Promise<{ok: true, id?: string} | {ok: false, reason: string, status?: number}>}
 */
export async function enable({ name, language }) {
  if (!supported()) return failed(inIosTab() ? "needs-home-screen" : "unsupported");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return failed(permission === "denied" ? "denied" : "dismissed");

  let key;
  try {
    const response = await fetch("/api/push/key");
    if (!response.ok) return refused(response);
    key = decode((await response.json()).key);
  } catch {
    return failed("server");
  }

  let registration;
  try {
    await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
    registration = await navigator.serviceWorker.ready;
  } catch {
    return failed("server"); // /sw.js could not be loaded
  }

  let subscription;
  let added = false;
  try {
    subscription = await registration.pushManager.getSubscription();
    if (subscription && !sameKey(subscription, key)) {
      await subscription.unsubscribe();
      subscription = null;
    }
    if (!subscription) {
      subscription = await subscribe(registration, key);
      added = true;
    }
  } catch (error) {
    return failed(error?.name === "NotAllowedError" ? "denied" : "push-unreachable");
  }

  try {
    const { endpoint, keys } = subscription.toJSON();
    const response = await post("/api/push", { name, endpoint, keys, language });
    if (response.ok) {
      const { id } = await response.json();
      if (id) localStorage.setItem(SAVED_ID, id);
      return { ok: true, id };
    }
    if (added) await subscription.unsubscribe();
    return refused(response);
  } catch {
    if (added) await subscription.unsubscribe().catch(() => {});
    return failed("server");
  }
}

function refused({ status }) {
  if (status === 404) return failed("not-configured");
  return failed(status === 401 ? "signed-out" : "server", { status });
}

/**
 * Stops notifications in this browser. If the server cannot be told, it removes the subscription itself
 * the next time the push service reports it as gone.
 *
 * @returns {Promise<{ok: boolean}>}
 */
export async function disable() {
  try {
    const subscription = await current();
    if (subscription && !(await subscription.unsubscribe())) return { ok: false };
  } catch {
    return { ok: false };
  }
  const id = localStorage.getItem(SAVED_ID);
  if (id) {
    localStorage.removeItem(SAVED_ID);
    await post(`/api/push/${encodeURIComponent(id)}/remove`, {}).catch(() => {});
  }
  return { ok: true };
}
