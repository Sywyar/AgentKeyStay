import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { test } from "node:test";
import type { Env } from "../src/core/types.ts";
import { encrypt, MAX_TEXT } from "../src/push/encrypt.ts";
import { vapidPublicKey } from "../src/push/index.ts";
import { authorization, loadKey } from "../src/push/vapid.ts";
import { receiver } from "./push-receiver.ts";

const bytes = (text: string) => Buffer.from(text, "base64url");

test("reproduces the message in RFC 8291 byte for byte", async () => {
  const senderPublic = bytes("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
  const x = senderPublic.subarray(1, 33).toString("base64url");
  const y = senderPublic.subarray(33).toString("base64url");
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const d = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";
  const jwk = { kty: "EC", crv: "P-256", x, y };
  const keys = {
    publicKey: await crypto.subtle.importKey("jwk", jwk, curve, true, []),
    privateKey: await crypto.subtle.importKey("jwk", { ...jwk, d }, curve, false, ["deriveBits"]),
  };
  const body = await encrypt(
    Buffer.from("When I grow up, I want to be a watermelon"),
    {
      p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      auth: "BTBZMqHH6r4Tts7J_aSIgg",
    },
    { keys, salt: bytes("DGv6ra1nlYgDCS1FRnbzlw") },
  );
  assert.equal(
    Buffer.from(body).toString("base64url"),
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  );
});

test("an independent receiver reads the message, up to the largest size", async () => {
  const phone = receiver();
  for (const text of ["", "有一个申请在等你", "x".repeat(MAX_TEXT)]) {
    const body = await encrypt(Buffer.from(text), phone);
    assert.equal(body.length, Buffer.byteLength(text) + 103);
    assert.equal(phone.open(body), text);
  }
  assert.equal((await encrypt(Buffer.alloc(MAX_TEXT), phone)).length, 4096);
  await assert.rejects(encrypt(Buffer.alloc(MAX_TEXT + 1), phone), /too long/);
});

test("every message has its own key and salt, and nobody else can read it", async () => {
  const phone = receiver();
  const [a, b] = await Promise.all([encrypt(Buffer.from("x"), phone), encrypt(Buffer.from("x"), phone)]);
  assert.notDeepEqual(a.subarray(0, 16), b.subarray(0, 16));
  assert.notDeepEqual(a.subarray(21, 86), b.subarray(21, 86));
  assert.throws(() => receiver().open(a));
  a[a.length - 1]! ^= 1;
  assert.throws(() => phone.open(a));
});

async function newKey(usage: "sign" | "deriveBits" = "sign") {
  const name = usage === "sign" ? "ECDSA" : "ECDH";
  const pair = await crypto.subtle.generateKey({ name, namedCurve: "P-256" }, true, [usage]);
  return JSON.stringify(await crypto.subtle.exportKey("jwk", (pair as CryptoKeyPair).privateKey));
}
const env = (PUSH_KEY?: string, ORIGIN = "https://keys.example.com") => ({ PUSH_KEY, ORIGIN }) as Env;

test("the public key is the uncompressed point, whatever key_ops the secret has", async () => {
  for (const usage of ["sign", "deriveBits"] as const) {
    const secret = await newKey(usage);
    const jwk = JSON.parse(secret) as { x: string; y: string };
    const point = Buffer.concat([Buffer.of(4), bytes(jwk.x), bytes(jwk.y)]).toString("base64url");
    assert.equal(await vapidPublicKey(env(secret)), point);
  }
});

test("there is no public key when the secret is missing or unusable", async () => {
  const { x, y, d } = JSON.parse(await newKey()) as Record<string, string>;
  const broken = [
    undefined,
    "",
    "not json",
    "null",
    JSON.stringify({ kty: "EC", crv: "P-256", x, y }),
    JSON.stringify({ kty: "EC", crv: "P-384", x, y, d }),
    JSON.stringify({ kty: "EC", crv: "P-256", x, y: x, d }),
  ];
  for (const secret of broken) assert.equal(await vapidPublicKey(env(secret)), null);
});

type Claims = { aud: string; exp: number; sub?: string };

/** Checks the header the way a push service does and returns the claims. */
function claims(header: string): Claims {
  const [, token, k] = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/.exec(header)!;
  const [head, body, signature] = token!.split(".") as [string, string, string];
  assert.deepEqual(JSON.parse(bytes(head).toString()), { typ: "JWT", alg: "ES256" });
  const point = bytes(k!);
  const jwk = { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") };
  const key = createPublicKey({ key: jwk, format: "jwk" });
  assert.ok(verify("sha256", Buffer.from(head + "." + body), { key, dsaEncoding: "ieee-p1363" }, bytes(signature)));
  return JSON.parse(bytes(body).toString()) as Claims;
}

test("the token is signed for one push service and lasts at most 12 hours", async (t) => {
  const start = 1_800_000_000;
  t.mock.timers.enable({ apis: ["Date"], now: start * 1000 });
  const key = (await loadKey(env(await newKey())))!;
  const apple = "https://web.push.apple.com";
  const origin = "https://keys.example.com";
  const first = await authorization(key, apple, origin);
  assert.deepEqual(claims(first), { aud: apple, exp: start + 12 * 3600, sub: origin });
  assert.equal(claims(await authorization(key, "https://fcm.googleapis.com", origin)).aud, "https://fcm.googleapis.com");

  // Reused for a while, then replaced long before it expires.
  t.mock.timers.tick(5 * 3600_000);
  assert.equal(await authorization(key, apple, origin), first);
  t.mock.timers.tick(2 * 3600_000);
  assert.equal(claims(await authorization(key, apple, origin)).exp, start + 19 * 3600);
});

test("a local address is not used as the contact", async () => {
  const key = (await loadKey(env(await newKey())))!;
  assert.ok(!("sub" in claims(await authorization(key, "https://web.push.apple.com", "http://localhost:8787"))));
});
