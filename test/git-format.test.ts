// The Git and SSH formats, compared with what git and ssh-keygen produce and accept.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, webcrypto } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { objectId, readCommit, readName, readOid, splitSignature, tagObject, validIdentity, withSignature } from "../src/git/object.ts";
import { keyLine, parseKeyLine, signMessage, verifyMessage } from "../src/git/ssh.ts";

const folder = mkdtempSync(join(tmpdir(), "aks-format-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const run = (command: string, args: string[], input: Uint8Array | string) => {
  const { status, stdout, stderr } = spawnSync(command, args, { input, cwd: folder, timeout: 20000 });
  return { ok: status === 0, text: stdout.toString().trim(), error: stderr.toString() };
};

const signer = { name: "Lin Example", email: "lin@example.com" };
const tree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const [a, b, c] = ["a", "b", "c"].map((x) => x.repeat(40)) as [string, string, string];
const who = `${signer.name} <${signer.email}> 1790000000 +0800`;
type Parts = { tree?: string; parents?: string[]; author?: string; committer?: string; extra?: string; message?: string };
const commit = (p: Parts = {}) =>
  Buffer.from(`tree ${p.tree ?? tree}\n${(p.parents ?? [a]).map((id) => `parent ${id}\n`).join("")}author ${p.author ?? who}\ncommitter ${p.committer ?? who}\n${p.extra ?? ""}\n${p.message ?? "Fix the login redirect\n"}`);
const code = (bytes: Uint8Array) => {
  try {
    return readCommit(bytes, signer);
  } catch (error) {
    return (error as { code: string }).code;
  }
};

const pair = generateKeyPairSync("ed25519");
const publicKey = Uint8Array.from(Buffer.from(pair.publicKey.export({ format: "jwk" }).x!, "base64url"));
const privateKey = await webcrypto.subtle.importKey("jwk", pair.privateKey.export({ format: "jwk" }) as JsonWebKey, "Ed25519", false, ["sign"]);

test("plain commits, merges and first commits are read", () => {
  assert.deepEqual(code(commit()), { parents: [a] });
  assert.deepEqual(code(commit({ parents: [a, b] })), { parents: [a, b] });
  assert.deepEqual(code(commit({ parents: [] })), { parents: [] });
  assert.deepEqual(code(commit({ message: "修复登录\n\n- 说明\tA\n\nCo-authored-by: Agent <agent@example.com>\n" })), { parents: [a] });
});

test("anything else is refused", () => {
  const refused: Record<string, [string, Uint8Array]> = {
    "three parents": ["unsupported_commit", commit({ parents: [a, b, c] })],
    "the same parent twice": ["unsupported_commit", commit({ parents: [a, a] })],
    "an empty parent": ["unsupported_commit", commit({ parents: ["0".repeat(40)] })],
    "a short tree": ["unsupported_commit", commit({ tree: "abc" })],
    "an encoding header": ["unsupported_commit", commit({ extra: "encoding latin1\n" })],
    "a signature": ["unsupported_commit", commit({ extra: "gpgsig x\n" })],
    "an embedded tag": ["unsupported_commit", commit({ extra: "mergetag object " + a + "\n" })],
    "a tag": ["unsupported_commit", Buffer.from(tagObject("v1", a, signer, 1790000000))],
    "nothing": ["unsupported_commit", Buffer.alloc(0)],
    "a byte order mark": ["unsupported_commit", Buffer.concat([Buffer.from("\ufeff"), commit()])],
    "Windows line ends in the header": ["unsupported_commit", Buffer.from(commit().toString().replaceAll("\n", "\r\n"))],
    "another author": ["identity_mismatch", commit({ author: who.replace("Lin Example", "Mallory") })],
    "another committer email": ["identity_mismatch", commit({ committer: who.replace("lin@", "eve@") })],
    "a longer name": ["identity_mismatch", commit({ author: "Not " + who })],
    "a second identity in the date": ["identity_mismatch", commit({ author: `${signer.name} <${signer.email}> x> 1790000000 +0800` })],
    "an invalid time": ["identity_mismatch", commit({ author: who.replace("1790000000", "-5") })],
    "an empty message": ["invalid_message", commit({ message: "\n" })],
    "a control character": ["invalid_message", commit({ message: "Fix\u001b[2J\n" })],
    "a carriage return": ["invalid_message", commit({ message: "Fix\rHide\n" })],
    "a NUL": ["invalid_message", commit({ message: "Fix\0\n" })],
    "invalid UTF-8": ["invalid_message", Buffer.concat([commit(), Buffer.of(0xff)])],
    "too much": ["too_large", commit({ message: "x".repeat(65536) })],
  };
  for (const [name, [expected, bytes]] of Object.entries(refused)) assert.equal(code(bytes), expected, name);
});

test("names are accepted only if Git accepts them and they cannot mislead", () => {
  const ok = (name: unknown) => {
    try {
      return readName(name) === name;
    } catch {
      return false;
    }
  };
  for (const name of ["main", "fix/login", "功能/登录", "v1.4.0", "release-2.0", "user@host", "fix#12", "a_b", "dependabot/npm/x-1.2"]) {
    assert.ok(ok(name), name);
    assert.ok(run("git", ["check-ref-format", "--branch", name], "").ok, "git: " + name);
  }
  const bad = ["", "-f", "@", "a b", "a..b", "a~1", "a^", "a:b", "a?", "a*", "a[b", "a\\b", "a@{1}", "/a", "a/", "a//b", ".a", "a/.b", "a.", "a.lock", "a.lock/b", "refs/heads/a", "HEAD", a, "a\nb", "a\u202eb", "a\u200bb", "main\u3164", "v1.4.0\ufe0f", "a\u034fb", "a\u{e0100}", "e\u0301", "x".repeat(201), 5, null];
  for (const name of bad) assert.ok(!ok(name), JSON.stringify(name));
  assert.equal(readOid(a), a);
  for (const id of ["0".repeat(40), a.toUpperCase(), a + "a", "a", null]) assert.throws(() => readOid(id), { code: "invalid_commit_id" });
  assert.ok(validIdentity(signer));
  for (const identity of [{}, { ...signer, name: " Lin" }, { ...signer, name: "Lin <x>" }, { ...signer, email: "lin" }, { ...signer, email: "a b@c" }, { ...signer, name: "Lin\nX" }, { ...signer, email: "*@*" }, { ...signer, email: "a@b,c@d" }, { ...signer, email: "#a@b" }, { ...signer, email: "!a@b" }]) assert.ok(!validIdentity(identity));
});

test("ssh-keygen accepts the signature and git computes the same object ID", async () => {
  for (const bytes of [commit(), commit({ parents: [a, b], message: "合并\n\n- 正文\n" }), commit({ message: "no line end" })]) {
    const signature = (await signMessage(privateKey, publicKey, bytes))!;
    writeFileSync(join(folder, "allowed"), `lin@example.com namespaces="git" ${keyLine(publicKey)}\n`);
    writeFileSync(join(folder, "sig"), signature);
    const checked = run("ssh-keygen", ["-Y", "verify", "-f", "allowed", "-I", "lin@example.com", "-n", "git", "-s", "sig"], bytes);
    assert.ok(checked.ok, checked.error);
    const signed = withSignature(bytes, signature);
    assert.equal(await objectId("commit", signed), run("git", ["hash-object", "-t", "commit", "--stdin"], signed).text);
    const parts = splitSignature(signed)!;
    assert.deepEqual([Buffer.from(parts.payload), parts.signature], [Buffer.from(bytes), signature]);
    assert.ok(await verifyMessage(publicKey, parts.payload, parts.signature));
  }
  assert.equal(splitSignature(commit()), null);
  const tag = Buffer.concat([tagObject("v1.4.0", a, signer, 1790000000), Buffer.from((await signMessage(privateKey, publicKey, tagObject("v1.4.0", a, signer, 1790000000)))!)]);
  assert.equal(await objectId("tag", tag), run("git", ["hash-object", "-t", "tag", "--stdin", "--literally"], tag).text);
});

test("a signature is accepted only for this key, content and exact form", async () => {
  const bytes = commit();
  const signature = (await signMessage(privateKey, publicKey, bytes))!;
  const other = Uint8Array.from(Buffer.from(generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x!, "base64url"));
  assert.equal(await verifyMessage(other, bytes, signature), false);
  assert.equal(await verifyMessage(publicKey, commit({ message: "Other\n" }), signature), false);
  for (const changed of [signature.replace("A", "B"), signature.replace("SSH SIGNATURE", "PGP SIGNATURE"), signature + signature, signature.replace("\n", "\n\n"), "", "x"])
    assert.equal(await verifyMessage(publicKey, bytes, changed), false, JSON.stringify(changed.slice(0, 60)));
  // A public key that does not belong to the private key must not go unnoticed.
  assert.equal(await signMessage(privateKey, other, bytes), null);
  assert.deepEqual(parseKeyLine(keyLine(publicKey) + " comment"), publicKey);
  for (const line of ["", "ssh-ed25519", "ssh-ed25519 AAAA", keyLine(publicKey).slice(0, -8), "ssh-rsa !!"]) assert.equal(parseKeyLine(line), null, line);
});
