import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { canonical, decode, digest, encode, equal, isDigest, plainText, randomCode, randomId, tokenDigest } from "../src/core/encoding.ts";
import { restrict, modeOf } from "../src/core/rules.ts";
import { RULES, type Action, type Rules } from "../src/core/types.ts";

test("base64url has one spelling per value", () => {
  for (const size of [0, 1, 2, 3, 32]) {
    const bytes = crypto.getRandomValues(new Uint8Array(size));
    assert.deepEqual(decode(encode(bytes)), bytes);
  }
  for (const bad of ["A", "AA=", "AB", "A+/A", "AA AA", "AAAA\n", null, undefined, 5, {}]) assert.equal(decode(bad), null, String(bad));
  assert.ok(isDigest(encode(new Uint8Array(32))));
  assert.ok(!isDigest(encode(new Uint8Array(31))));
});

test("canonical JSON does not depend on key order and refuses what JSON cannot hold", () => {
  assert.equal(canonical({ b: 1, a: { d: [1, "x", null], c: true }, z: undefined }), '{"a":{"c":true,"d":[1,"x",null]},"b":1}');
  assert.equal(canonical({ "é": 1, e: 2, "10": 3, "9": 4 }), '{"10":3,"9":4,"e":2,"é":1}');
  for (const bad of [NaN, Infinity, undefined, () => 1, [undefined]]) assert.throws(() => canonical(bad), TypeError);
});

test("digests, tokens and comparison", async () => {
  assert.equal(await digest("abc"), "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
  const token = "aks_" + "a".repeat(43);
  assert.equal(await tokenDigest(token), await digest(token));
  for (const bad of [null, "", "a".repeat(47), "aks_" + "a".repeat(42), "aks_" + "a".repeat(44), token + "\n"]) assert.equal(await tokenDigest(bad), null);
  assert.ok(equal("same", "same"));
  assert.ok(!equal("same", "sama") && !equal("same", "same "));
});

test("identifiers and codes", () => {
  assert.match(randomId(), /^[\w-]{22}$/);
  for (let i = 0; i < 200; i++) assert.match(randomCode(), /^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/);
});

test("untrusted text becomes one plain line", () => {
  assert.equal(plainText(" a\u202Eb\nc\u0000d\u2028e ", 50), "a b c d e");
  assert.equal(plainText("😀😀😀", 2), "😀😀");
  assert.equal(plainText(undefined, 5), "");
  assert.throws(() => plainText({ toString: () => "x" }, 5), { code: "invalid_input" });
});

test("rules only widen where the table allows it", () => {
  const rules = (modes: Rules["modes"]): Rules => ({ id: "main", modes, repositories: { 2: { name: "lin/other", modes: { branch: "ask", tag: "never" } } } });
  const own = (action: Action) => modeOf(rules({ branch: "auto", tag: "ask", workflow: "never" }), action, 2);
  // What was set for one repository counts more, and the rest follows the rules for all.
  assert.deepEqual((["branch", "tag", "workflow", "default_branch"] as const).map(own), ["ask", "never", "never", "ask"]);
  for (const id of ["constructor", "__proto__"]) assert.equal(modeOf(rules({}), "branch", id), "auto");
  for (const action of Object.keys(RULES) as Action[]) {
    const auto = action === "branch" || action === "default_branch";
    assert.equal(modeOf(rules({}), action, 1), action === "branch" ? "auto" : "ask");
    assert.equal(modeOf(rules({ [action]: "auto" }), action, 1), auto ? "auto" : "ask", action);
    assert.equal(modeOf(rules({ [action]: "never" }), action, 1), "never");
    assert.equal(modeOf(rules({ [action]: "anything" as never }), action, 1), "ask");
    assert.equal(restrict(action, true), action);
    assert.equal(restrict(action, false), auto ? "temporary" : action);
  }
});

test("the core does not depend on Git, pages, notifications or the API", async () => {
  for (const file of (await readdir("src/core")).filter((name) => name.endsWith(".ts"))) {
    const code = await readFile("src/core/" + file, "utf8");
    for (const [, from] of code.matchAll(/from\s+"([^"]+)"/g)) assert.match(from!, /^\.\/|^\.\.\/webauthn\//, `${file} imports ${from}`);
    if (file !== "types.ts") assert.doesNotMatch(code, /github/i, file);
  }
});
