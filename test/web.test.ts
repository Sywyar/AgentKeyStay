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
    for (const [, url] of body.matchAll(/(?:src|href)="([^"]*)"/g)) assert.match(url!, /\/(github-|request-package)/.test(name) ? /^(?:\/(?!\/)|#|https:\/\/github\.com\/)/ : /^(?:\/(?!\/)|#)/, `${name}: ${url}`);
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

test("a decided page can be left or taken back, and says what became of it", () => {
  const s = samples("en");
  for (const name of ["request-approved", "request-ended", "request-rejected", "pairing-done", "pairing-removed"]) assert.match(s[name]!(), /data-close/, name);
  for (const name of ["request", "request-expired", "request-missing", "pairing"]) assert.doesNotMatch(s[name]!(), /data-close/, name);
  assert.match(s["request-approved"]!(), /data-post="\/api\/grants\/[\w-]+\/revoke">Undo approval/);
  assert.match(s["pairing-done"]!(), /data-post="\/api\/devices\/[\w-]+\/remove">Undo pairing/);
  for (const name of ["request-ended", "request-rejected", "pairing-removed"]) assert.doesNotMatch(s[name]!(), /class="[^"]*done|data-post/, name);
  assert.match(s["request-ended"]!(), /Access ended[^]*Signed 1/);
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

test("pages explain themselves without sentences or small print", async () => {
  // Sentences are for something that went wrong, for the agent's own words and for steps that open when needed.
  const allowed = /<script type="application\/json"[^]*?<\/script>|<noscript>[^]*?<\/noscript>|<p class="alert"[^]*?<\/p>|<blockquote>[^]*?<\/blockquote>/g;
  for (const lang of ["zh", "en"] as const)
    for (const [name, make] of Object.entries(samples(lang))) assert.doesNotMatch(make().replace(allowed, "").replace(/<[^>]+>/g, "\n"), /。|[a-z]\.\s*$/m, `${lang}/${name}`);
  const css = await readFile(import.meta.dirname + "/../src/web/assets/app.css", "utf8");
  const sizes = [...css.matchAll(/font(?:-size)?:[^;]*?([\d.]+)px/g)].map(([, size]) => Number(size));
  assert.ok(sizes.length > 10 && Math.min(...sizes) >= 15, `smallest text: ${Math.min(...sizes)}px`);
});

test("an approval shows what the agent does not get as well", () => {
  const s = samples("en");
  const powers = (name: string) => [...s[name]!().matchAll(/<li class="(on|hot|off)">.*?<\/svg>(.*?)<\/li>/g)].map(([, state, label]) => `${state} ${label!.replace(/<[^>]+>/g, "")}`);
  assert.deepEqual(powers("request"), ["on Sign commits", "on Push", "off Cannot Change workflows"]);
  assert.deepEqual(powers("request-workflow"), ["on Sign commits", "on Push", "hot Change workflows", "hot Reach repository secrets"]);
  assert.deepEqual(powers("request-initial"), ["on Sign one commit", "on Push", "off Cannot Change workflows"]);
  assert.deepEqual(powers("request-tag"), ["on Publish the tag", "hot Start a release"]);
  assert.match(s["request-cloud"]!(), /Started by you, with the same code\?/);
  assert.doesNotMatch(s.request!(), /Started by you/);
});

test("a request for several repositories shows every one of them", () => {
  const s = samples("en");
  const names = ["lin/weather-app", "lin/notes", "lin/map-tiles"];
  for (const page of ["request-several", "request-several-signed-out", "request-several-approved"]) for (const name of names) assert.ok(s[page]!().includes(`<b>${name}</b>`), page + name);
  assert.match(s["request-several"]!(), /Allow signing in these repositories\?[^]*3 repositories[^]*Fix chart colours[^]*New branch[^]*Add a terrain layer/);
  assert.doesNotMatch(s["request-several-signed-out"]!(), /Fix chart colours|Add a terrain layer|New branch/);
  assert.match(s["request-several-signed-out"]!(), /Sign in to see it/);
  assert.match(s.overview!(), /<h2>weather-app, notes, map-tiles<\/h2>/);
});

test("every rule offers every mode, and the sensitive ones say what automatic means", () => {
  const s = samples("en");
  for (const name of ["rules", "repositories"]) {
    const forms = [...s[name]!().matchAll(/<fieldset class="rule" data-action="(\w+)"[^]*?<\/fieldset>/g)];
    for (const [form] of forms) assert.deepEqual([...form.matchAll(/ value="(\w+)"( checked)?>/g)].map(([, mode]) => mode), ["auto", "ask", "never"]);
    assert.deepEqual(forms.map(([form, action]) => [action, /risk">([^<]+)/.exec(form)?.[1] ?? null]), [["branch", null], ["default_branch", null],
      ["temporary", "Open to anyone"], ["workflow", "Can reach secrets"], ["initial", "No history to check"], ["tag", "Can start releases"], ["handoff", null]]);
  }
  // In the list of repositories with rules of their own, only what is automatic has the label.
  const own = /Own rules[^]*/.exec(s["rules-open"]!())![0];
  assert.match(own, /Automatic<\/span><span class="chip chip-flag risk">Can reach secrets/);
  assert.doesNotMatch(own, /Can start releases/);
});

test("the pairing page shows the rules that apply, and only to the owner", () => {
  const s = samples("en");
  const modes = (body: string) => [...body.matchAll(/class="mode (\w+)"/g)].map(([, mode]) => mode);
  assert.deepEqual(modes(s.pairing!()), ["auto", "ask", "ask", "ask", "ask", "auto"]);
  assert.deepEqual(modes(s["pairing-signed-out"]!()), []);
  assert.match(s["pairing-signed-out"]!(), /<a href="\/\?next=\/p\/[^"]+">Sign in to see it/);
});

test("the commit preview turns Verified only when everything is in place", () => {
  const s = samples("en");
  const badge = (name: string) => /<span class="badge[^"]*">(\w+)</.exec(s[name]!())?.[1] ?? null;
  assert.deepEqual(["github-ready", "github-new", "github-no-repository", "github-deleted", "github-other-account", "github-login-key", "github-unknown", "github-no-key"].map(badge),
    ["Verified", "Unverified", "Unverified", "Unverified", "Unverified", "Unverified", null, null]);
  assert.match(s["github-other-account"]!(), /belongs to lin-work, but commits are signed as lin\b/);
  assert.match(s["github-login-key"]!(), /added as an Authentication Key[^]*href="https:\/\/github\.com\/settings\/keys"/);
  assert.doesNotMatch(s["github-ready"]!(), /class="alert"/);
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

test("a new service shows one next step, and requests come before it", () => {
  const s = samples("en");
  const current = (name: string) => [...s[name]!().matchAll(/<li class="todo" aria-current="step">[^]*?<b>([^<]+)<\/b>/g)].map(([, step]) => step);
  assert.deepEqual(["start", "start-key", "start-computer", "start-commit", "overview"].map(current), [["GitHub"], ["GitHub"], ["Pair a computer"], ["Sign the first commit"], []]);
  for (const name of ["start", "start-key", "start-computer"]) assert.equal(s[name]!().match(/class="button primary"/g)!.length, 1, name);
  assert.match(s["start-key"]!(), /Add the public key to GitHub/);
  assert.match(s["start-request"]!(), /Waiting for you[^]*Get started/);
  assert.match(s["github-next"]!(), /Next: Pair a computer/);
  assert.doesNotMatch(s["github-ready"]!(), /class="banner/);
});

test("the keys page has one row for each key, and changes only those of apps", () => {
  const s = samples("en");
  const rows = (name: string) => s[name]!().split('<div class="row').slice(1).map((row) => row.split("</section>")[0]!);
  const words = (row: string) => row.replace(/^[^>]*>/, "").replace(/<span class="sr"[^]*?<\/span>/, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  assert.deepEqual(rows("keys").map(words).map((row) => row.replace(/Last used .*? (?=Copy|Edit)/, "Last used – ")), [
    "Lin Example Added to GitHub lin@example.com · Last used – Copy public key", "com.example.garden lin/garden Edit Remove", "com.example.weather lin/weather-app · Last used – Edit Remove", "Another app Add an app",
  ]);
  for (const name of ["keys", "keys-old-app", "keys-no-app", "keys-new", "keys-none"]) assert.doesNotMatch(s[name]!().split(">Android apps</h2>")[0]!, /<main[^]*(data-post|data-intent|data-app|<input)/, name);
  assert.match(s.keys!(), /pattern="\[A-Za-z\]\\w\*\(\\\.\[A-Za-z\]\\w\*\)\+"/);
  // An old key in the variables is used like any other, but this page cannot remove it.
  assert.deepEqual(rows("keys-old-app").slice(1).map((row) => words(row).replace(/Last used .*? (?=Edit)/, "Last used – ")), ["com.example.weather lin/weather-app · Last used – Edit", "Another app Add an app"]);
  // Once it is only left over, the command for that is the next step. The name is only given where it is not the usual one.
  const [old, ...others] = rows("keys-replaced-app").filter((row) => row.startsWith(' todo"'));
  assert.equal(others.length, 0);
  assert.equal(words(old!), "Remove the old key at Cloudflare npx agentkeystay android --remove --name team-keys Copy command");
  assert.equal(s["keys-replaced-app"]!().match(/android\.remove/g)!.length, 1);
  // Without a repository there is nothing to choose.
  assert.match(s["keys-no-app"]!(), /No app yet[^]*data-app="[^"]*">Add an app</);
  assert.match(s["keys-new"]!(), /data-app="[^"]*" disabled>Add an app</);
  assert.match(s["keys-new"]!(), /class="row todo">[^]*?<b>GitHub<\/b><p>Not connected/);
  assert.doesNotMatch(s["keys-new"]!(), /Last used|Added to GitHub/);
  assert.match(s["keys-none"]!(), /class="alert">The signing key is not set up/);
});
