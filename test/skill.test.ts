// The skill for agents has to match the program that it describes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const skill = await readFile("skills/agentkeystay/SKILL.md", "utf8");
const help = execFileSync(process.execPath, ["dist/cli.mjs", "--help"], { encoding: "utf8", env: { ...process.env, AGENTKEYSTAY_LANG: "en" } });

test("the skill has the form that agents accept", () => {
  const [, head] = /^---\n([^]*?)\n---\n/.exec(skill)!;
  const fields = Object.fromEntries(head!.split("\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]));
  assert.equal(fields.name, "agentkeystay", "the same as its folder");
  assert.ok(fields.description!.length <= 1024 && fields.compatibility!.length <= 500);
  assert.doesNotMatch(fields.description!, /: |^["'&*[{|>]/, "would need quotes in YAML");
});

test("workflows in the documents name the current version", async () => {
  const { version } = JSON.parse(await readFile("package.json", "utf8"));
  for (const file of ["docs/usage.md", "docs/zh-CN/usage.md"]) {
    const named = [...(await readFile(file, "utf8")).matchAll(/agentkeystay@(\d[\w.-]*)/g)].map(([, one]) => one);
    assert.deepEqual(named, [version], file);
  }
});

test("every command and option in the skill exists", () => {
  const uses = [...skill.matchAll(/^(?:npx --yes agentkeystay|git keystay) ([a-z]+)([^#\n]*)/gm)];
  assert.ok(uses.length >= 6);
  for (const [line, command, rest] of uses) {
    const block = new RegExp(`^agentkeystay ${command}\\b[^]*?(?=^agentkeystay |$(?![^]))`, "m").exec(help)?.[0];
    assert.ok(block, line);
    for (const [option] of rest!.matchAll(/--[a-z]+/g)) assert.ok(block.includes(option), line);
  }
});
