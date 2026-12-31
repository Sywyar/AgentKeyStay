import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import type { Env, Language, Notice, PushSubscriptionRecord } from "../src/core/types.ts";
import { createNotifier, validSubscription } from "../src/push/index.ts";
import { TEXTS } from "../src/push/message.ts";
import { receiver } from "./push-receiver.ts";

const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
const env = {
  ORIGIN: "https://keys.example.com",
  PUSH_KEY: JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)),
} as Env;

const phone = receiver();
const { p256dh, auth } = phone;
type Message = { web_push: number; notification: Record<string, unknown> };
const read = (body: Uint8Array) => JSON.parse(phone.open(body)) as Message;

const subscription = (id: string, endpoint = "https://fcm.googleapis.com/fcm/send/" + id, language: Language = "zh") =>
  ({ id, name: "Phone", endpoint, p256dh, auth, language, createdAt: 0 }) satisfies PushSubscriptionRecord;

const soon = () => Math.floor(Date.now() / 1000) + 900;
const requestId = "Zm9vYmFyYmF6cXV4MTIzNA";
const notices = (): Notice[] => [
  { kind: "request", requestId, expiresAt: soon() },
  { kind: "unpaired", requestId, expiresAt: soon() },
  { kind: "pairing", pairingId: requestId, expiresAt: soon() },
  { kind: "alert", event: "device.added" },
  { kind: "alert", event: "record.invalid" },
  { kind: "test" },
];

type Sent = { url: string; init: RequestInit & { headers: Record<string, string>; body: Uint8Array } };

/** A push service that answers with the status in the last part of the address. */
function service(answer = (url: string) => new Response(null, { status: Number(url.split("/").at(-1)) || 201 })) {
  const sent: Sent[] = [];
  const fetch = (async (url: string, init: Sent["init"]) => {
    sent.push({ url, init });
    return answer(url);
  }) as unknown as typeof globalThis.fetch;
  return { sent, notifier: createNotifier(env, { fetch }) };
}

test("accepts the push services of known browsers", () => {
  const endpoints = [
    "https://fcm.googleapis.com/fcm/send/abc:def",
    "https://fcm.googleapis.com/wp/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
    "https://web.push.apple.com/QGuQ",
    "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAD%2b",
  ];
  for (const endpoint of endpoints) {
    assert.deepEqual(validSubscription({ endpoint, keys: { p256dh, auth } }), { endpoint, p256dh, auth });
  }
});

test("refuses every other address", () => {
  const endpoints = [
    "http://fcm.googleapis.com/fcm/send/a",
    "https://fcm.googleapis.com:8443/fcm/send/a",
    "https://user@fcm.googleapis.com/fcm/send/a",
    "https://user:pass@fcm.googleapis.com/fcm/send/a",
    "https://fcm.googleapis.com@evil.example/fcm/send/a",
    "https://fcm.googleapis.com.evil.example/fcm/send/a",
    "https://fcm.googleapis.com./fcm/send/a",
    "https://evil-fcm.googleapis.com/a",
    "https://x.fcm.googleapis.com/a",
    "https://jmt17.google.com/fcm/send/a",
    "https://android.googleapis.com/gcm/send/a",
    "https://updates.push.services.mozilla.com.evil.example/a",
    "https://evilnotify.windows.com/a",
    "https://notify.windows.com/a",
    "https://wns.notify.windows.com.evil.example/a",
    "https://evilpush.apple.com/a",
    "https://push.apple.com.evil.example/a",
    "https://127.0.0.1/a",
    "https://[::1]/a",
    "https://keys.example.com/a",
    "https://evil.example/#.push.apple.com",
    "https://evil.example\\.push.apple.com/a",
    "file:///etc/passwd",
    "fcm.googleapis.com/fcm/send/a",
    "https://web.push.apple.com/" + "a".repeat(2048),
    "",
    7,
    null,
  ];
  for (const endpoint of endpoints) {
    assert.equal(validSubscription({ endpoint, keys: { p256dh, auth } }), null, String(endpoint));
  }
});

test("refuses keys that are not a P-256 point and 16 bytes", () => {
  const endpoint = "https://web.push.apple.com/a";
  const { point } = phone;
  const moved = Buffer.from(point);
  moved[64]! ^= 1;
  const large = Buffer.alloc(65, 0xff);
  large[0] = 4;
  const zero = Buffer.alloc(65);
  zero[0] = 4;
  const points = [
    moved, // not on the curve
    large, // coordinates beyond the field
    zero,
    point.subarray(1),
    Buffer.concat([Buffer.of(2), point.subarray(1, 33)]),
    Buffer.concat([point, Buffer.of(0)]),
  ];
  for (const bad of points) {
    assert.equal(validSubscription({ endpoint, keys: { p256dh: bad.toString("base64url"), auth } }), null);
  }
  for (const bad of [auth + "==", auth.slice(1), randomBytes(17).toString("base64url"), "", "!".repeat(22), 1, undefined]) {
    assert.equal(validSubscription({ endpoint, keys: { p256dh, auth: bad } }), null);
  }
  for (const input of [null, undefined, "x", 1, [], {}, { endpoint }, { endpoint, keys: null }, { endpoint, p256dh, auth }]) {
    assert.equal(validSubscription(input), null);
  }
});

test("sends a declarative message that leads to the right page", async () => {
  const { sent, notifier } = service();
  const paths = ["/r/" + requestId, "/r/" + requestId, "/p/" + requestId, "/manage", "/manage", "/manage"];
  for (const notice of notices()) await notifier.send(notice, [subscription("a")]);
  assert.deepEqual(
    sent.map(({ init }) => read(init.body).notification["navigate"]),
    paths.map((path) => env.ORIGIN + path),
  );
  assert.deepEqual(read(sent[0]!.init.body), {
    web_push: 8030,
    notification: {
      title: "有一个申请在等你",
      body: "打开查看详情，15 分钟内有效。",
      lang: "zh-CN",
      dir: "ltr",
      navigate: "https://keys.example.com/r/" + requestId,
      tag: "request-" + requestId,
      renotify: true,
    },
  });
});

test("sends the headers a push service needs, without the request ID", async () => {
  const { sent, notifier } = service();
  const expiresAt = Math.floor(Date.now() / 1000) + 600;
  await notifier.send({ kind: "request", requestId, expiresAt }, [subscription("a")]);
  const { url, init } = sent[0]!;
  assert.equal(url, "https://fcm.googleapis.com/fcm/send/a");
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "manual");
  const { Authorization, TTL, Topic, ...rest } = init.headers;
  assert.match(Authorization!, /^vapid t=[\w.-]+, k=[\w-]{87}$/);
  assert.ok(Number(TTL) > 595 && Number(TTL) <= 600);
  assert.match(Topic!, /^[\w-]{32}$/);
  assert.deepEqual(rest, {
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    Urgency: "high",
  });
  const open = url + JSON.stringify(init.headers) + Buffer.from(init.body).toString("latin1");
  assert.ok(!open.includes(requestId));
});

test("a repeated notice replaces the earlier one, another request does not", async () => {
  const { sent, notifier } = service();
  const other = "b3RoZXJvdGhlcm90aGVyMQ";
  for (const id of [requestId, requestId, other]) {
    await notifier.send({ kind: "request", requestId: id, expiresAt: soon() }, [subscription("a")]);
  }
  await notifier.send({ kind: "pairing", pairingId: requestId, expiresAt: soon() }, [subscription("a")]);
  const topics = sent.map(({ init }) => init.headers["Topic"]);
  assert.equal(topics[0], topics[1]);
  assert.equal(new Set(topics).size, 3);
});

test("an expired request is not sent", async () => {
  const { sent, notifier } = service();
  const expiresAt = Math.floor(Date.now() / 1000) - 1;
  const results = await notifier.send({ kind: "request", requestId, expiresAt }, [subscription("a")]);
  assert.deepEqual(results, [{ id: "a", outcome: "failed", status: 0 }]);
  assert.equal(sent.length, 0);
});

test("both languages are complete and name nothing private", async () => {
  assert.deepEqual(Object.keys(TEXTS).sort(), ["en", "zh"]);
  const kinds = ["alert", "pairing", "request", "test", "unpaired"];
  for (const [language, texts] of Object.entries(TEXTS)) {
    assert.deepEqual(Object.keys(texts).sort(), kinds);
    for (const { title, body } of Object.values(texts)) {
      assert.ok(title && body);
      assert.equal(/\p{Script=Han}/u.test(title) && /\p{Script=Han}/u.test(body), language === "zh");
      assert.doesNotMatch(title + body, /approve|allow|批准|允许|同意/i);
    }
  }

  // Facts that reach the module by mistake must not reach the notification.
  const extra = { repository: "octo/secret-repo", branch: "secret-branch", client: "secret-laptop" };
  for (const language of ["zh", "en"] as const) {
    const { sent, notifier } = service();
    for (const notice of notices()) {
      await notifier.send({ ...notice, ...extra } as Notice, [{ ...subscription("a", undefined, language), name: "secret-phone" }]);
    }
    for (const { init } of sent) {
      const { notification } = read(init.body);
      assert.doesNotMatch(JSON.stringify(notification), /secret|octo/);
      assert.ok(!("actions" in notification) && !("data" in notification));
      assert.equal(notification["lang"], language === "zh" ? "zh-CN" : "en");
    }
  }
});

test("maps every answer of a push service", async () => {
  const expected = {
    200: "sent", 201: "sent", 202: "sent", 404: "gone", 410: "gone",
    204: "failed", 301: "failed", 302: "failed", 307: "failed", 400: "failed", 401: "failed", 403: "failed",
    405: "failed", 406: "failed", 413: "failed", 429: "failed", 500: "failed", 502: "failed", 503: "failed",
  };
  const { notifier } = service();
  const all = Object.keys(expected).map((status) => subscription(status));
  const results = await notifier.send({ kind: "test" }, all);
  assert.deepEqual(results, Object.entries(expected).map(([id, outcome]) => ({ id, outcome, status: Number(id) })));
});

test("one broken subscription does not affect the others", async () => {
  const { notifier } = service((url) => {
    if (url.endsWith("offline")) throw new TypeError("network");
    return new Response("ignored", { status: 201 });
  });
  const results = await notifier.send({ kind: "test" }, [
    subscription("offline"),
    { ...subscription("keys"), p256dh: "AAAA" },
    { ...subscription("address"), endpoint: "nonsense" },
    subscription("fine"),
  ]);
  assert.deepEqual(results, [
    { id: "offline", outcome: "failed", status: 0 },
    { id: "keys", outcome: "failed", status: 0 },
    { id: "address", outcome: "failed", status: 0 },
    { id: "fine", outcome: "sent", status: 201 },
  ]);
  assert.deepEqual(await notifier.send({ kind: "test" }, []), []);
});

test("gives up after 8 seconds and sends in parallel", async (t) => {
  const late = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", () => late.signal);
  let open = 0;
  let allOpen = () => {};
  const opened = new Promise<void>((resolve) => (allOpen = resolve));
  const fetch = ((_: string, { signal }: { signal: AbortSignal }) =>
    new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
      if (++open === 3) allOpen();
    })) as unknown as typeof globalThis.fetch;
  const results = createNotifier(env, { fetch }).send({ kind: "test" }, ["a", "b", "c"].map((id) => subscription(id)));
  await opened; // None has an answer yet.
  late.abort();
  assert.deepEqual((await results).map(({ outcome, status }) => [outcome, status]), Array(3).fill(["failed", 0]));
  assert.deepEqual(timeout.mock.calls[0]!.arguments, [8000]);
});

test("without a key nothing is sent", async () => {
  const fetch = (() => assert.fail()) as unknown as typeof globalThis.fetch;
  const results = await createNotifier({ ORIGIN: env.ORIGIN } as Env, { fetch }).send({ kind: "test" }, [subscription("a")]);
  assert.deepEqual(results, [{ id: "a", outcome: "failed", status: 0 }]);
});

test("nothing is logged", async (t) => {
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) => t.mock.method(console, name, () => {}));
  const { notifier } = service(() => {
    throw new Error("network");
  });
  await notifier.send({ kind: "test" }, [subscription("a")]);
  for (const spy of spies) assert.equal(spy.mock.callCount(), 0);
});
