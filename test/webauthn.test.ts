import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { decodeCbor } from "../src/webauthn/cbor.ts";
import { verifyAssertion, verifyRegistration } from "../src/webauthn/index.ts";
import { derToRaw } from "../src/webauthn/keys.ts";
import { authenticator, b64, cbor, type Tweak } from "./helpers/authenticator.ts";

const origin = "https://keys.example.com";
const challenge = b64(randomBytes(32));
const expected = { origin, challenge };
const key = authenticator();
const passkey = { publicKey: b64(key.spki), algorithm: -7 as const, signCount: 0 };

for (const algorithm of [-7, -8, -257] as const)
  test(`algorithm ${algorithm} registers and signs in`, async () => {
    const own = authenticator({ algorithm });
    const made = await verifyRegistration(own.create(challenge), expected);
    assert.deepEqual(made, { id: own.id, publicKey: b64(own.spki), algorithm, signCount: 0, synced: false });
    // ECDSA signatures vary in length, so try enough of them to meet the short ones.
    for (let i = 0; i < (algorithm === -7 ? 300 : 3); i++) assert.deepEqual(await verifyAssertion(own.get(challenge), expected, made), { signCount: 0 });
    await assert.rejects(verifyAssertion(own.get(challenge, { corrupt: true }), expected, made), { code: "bad_signature" });
    await assert.rejects(verifyAssertion(authenticator({ algorithm }).get(challenge), expected, made), { code: "bad_signature" });
  });

const wrong: [string, Tweak, string][] = [
  ["another challenge", { challenge: b64(randomBytes(32)) }, "wrong_challenge"],
  ["another origin", { origin: "https://keys.example.com.evil.test" }, "wrong_origin"],
  ["the same host without TLS", { origin: "http://keys.example.com" }, "wrong_origin"],
  ["a frame on another site", { crossOrigin: true }, "wrong_origin"],
  ["another RP ID", { rpId: "example.com" }, "wrong_rp_id"],
  ["no user verification", { flags: 0x01 }, "user_not_verified"],
  ["no user presence", { flags: 0x04 }, "user_not_verified"],
  ["impossible backup flags", { flags: 0x15 }, "invalid_passkey_data"],
];
for (const [name, tweak, code] of wrong)
  test("refuses " + name, async () => {
    await assert.rejects(verifyAssertion(key.get(challenge, tweak), expected, passkey), { code });
    const flags = tweak.flags === undefined ? undefined : tweak.flags | 0x40;
    await assert.rejects(verifyRegistration(key.create(challenge, { ...tweak, ...(flags && { flags }) }), expected), { code });
  });

test("an answer for one ceremony is no answer for the other", async () => {
  await assert.rejects(verifyAssertion(key.get(challenge, { type: "webauthn.create" }), expected, passkey), { code: "invalid_passkey_data" });
  await assert.rejects(verifyRegistration(key.create(challenge, { type: "webauthn.get" }), expected), { code: "invalid_passkey_data" });
});

test("the sign counter must grow once it is used", async () => {
  const at = (counter: number, signCount: number) => verifyAssertion(key.get(challenge, { counter }), expected, { ...passkey, signCount });
  assert.deepEqual(await at(6, 5), { signCount: 6 });
  assert.deepEqual(await at(1, 0), { signCount: 1 });
  for (const [counter, stored] of [[5, 5], [4, 5], [0, 5]] as const) await assert.rejects(at(counter, stored), { code: "sign_count" });
});

test("malformed answers are refused, not thrown as other errors", async () => {
  const good = key.get(challenge);
  for (const field of ["clientDataJSON", "authenticatorData", "signature"] as const)
    for (const value of [undefined, 5, "", "A", "%%%", b64("null"), b64("{")]) {
      const code = field === "signature" && (value === "" || value === b64("null") || value === b64("{")) ? "bad_signature" : "invalid_passkey_data";
      await assert.rejects(verifyAssertion({ ...good, [field]: value }, expected, passkey), { code }, `${field} ${value}`);
    }
});

test("registration needs the credential flag, the same credential ID and the same key", async () => {
  const other = authenticator();
  const make = key.create(challenge);
  await assert.rejects(verifyRegistration(key.create(challenge, { flags: 0x05 }), expected), { code: "invalid_passkey_data" });
  await assert.rejects(verifyRegistration({ ...make, id: other.id }, expected), { code: "invalid_passkey_data" });
  await assert.rejects(verifyRegistration({ ...make, publicKey: b64(other.spki) }, expected), { code: "key_mismatch" });
  await assert.rejects(verifyRegistration({ ...make, publicKeyAlgorithm: -8 }, expected), { code: "unsupported_key" });
  await assert.rejects(verifyRegistration({ ...make, publicKeyAlgorithm: "-7" }, expected), { code: "unsupported_key" });
});

test("registration checks the bytes around the key", async () => {
  const { credentialId: id, cose } = key;
  const wrap = (rest: Buffer, size = id.length) => Buffer.concat([Buffer.alloc(16), Buffer.of(size >> 8, size & 255), id, rest]);
  const attempt = (credential: Buffer, flags = 0x45) => verifyRegistration(key.create(challenge, { credential, flags }), expected);
  const extensions = cbor(new Map([["credProtect", 2]]));
  assert.equal((await attempt(Buffer.concat([wrap(cbor(cose)), extensions]), 0xc5)).id, key.id);
  assert.equal((await attempt(wrap(cbor(cose)), 0x5d)).synced, true);

  const refused = { code: "unsupported_key" };
  await assert.rejects(attempt(Buffer.concat([wrap(cbor(cose)), extensions])), refused); // extensions without the flag
  await assert.rejects(attempt(wrap(cbor(cose)), 0xc5), refused); // the flag without extensions
  await assert.rejects(attempt(Buffer.concat([wrap(cbor(cose)), Buffer.of(0)])), refused);
  await assert.rejects(attempt(wrap(cbor(cose).subarray(0, -1))), refused);
  await assert.rejects(attempt(wrap(Buffer.alloc(0))), refused);
  await assert.rejects(attempt(wrap(cbor(cose), 1000)), { code: "invalid_passkey_data" });
  const offCurve = new Map(cose).set(-3, Buffer.alloc(32, 7));
  const spki = Buffer.concat([key.spki.subarray(0, 59), Buffer.alloc(32, 7)]);
  await assert.rejects(verifyRegistration({ ...key.create(challenge, { credential: wrap(cbor(offCurve)) }), publicKey: b64(spki) }, expected), refused);
});

test("DER signatures must be in the one valid form", () => {
  const one = Buffer.from("3006020101020102", "hex");
  assert.deepEqual([...derToRaw(one)!].filter(Boolean), [1, 2]);
  for (const bad of ["", "30", "3006020101", "300602010102010200", "3006020181020102", "300702020001020102", "3006020100020202", "3003020101", "3106020101020102"])
    assert.equal(derToRaw(Buffer.from(bad, "hex")), null, bad);
  assert.equal(derToRaw(Buffer.concat([Buffer.from("302602210101", "hex"), Buffer.alloc(31), Buffer.from("020101", "hex")])), null);
});

test("CBOR refuses what authenticators do not send", () => {
  const read = (hex: string) => decodeCbor(Buffer.from(hex, "hex"), 0);
  assert.deepEqual(read("a201020326"), { value: new Map([[1, 2], [3, -7]]), end: 5 });
  assert.deepEqual(read("1903e8").value, 1000);
  for (const bad of ["", "a2010201", "a201020103", "5f", "1b0000000100000000", "5affffffff", "c100", "f97e00", "818181818181", "62ff", "61ff", "a1410001"])
    assert.throws(() => read(bad), bad);
});
