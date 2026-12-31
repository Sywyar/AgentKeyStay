// The keystore reader of the management page, against files that OpenSSL makes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { openKeystore } from "../src/android/keystore.ts";

const PASSWORD = "a päss word;$1";
let folder: string;

const openssl = (...args: string[]) => {
  const { status, stderr } = spawnSync("openssl", args, { encoding: "utf8", cwd: folder });
  assert.equal(status, 0, stderr);
};
const make = (name: string, subject: string, ...kind: string[]) =>
  openssl("req", "-x509", "-newkey", ...(kind.length ? kind : ["rsa:2048"]), "-nodes", "-keyout", name + ".pem", "-out", name + ".crt", "-days", "9999", "-subj", subject);
async function pack(key: string, ...more: string[]): Promise<Uint8Array<ArrayBuffer>> {
  openssl("pkcs12", "-export", "-inkey", key + ".pem", "-in", key + ".crt", "-out", "out.p12", "-passout", "pass:" + PASSWORD, ...more);
  return new Uint8Array(await readFile(join(folder, "out.p12")));
}
const facts = async (name: string) => ({
  key: createPrivateKey(await readFile(join(folder, name + ".pem"), "utf8")).export({ type: "pkcs8", format: "der" }),
  certificate: new X509Certificate(await readFile(join(folder, name + ".crt"), "utf8")),
});

before(async () => {
  folder = await mkdtemp(join(tmpdir(), "aks-keystore-"));
  make("weather", "/O=Lin/CN=Weather");
  make("garden", "/O=Lin/CN=Garden", "rsa:3072");
});
after(() => rm(folder, { recursive: true, force: true }));

test("a key and its certificate come out of a keystore as they went in", async () => {
  const forms: [string, string[], string][] = [
    ["the usual form", ["-name", "upload"], "upload"], ["no name", [], "1"], ["a name in Chinese", ["-name", "天气"], "天气"],
    ["AES with 128 bits and SHA-1", ["-keypbe", "AES-128-CBC", "-certpbe", "AES-192-CBC", "-macalg", "sha1"], "1"],
    ["a certificate that anyone can read", ["-certpbe", "NONE"], "1"], ["nothing encrypted", ["-keypbe", "NONE", "-certpbe", "NONE"], "1"], ["another certificate before it", ["-certfile", "garden.crt"], "1"],
  ];
  const own = await facts("weather");
  for (const [what, options, name] of forms) {
    const entries = await openKeystore(await pack("weather", ...options), PASSWORD);
    assert.deepEqual(entries.map((one) => one.name), [name], what);
    assert.deepEqual([Buffer.from(entries[0]!.key), Buffer.from(entries[0]!.certificate), entries[0]!.fingerprint], [own.key, own.certificate.raw, own.certificate.fingerprint256], what);
  }
});

test("what cannot be used is told apart", async () => {
  const good = await pack("weather");
  const fails = (file: Uint8Array<ArrayBuffer>, reason: string, password = PASSWORD) => assert.rejects(openKeystore(file, password), { message: reason });
  await fails(good, "password", "wrong");
  await fails(good, "password", "");
  await fails(await pack("weather", "-legacy"), "format");
  await fails(await pack("weather", "-nokeys"), "empty");
  await fails(await pack("weather", "-nocerts"), "empty");
  for (const other of [Buffer.from("feedfeed00000002", "hex"), Buffer.alloc(0), Buffer.from("-----BEGIN PRIVATE KEY-----"), good.subarray(0, 900)]) await fails(new Uint8Array(other), "format");
  make("curve", "/CN=Curve", "ec", "-pkeyopt", "ec_paramgen_curve:P-256");
  await fails(await pack("curve"), "not_rsa");
  make("short", "/CN=Short", "rsa:1024");
  await fails(await pack("short"), "not_rsa");
});

test("damaged files end with an answer", async () => {
  const good = await pack("weather", "-keypbe", "NONE", "-certpbe", "NONE", "-nomac");
  for (let i = 0; i < good.length; i += 7) {
    const bad = good.slice();
    bad[i]! ^= 0x5a;
    await openKeystore(bad, PASSWORD).catch(({ message }) => assert.ok(["format", "empty", "not_rsa", "password"].includes(message), `${i}: ${message}`));
  }
});
