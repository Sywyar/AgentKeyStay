// Shows notifications. There is no fetch handler and no cache on purpose: an approval page must
// always come from the server.

const chinese = /^zh\b/i.test(self.navigator.language);
const LANG = chinese ? "zh-CN" : "en";
const GENERIC = chinese
  ? { title: "有一个提醒", body: "打开管理页查看。" }
  : { title: "Something needs your attention", body: "Open the management page to check." };
const STOPPED = chinese
  ? { title: "这个浏览器的通知已停止", body: "打开管理页可以重新开启。" }
  : { title: "Notifications stopped in this browser", body: "Open the management page to turn them on again." };

/** An absolute address on this site, or the management page. */
function local(address) {
  try {
    const { href } = new URL(address);
    if (href.startsWith(self.location.origin + "/")) return href;
  } catch {}
  return self.location.origin + "/manage";
}

function show({ title, body, lang = LANG, tag, navigate }) {
  return self.registration.showNotification(title, {
    body,
    lang,
    dir: "ltr",
    tag,
    renotify: true,
    data: { navigate: local(navigate) },
  });
}

/** Browsers withdraw the subscription when a push shows nothing, so there is always a text. */
function read(data) {
  const fallback = { ...GENERIC, tag: "generic" };
  try {
    const { web_push, notification } = data.json();
    const { title, body, lang, tag, navigate } = notification;
    const complete = [title, body, lang, tag, navigate].every((value) => typeof value === "string" && value);
    return web_push === 8030 && complete ? { title, body, lang, tag, navigate } : fallback;
  } catch {
    return fallback;
  }
}

async function open(address) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const shown = windows.find(({ url }) => url.split(/[?#]/)[0] === address);
  // Other windows are left alone: one of them may be in the middle of an approval.
  return shown ? shown.focus() : self.clients.openWindow(address);
}

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("push", (event) => event.waitUntil(show(read(event.data))));

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(local(event.notification.data?.navigate)));
});

// Adding a subscription needs a signed-in owner, so a replacement cannot be registered from here. It is
// dropped, which makes the management page show "off", and the owner is told.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const subscription = await self.registration.pushManager.getSubscription().catch(() => null);
      await subscription?.unsubscribe().catch(() => {});
      await show({ ...STOPPED, tag: "stopped" });
    })(),
  );
});
