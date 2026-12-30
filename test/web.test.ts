import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { before, test } from "node:test";
import { bundle, collect } from "../scripts/build.mjs";

type Samples = Record<string, () => string>;
let samples: (lang: "zh" | "en") => Samples;
let texts: Record<"zh" | "en", object>;

before(async () => {
  const load = async (entry: string) => {
    const { outputFiles } = await bundle({ entryPoints: [entry], write: false, platform: "node" });
    return import("data:text/javascript;base64," + Buffer.from(outputFiles![0]!.text).toString("base64"));
  };
  const [a, b] = await Promise.all([load("scripts/samples.ts"), load("src/web/text.ts")]);
  samples = a.samples;
  texts = b.texts;
});

const all = () => (["zh", "en"] as const).flatMap((lang) => Object.entries(samples(lang)).map(([name, make]) => ({ name: `${lang}/${name}`, body: make() })));

test("pages contain no inline code, inline styles or outside addresses", () => {
  for (const { name, body } of all()) {
    assert.doesNotMatch(body, /<[^>]+\son\w+=/i, name);
    assert.doesNotMatch(body, /<style|<[^>]+\sstyle=/i, name);
    assert.doesNotMatch(body, /<script(?![^>]*(?:src="\/assets\/|type="application\/json"))/i, name);
    for (const [, url] of body.matchAll(/(?:src|href)="([^"]*)"/g)) assert.match(url!, name.includes("/github-") ? /^(?:\/(?!\/)|#|https:\/\/github\.com\/)/ : /^(?:\/(?!\/)|#)/, `${name}: ${url}`);
  }
});

test("text from agents and repositories stays text", () => {
  const body = samples("en")["request-hostile"]!();
  assert.doesNotMatch(body, /<img|<script>alert/);
  assert.match(body, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(body, /&lt;\/script&gt;&lt;script&gt;/);
});

test("every referenced asset is part of the build", async () => {
  const { assets } = await collect();
  for (const { name, body } of all())
    for (const [, file] of body.matchAll(/\/assets\/([\w.-]+)/g)) assert.ok(file! in assets, `${name}: ${file}`);
});

test("both languages fill every text and use the same placeholders", () => {
  const walk = (a: unknown, b: unknown, path: string) => {
    if (typeof a === "string") {
      assert.ok(typeof b === "string" && a.trim() && b.trim(), path);
      const names = (s: string) => [...s.matchAll(/\{\w+\}/g)].map(String).sort();
      assert.deepEqual(names(a), names(b as string), path);
    } else {
      assert.deepEqual(Object.keys(a as object), Object.keys(b as object), path);
      for (const key of Object.keys(a as object)) walk((a as never)[key], (b as never)[key], `${path}.${key}`);
    }
  };
  walk(texts.zh, texts.en, "text");
  for (const { name, body } of all()) assert.doesNotMatch(body.replace(/<script type="application\/json"[^]*?<\/script>|data-template="[^"]*"/g, ""), /\{\w+\}|undefined|\[object/, name);
});

test("only undecided requests offer approval, and a paused service offers none", () => {
  const s = samples("en");
  assert.match(s.request!(), /request\.approve/);
  for (const name of ["request-paused", "request-approved", "request-rejected", "request-expired", "request-missing"])
    assert.doesNotMatch(s[name]!(), /request\.approve/, name);
  for (const name of ["request-tag", "request-workflow", "request-initial"]) assert.match(s[name]!(), /class="tag risk"/, name);
});

test("commit details of an unpaired request are shown to the owner only", () => {
  for (const lang of ["zh", "en"] as const) {
    const s = samples(lang);
    const title = /<code>a1b2c3d<\/code>/;
    assert.match(s["request-cloud"]!(), title);
    assert.match(s.request!(), title);
    assert.doesNotMatch(s["request-signed-out"]!(), title);
    assert.match(s["request-signed-out"]!(), /href="\/\?next=\/r\/[\w-]+"/);
    assert.match(s["request-signed-out"]!(), /request\.approve/);
  }
});

test("colours keep enough contrast in both themes", async () => {
  const css = await readFile(import.meta.dirname + "/../src/web/assets/app.css", "utf8");
  const read = (block: string) => Object.fromEntries([...block.matchAll(/--([\w-]+): (#[0-9a-f]{6})/g)].map(([, k, v]) => [k, v!]));
  const light = read(css.slice(0, css.indexOf("@media")));
  const dark = { ...light, ...read(css.slice(css.indexOf("@media"), css.indexOf("* { box-sizing"))) };
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (a: string, b: string) => {
    const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
    return (x! + 0.05) / (y! + 0.05);
  };
  for (const [theme, c] of Object.entries({ light, dark })) {
    for (const [front, back] of [["ink", "ground"], ["ink", "field"], ["soft", "ground"], ["soft", "field"], ["link", "ground"], ["alarm", "ground"], ["flag-ink", "flag"], ["on-action", "action"],
      ["on-waiting", "waiting"], ["on-dark", "risk"], ["on-dark", "done"], ["on-dark", "closed"]])
      assert.ok(contrast(c[front!]!, c[back!]!) >= 4.5, `${theme}: ${front} on ${back}`);
    assert.ok(contrast(c.edge!, c.ground!) >= 3, `${theme}: borders of controls`);
  }
});
