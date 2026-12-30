import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
// @ts-ignore plain JavaScript for the browser
import * as client from "../src/push/client.js";

const { state, enable, disable } = client as {
  state(registered?: string[]): Promise<string>;
  enable(options: { name: string; language: string }): Promise<{ ok: boolean; reason?: string; status?: number; id?: string }>;
  disable(): Promise<{ ok: boolean }>;
};

const key = Uint8Array.from({ length: 65 }, (_, i) => (i ? 250 - i : 4));
const options = { name: "Edge on Windows", language: "zh" };
const real = new Map<string, PropertyDescriptor | undefined>();

function define(name: string, value: unknown) {
  if (!real.has(name)) real.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
afterEach(() => {
  for (const [name, descriptor] of real) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  }
  real.clear();
});

type Subscription = ReturnType<typeof subscription>;
let browser: { current: Subscription | null };

function subscription(endpoint: string, applicationServerKey = key) {
  const self = {
    options: { applicationServerKey: applicationServerKey.slice().buffer },
    toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: "P", auth: "A" } }),
    unsubscribe: async () => {
      if (browser.current === self) browser.current = null;
      return true;
    },
  };
  return self;
}

type NotificationPermission = "default" | "denied" | "granted";
type Setup = {
  permission?: NotificationPermission;
  answer?: NotificationPermission;
  subscribed?: Subscription | null;
  subscribe?: () => Promise<Subscription>;
  register?: () => Promise<void>;
  respond?: (path: string, init?: RequestInit) => Response | Promise<Response>;
};

function setup({ permission = "default", answer = "granted", subscribed = null, ...rest }: Setup = {}) {
  const log: string[] = [];
  const requests: { path: string; init?: RequestInit }[] = [];
  const stored = new Map<string, string>();
  browser = { current: subscribed };
  const Notification = {
    permission,
    requestPermission: () => {
      log.push("prompt");
      Notification.permission = answer;
      return Promise.resolve(answer);
    },
  };
  const registration = {
    pushManager: {
      getSubscription: async () => browser.current,
      subscribe: async (given: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }) => {
        log.push("subscribe");
        assert.equal(given.userVisibleOnly, true);
        assert.deepEqual(given.applicationServerKey, key);
        return (browser.current = await (rest.subscribe?.() ?? subscription("https://web.push.apple.com/new")));
      },
    },
  };
  const serviceWorker = {
    register: async (path: string, given: object) => {
      log.push("register");
      assert.equal(path, "/sw.js");
      assert.deepEqual(given, { scope: "/", updateViaCache: "none" });
      await rest.register?.();
    },
    ready: Promise.resolve(registration),
    getRegistration: async () => registration,
  };
  define("isSecureContext", true);
  define("window", { PushManager: {}, Notification });
  define("Notification", Notification);
  define("navigator", { serviceWorker });
  define("localStorage", {
    getItem: (name: string) => stored.get(name) ?? null,
    setItem: (name: string, value: string) => void stored.set(name, value),
    removeItem: (name: string) => void stored.delete(name),
  });
  define("fetch", async (path: string, init?: RequestInit) => {
    log.push("fetch " + path);
    requests.push({ path, ...(init && { init }) });
    const response = await rest.respond?.(path, init);
    if (response) return response;
    if (path === "/api/push/key") return Response.json({ key: Buffer.from(key).toString("base64url") });
    return Response.json({ id: "sub/1" }, { status: 201 });
  });
  return { log, requests, stored };
}

const error = (name: string) => () => Promise.reject(new DOMException("x", name));
const only = (path: string, response: () => Response) => (asked: string) => (asked === path ? response() : undefined) as Response;

test("state follows the features and the permission", async () => {
  setup();
  assert.equal(await state(), "off");
  setup({ permission: "denied" });
  assert.equal(await state(), "blocked");
  setup({ permission: "granted" });
  assert.equal(await state(), "off");
  setup({ permission: "granted", subscribed: subscription("https://web.push.apple.com/a") });
  assert.equal(await state(), "on");
});

test("a browser without push is told apart from an iPhone tab", async () => {
  for (const [navigator, expected] of [
    [{ serviceWorker: {} }, "unsupported"],
    [{ serviceWorker: {}, standalone: false }, "needs-home-screen"],
    [{ serviceWorker: {}, standalone: true }, "unsupported"],
  ] as const) {
    setup();
    define("window", {});
    define("navigator", navigator);
    assert.equal(await state(), expected);
    assert.deepEqual(await enable(options), { ok: false, reason: expected });
  }
  setup();
  define("isSecureContext", false);
  assert.equal(await state(), "unsupported");
});

test("the prompt opens during the click, then the subscription is registered", async () => {
  const { log, requests } = setup();
  const running = enable(options);
  assert.deepEqual(log, ["prompt"]); // nothing was awaited before it
  assert.deepEqual(await running, { ok: true, id: "sub/1" });
  assert.deepEqual(log, ["prompt", "fetch /api/push/key", "register", "subscribe", "fetch /api/push"]);
  const { init } = requests[1]!;
  assert.equal(init!.method, "POST");
  assert.deepEqual(init!.headers, { "Content-Type": "application/json" });
  assert.deepEqual(JSON.parse(String(init!.body)), {
    name: "Edge on Windows",
    endpoint: "https://web.push.apple.com/new",
    keys: { p256dh: "P", auth: "A" },
    language: "zh",
  });
  assert.equal(await state(), "on");
});

test("a subscription removed on the server counts as off", async () => {
  setup();
  await enable(options);
  assert.equal(await state(["other", "sub/1"]), "on");
  assert.equal(await state(["other"]), "off");
  assert.equal(await state([]), "off");
  assert.equal(await state(), "on");
});

test("an existing subscription is registered again, one for an earlier key is replaced", async () => {
  const same = setup({ subscribed: subscription("https://web.push.apple.com/same") });
  assert.ok((await enable(options)).ok);
  assert.ok(!same.log.includes("subscribe"));
  assert.match(String(same.requests[1]!.init!.body), /apple\.com\/same/);

  const old = setup({ subscribed: subscription("https://web.push.apple.com/old", key.map((byte) => byte ^ 1)) });
  assert.ok((await enable(options)).ok);
  assert.ok(old.log.includes("subscribe"));
  assert.match(String(old.requests[1]!.init!.body), /apple\.com\/new/);
});

test("every failure has its own reason and leaves notifications off", async () => {
  const status = (code: number) => () => Response.json({ error: "x" }, { status: code });
  const offline = () => {
    throw new TypeError("network");
  };
  const cases: [Setup, object][] = [
    [{ answer: "denied" }, { reason: "denied" }],
    [{ answer: "default" }, { reason: "dismissed" }],
    [{ respond: only("/api/push/key", status(404)) }, { reason: "not-configured" }],
    [{ respond: only("/api/push/key", status(401)) }, { reason: "signed-out", status: 401 }],
    [{ respond: only("/api/push/key", offline) }, { reason: "server" }],
    [{ register: error("SecurityError") }, { reason: "server" }],
    [{ subscribe: error("NotAllowedError") }, { reason: "denied" }],
    [{ subscribe: error("AbortError") }, { reason: "push-unreachable" }],
    [{ respond: only("/api/push", status(401)) }, { reason: "signed-out", status: 401 }],
    [{ respond: only("/api/push", status(400)) }, { reason: "server", status: 400 }],
    [{ respond: only("/api/push", offline) }, { reason: "server" }],
  ];
  for (const [given, expected] of cases) {
    const { stored } = setup(given);
    assert.deepEqual(await enable(options), { ok: false, ...expected });
    assert.equal(browser.current, null);
    assert.equal(stored.size, 0);
  }
});

test("a server error does not remove a subscription that worked before", async () => {
  const before = subscription("https://web.push.apple.com/a");
  setup({ subscribed: before, respond: only("/api/push", () => new Response(null, { status: 500 })) });
  assert.deepEqual(await enable(options), { ok: false, reason: "server", status: 500 });
  assert.equal(browser.current, before);
});

test("a push service that never answers counts as unreachable, a late answer is undone", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let answer = (_: Subscription) => {};
  const { log } = setup({ subscribe: () => new Promise((resolve) => (answer = resolve)) });
  const running = enable(options);
  while (!log.includes("subscribe")) await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(20_000);
  assert.deepEqual(await running, { ok: false, reason: "push-unreachable" });
  answer(subscription("https://web.push.apple.com/late"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(browser.current, null);
});

test("disable works in the browser first, then tells the server", async () => {
  const { log, requests, stored } = setup();
  await enable(options);
  assert.deepEqual(await disable(), { ok: true });
  assert.equal(log.at(-1), "fetch /api/push/sub%2F1/remove");
  assert.equal(requests.at(-1)!.init!.body, "{}");
  assert.equal(await state(), "off");
  assert.equal(stored.size, 0);

  // Signed out or offline: the subscription is gone all the same.
  setup({ respond: (path) => (path.endsWith("/remove") ? Promise.reject(new TypeError("network")) : undefined) as never });
  await enable(options);
  assert.deepEqual(await disable(), { ok: true });
  assert.equal(await state(), "off");
});
