import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { receiver } from "./push-receiver.ts";

const phone = receiver();
const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
const point = Buffer.concat([Buffer.of(4), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);

type Received = { url: string; headers: Headers; body: Uint8Array };
const received: Received[] = [];
let mf: Miniflare;

before(async () => {
  // Exposes the module's functions. The real routes belong to src/api.
  const contents = `
    import { createNotifier, validSubscription, vapidPublicKey } from "./src/push/index.ts";
    export default {
      async fetch(request, env) {
        const { notice, subscriptions, input } = await request.json();
        if (input) return Response.json(validSubscription(input));
        if (!notice) return Response.json(await vapidPublicKey(env));
        return Response.json(await createNotifier(env).send(notice, subscriptions));
      },
    };`;
  const bundle = await build({
    stdin: { contents, resolveDir: process.cwd(), loader: "ts" },
    bundle: true,
    format: "esm",
    target: "es2022",
    write: false,
  });
  mf = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port: 0,
      cf: false,
      modules: true,
      script: bundle.outputFiles[0]!.text,
      compatibilityDate: "2026-12-08",
      bindings: { ORIGIN: "https://keys.example.com", PUSH_KEY: JSON.stringify(jwk) },
      // Every request of the Worker ends here, nothing reaches a push service.
      outboundService: async (request) => {
        received.push({
          url: request.url,
          headers: request.headers as unknown as Headers,
          body: new Uint8Array(await request.arrayBuffer()),
        });
        const path = new URL(request.url).pathname;
        if (path === "/slow") await new Promise((resolve) => setTimeout(resolve, 9500));
        if (path === "/moved") return new Response(null, { status: 307, headers: { Location: "https://evil.example/" } }) as never;
        return new Response("ignored", { status: path === "/gone" ? 410 : 201 }) as never;
      },
    }),
  );
  await mf.ready;
});
after(() => mf?.dispose());

async function call(body: unknown) {
  const response = await mf.dispatchFetch("https://keys.example.com/", { method: "POST", body: JSON.stringify(body) });
  assert.equal(response.status, 200);
  return (await response.json()) as never;
}

const { p256dh, auth } = phone;
const subscription = (id: string, host = "web.push.apple.com") =>
  ({ id, name: "Phone", endpoint: `https://${host}/${id}`, p256dh, auth, language: "en", createdAt: 0 });

test("the Workers runtime gives the same key and checks", async () => {
  assert.equal(await call({}), point.toString("base64url"));
  const input = { endpoint: "https://web.push.apple.com/a", keys: { p256dh, auth } };
  assert.deepEqual(await call({ input }), { endpoint: input.endpoint, p256dh, auth });
  assert.equal(await call({ input: { ...input, endpoint: "https://evil.example/a" } }), null);
});

test("sends from the Workers runtime, does not follow a redirect and gives up on a slow service", async () => {
  received.length = 0;
  const started = Date.now();
  const results = await call({
    notice: { kind: "test" },
    subscriptions: [
      subscription("ok"),
      subscription("gone"),
      subscription("moved"),
      subscription("slow", "fcm.googleapis.com"),
    ],
  });
  const seconds = (Date.now() - started) / 1000;
  assert.deepEqual(results, [
    { id: "ok", outcome: "sent", status: 201 },
    { id: "gone", outcome: "gone", status: 410 },
    { id: "moved", outcome: "failed", status: 307 },
    { id: "slow", outcome: "failed", status: 0 },
  ]);
  assert.ok(seconds > 7.5 && seconds < 9.4, `took ${seconds} s`);

  assert.deepEqual(received.map(({ url }) => new URL(url).pathname).sort(), ["/gone", "/moved", "/ok", "/slow"]);
  for (const { url, headers, body } of received) {
    const { web_push, notification } = JSON.parse(phone.open(body));
    assert.equal(web_push, 8030);
    assert.equal(notification.navigate, "https://keys.example.com/manage");
    assert.equal(headers.get("content-encoding"), "aes128gcm");
    assert.equal(headers.get("content-type"), "application/octet-stream");
    assert.equal(headers.get("ttl"), "300");
    assert.equal(headers.get("urgency"), "high");
    assert.match(headers.get("topic")!, /^[\w-]{32}$/);
    const token = /^vapid t=[\w-]+\.([\w-]+)\.[\w-]+, k=/.exec(headers.get("authorization")!)![1]!;
    assert.equal(JSON.parse(Buffer.from(token, "base64url").toString()).aud, new URL(url).origin);
  }
});
