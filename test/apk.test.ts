// The command that a workflow runs to have an Android package signed.
import assert from "node:assert/strict";
import { createPrivateKey, sign as signWith } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { before, test } from "node:test";
import { call } from "../cli/service.ts";
import { androidKey, checkSigned, signedBy, toSign, unsignedApk } from "./helpers/apk.ts";
import { android, approve, cli, confirm, linkIn, post, run, service, waiting, work } from "./helpers/client.ts";
import { digestOf, newToken } from "./helpers/site.ts";

const apk = unsignedApk({ before: 1_500_000, after: 1_200_000 });
const path = (name: string) => join(work, name);
const repository = () => service.github.repositories[0]!;
let actions: Record<string, string>;
let tag = "android-v1.4.1";

/** A local server that lives as long as the test. */
async function serve(t: { after(work: () => void): void } | null, answer: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  const server = createServer(answer).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  if (t) t.after(() => void server.close());
  else server.unref();
  return `http://localhost:${(server.address() as AddressInfo).port}`;
}

before(async () => {
  const commit = service.github.addCommit(repository(), "Release 1.4.1", [], "main");
  const token = newToken();
  const { id } = await call(service.origin, "/v1/requests", null, { type: "git.tag", repository: repository().name, tag, commit, tokenDigest: digestOf(token) });
  await confirm({ kind: "request.approve", requestId: id });
  await call(service.origin, "/v1/tag", token, {});
  const github = await serve(null, (req, res) => {
    const audience = new URL(req.url!, "http://localhost").searchParams.get("audience");
    if (req.headers.authorization !== "Bearer for-this-job") return void res.writeHead(403).end("{}");
    res.end(JSON.stringify({ value: service.github.statement(repository(), tag, { aud: audience }) }));
  });
  actions = { ACTIONS_ID_TOKEN_REQUEST_URL: github + "/token?api-version=2.0", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "for-this-job" };
  await writeFile(path("unsigned.apk"), apk);
});

const sign = (extra = actions, server = service.origin, ...files: string[]) =>
  run(process.execPath, [cli, "apk", ...(files.length ? files : ["unsigned.apk", "signed.apk"]), "--server", server], extra);
/** Starts the command and returns once it waits for the owner. */
const started = () => waiting("env", [...Object.entries(actions).map(([name, value]) => `${name}=${value}`), process.execPath, cli, "apk", "unsigned.apk", "signed.apk", "--server", service.origin]);

test("a package is signed once the owner has approved it", async () => {
  const { ended, text } = await started();
  assert.match(text(), /Approval needed to sign this package/);
  assert.ok(!existsSync(path("signed.apk")));
  const { id } = linkIn(text() + " AAA-AAA");
  await approve(text() + " AAA-AAA");
  assert.equal(await ended, 0, text());
  assert.match(text(), /Signed: signed\.apk\n {2}SHA-256 +[0-9a-f]{64}\n {2}Certificate +[0-9a-f]{64}/);
  assert.doesNotMatch(text(), /aks_|for-this-job/);
  assert.deepEqual(checkSigned(await readFile(path("signed.apk")), android), apk, "the content is unchanged");
  const grant = await service.db.prepare("SELECT body FROM records WHERE kind = 'grant' AND id = ?").bind(id).first<{ body: string }>();
  assert.ok(JSON.parse(grant!.body).endedAt, "the grant does not outlive the job");
});

test("a rejected package is not written", async () => {
  await writeFile(path("signed.apk"), "earlier");
  const { ended, text } = await started();
  await post(`/api/requests/${linkIn(text() + " AAA-AAA").id}/reject`, {});
  assert.equal(await ended, 1);
  assert.match(text(), /The owner rejected this package/);
  assert.equal(await readFile(path("signed.apk"), "utf8"), "earlier");
});

test("problems are explained", async () => {
  const says = async (expected: RegExp, ...how: Parameters<typeof sign>) => {
    const { code, err } = await sign(...how);
    assert.equal(code, 1);
    assert.match(err, expected);
  };
  await says(/permission id-token: write/, {});
  await says(/permission id-token: write/, { ...actions, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "wrong" });
  await says(/Add the unsigned package/, actions, service.origin, "unsigned.apk");
  await says(/not an APK/, actions, service.origin, cli, "signed.apk");
  await writeFile(path("done.apk"), signedApk());
  await says(/already signed/, actions, service.origin, "done.apk", "signed.apk");
  await writeFile(path("other.apk"), unsignedApk({ version: "2.0" }));
  await says(/The tag has to end with the version/, actions, service.origin, "other.apk", "signed.apk");
  const none = await run(process.execPath, [cli, "apk", "unsigned.apk", "signed.apk"], actions);
  assert.match(none.err, /Add the address of the service to the command: --server/);
  tag = "v1.4.1";
  await says(/has not been signed by this service/);
  tag = "android-v1.4.1";
});

/** Only its form matters here. */
function signedApk(): Buffer {
  const start = apk.readUInt32LE(apk.length - 6);
  const end = Buffer.from(apk.subarray(-22));
  end.writeUInt32LE(start + 16, 16);
  return Buffer.concat([apk.subarray(0, start), Buffer.from("APK Sig Block 42"), apk.subarray(start, -22), end]);
}

test("a wrong signature from the service is not used", async (t) => {
  const other = androidKey();
  const data = toSign(apk, android);
  let answer: object = {};
  const calls: string[] = [];
  const server = await serve(t, (req, res) => {
    calls.push(req.url!);
    req.resume().on("end", () => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(req.url === "/v1/packages/sign" ? answer : { id: "A".repeat(22), status: "approved" })));
  });
  await writeFile(path("signed.apk"), "earlier");
  const by = (key: typeof other, bytes: Buffer) => signWith("sha512", bytes, createPrivateKey({ key: JSON.parse(key.jwk), format: "jwk" })).toString("base64url");
  const certificate = android.certificate.toString("base64url");
  assert.ok(signedBy(android, data, Buffer.from(by(android, data), "base64url")));
  for (answer of [{ certificate, signature: by(other, data) }, { certificate, signature: by(android, toSign(unsignedApk(), android)) }, { certificate, signature: "" }]) {
    const { code, err } = await sign(actions, server);
    assert.equal(code, 1);
    assert.match(err, /wrong signature/);
    assert.equal(await readFile(path("signed.apk"), "utf8"), "earlier");
    assert.equal(calls.at(-1), "/v1/grants/end");
  }
  answer = { certificate, signature: by(android, data) };
  assert.equal((await sign(actions, server)).code, 0);
  checkSigned(await readFile(path("signed.apk")), android);
});
