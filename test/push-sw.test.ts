import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";

const source = await readFile("src/push/sw.js", "utf8");
const origin = "https://keys.example.com";

type Options = { body: string; lang: string; tag: string; renotify: boolean; data: { navigate: string } };
type Page = { url: string; focused?: boolean };

/** The part of a service worker's global scope that sw.js uses. */
function worker({ language = "en-US", pages = [] as Page[], subscribed = true } = {}) {
  const listeners = new Map<string, (event: object) => void>();
  const shown: { title: string; options: Options }[] = [];
  const opened: string[] = [];
  const state = { subscribed, activated: false };
  const self = {
    navigator: { language },
    location: new URL(origin + "/sw.js"),
    addEventListener: (type: string, listener: (event: object) => void) => listeners.set(type, listener),
    skipWaiting: async () => void (state.activated = true),
    registration: {
      showNotification: async (title: string, options: Options) => void shown.push({ title, options }),
      pushManager: {
        getSubscription: async () => (state.subscribed ? { unsubscribe: async () => !(state.subscribed = false) } : null),
      },
    },
    clients: {
      matchAll: async (query: object) => {
        assert.deepEqual({ ...query }, { type: "window", includeUncontrolled: true });
        return pages.map((page) => ({ url: page.url, focus: async () => void (page.focused = true) }));
      },
      openWindow: async (url: string) => void opened.push(url),
    },
  };
  runInContext(source, createContext({ self, URL }));
  async function fire(type: string, event: object = {}) {
    const waiting: Promise<unknown>[] = [];
    listeners.get(type)!({ ...event, waitUntil: (promise: Promise<unknown>) => waiting.push(promise) });
    await Promise.all(waiting);
  }
  const push = (text: string | null) => fire("push", { data: text === null ? null : { json: () => JSON.parse(text) } });
  async function click(data: unknown) {
    let closed = false;
    await fire("notificationclick", { notification: { data, close: () => (closed = true) } });
    assert.ok(closed);
  }
  return { listeners, shown, opened, state, fire, push, click };
}

const notification = {
  title: "有一个申请在等你",
  body: "打开查看详情，15 分钟内有效。",
  lang: "zh-CN",
  dir: "ltr",
  navigate: origin + "/r/abc",
  tag: "request-abc",
  renotify: true,
};
const text = (changes: object = {}, web_push: unknown = 8030) =>
  JSON.stringify({ web_push, notification: { ...notification, ...changes } });

test("shows the message as it was sent", async () => {
  const sw = worker();
  await sw.push(text());
  assert.equal(sw.shown.length, 1);
  const { title, options } = sw.shown[0]!;
  assert.equal(title, notification.title);
  assert.deepEqual(JSON.parse(JSON.stringify(options)), {
    body: notification.body,
    lang: "zh-CN",
    dir: "ltr",
    tag: "request-abc",
    renotify: true,
    data: { navigate: origin + "/r/abc" },
  });
});

test("always shows something, in the language of the browser", async () => {
  const malformed = [
    null,
    "",
    "not json",
    "null",
    "[]",
    "{}",
    '{"web_push":8030}',
    '{"web_push":8030,"notification":null}',
    text({}, 1),
    text({ title: undefined }),
    text({ title: "" }),
    text({ title: { a: 1 } }),
    text({ tag: "" }),
    text({ navigate: 5 }),
  ];
  for (const language of ["en-US", "zh-CN"]) {
    const sw = worker({ language });
    for (const data of malformed) await sw.push(data);
    assert.equal(sw.shown.length, malformed.length);
    for (const { title, options } of sw.shown) {
      assert.equal(/\p{Script=Han}/u.test(title), language === "zh-CN");
      assert.equal(options.lang, language === "zh-CN" ? "zh-CN" : "en");
      assert.ok(options.body && options.tag);
      assert.equal(options.data.navigate, origin + "/manage");
    }
  }
});

const elsewhere = [
  "https://evil.example/r/abc",
  "https://keys.example.com.evil.example/",
  "https://keys.example.com:8443/r/abc",
  "http://keys.example.com/r/abc",
  "https://user@keys.example.com/r/abc",
  "blob:https://keys.example.com/r/abc",
  "javascript:alert(1)",
  "/r/abc",
];

test("never leads to another site", async () => {
  for (const navigate of elsewhere) {
    const sw = worker();
    await sw.push(text({ navigate }));
    assert.equal(sw.shown[0]!.options.data.navigate, origin + "/manage", navigate);
    await sw.click({ navigate });
    assert.deepEqual(sw.opened, [origin + "/manage"], navigate);
  }
});

test("a click opens the page, also when the notification carries no data", async () => {
  const sw = worker({ pages: [{ url: origin + "/manage" }] });
  await sw.click({ navigate: origin + "/r/abc" });
  assert.deepEqual(sw.opened, [origin + "/r/abc"]);
  for (const data of [undefined, null, {}]) {
    const other = worker();
    await other.click(data);
    assert.deepEqual(other.opened, [origin + "/manage"]);
  }
});

test("a click goes to a window that already shows the page and leaves others alone", async () => {
  const pages: Page[] = [{ url: origin + "/r/abcdef" }, { url: origin + "/manage" }, { url: origin + "/r/abc?lang=en#top" }];
  const sw = worker({ pages });
  await sw.click({ navigate: origin + "/r/abc" });
  assert.deepEqual(pages.map(({ focused = false }) => focused), [false, false, true]);
  assert.deepEqual(sw.opened, []);
});

test("a subscription changed by the browser is dropped and the owner is told", async () => {
  for (const subscribed of [true, false]) {
    const sw = worker({ subscribed });
    await sw.fire("pushsubscriptionchange");
    assert.equal(sw.state.subscribed, false);
    assert.equal(sw.shown.length, 1);
    assert.equal(sw.shown[0]!.options.data.navigate, origin + "/manage");
  }
});

test("does not handle requests or keep copies of pages", async () => {
  const sw = worker();
  assert.deepEqual([...sw.listeners.keys()].sort(), ["install", "notificationclick", "push", "pushsubscriptionchange"]);
  assert.doesNotMatch(source, /\bcaches\b|\bfetch\(|importScripts|^import /m);
  await sw.fire("install");
  assert.ok(sw.state.activated);
});
