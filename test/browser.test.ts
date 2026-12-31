import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { available, launch } from "./browser/chromium.mjs";
import { authorize } from "../cli/authorize.ts";
import type { Terminal } from "../cli/terminal.ts";
import { useLanguage } from "../cli/text.ts";
import { start } from "../scripts/dev.mjs";
import { unlimited } from "./helpers/site.ts";

const options = { skip: !available && "Chromium is not installed" };
let service: Awaited<ReturnType<typeof start>>;
let browser: Awaited<ReturnType<typeof launch>>;
let page: Awaited<ReturnType<typeof browser.page>>;
let passkey: Awaited<ReturnType<typeof page.authenticator>>;

const newToken = () => {
  const token = "aks_" + randomBytes(32).toString("base64url");
  return { token, tokenDigest: createHash("sha256").update(token).digest("base64url") };
};
const call = async (path: string, body?: object, token?: string) => {
  const response = await fetch(service.origin + path, {
    method: body ? "POST" : "GET",
    headers: { ...(body && { "content-type": "application/json" }), ...(token && { authorization: "Bearer " + token }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
};
const device = newToken();
const ask = async (over: object, paired = true) => {
  const { token, tokenDigest } = newToken();
  const { status, body } = await call("/v1/requests", { type: "git.branch", repository: "lin/weather-app", branch: "main", permissions: ["sign", "push"], reason: "Browser test", client: "Sandbox", tokenDigest, ...over }, paired ? device.token : undefined);
  return { token, status, body, state: async () => (await call("/v1/requests/" + body.id, undefined, token)).body.status as string };
};

before(async () => {
  if (!available) return;
  [service, browser] = await Promise.all([start(), launch()]);
  await unlimited(service.db);
  const repository = service.github.addRepository("weather-app");
  service.github.addRepository("a-new-project");
  const first = service.github.addCommit(repository, "Sample commit", [], "main");
  for (const branch of ["feature/map", "feature/later"]) repository.branches.set(branch, first);
  page = await browser.page();
  await page.cdp("Emulation.setLocaleOverride", { locale: "en-US" });
  await page.cdp("Network.setExtraHTTPHeaders", { headers: { "Accept-Language": "en" } });
  passkey = await page.authenticator();
});
after(async () => {
  await Promise.all([browser?.close(), service?.stop()]);
});

test("setup, pairing, approval, rules, pause and revocation work in a real browser", options, async () => {
  // Setup: the one-time link registers the first passkey and signs in.
  await page.open(service.origin + "/");
  assert.match(await page.text(), /link from the setup command/);
  await page.open(service.setup);
  await page.click("[data-setup]");
  await page.until("location.pathname === '/manage' && !!document.querySelector('[data-progress]')");
  const step = () => page.run("document.querySelector('[aria-current=step] b').innerText");
  assert.equal(await step(), "GitHub");
  await page.open(service.origin + "/manage/settings");
  assert.equal(await page.run("!!document.querySelector(\"[data-intent*='passkey.remove']\")"), false, "the only passkey cannot be removed");

  // Connecting GitHub: the app is created with the chosen permissions, and the owner confirms it with the passkey.
  await page.open(service.origin + "/manage");
  await page.click("[aria-current=step] a");
  await page.until("location.pathname === '/manage/github' && !!document.querySelector('[data-manifest]')");
  await page.click("[data-manifest]");
  await page.click(".stages form button");
  await page.until("location.pathname === '/github' && location.hash.includes('code=')");
  // The code survives a change of language.
  await page.click(".top a[hreflang]");
  await page.until("document.documentElement.lang === 'zh-CN' && location.hash.includes('code=')");
  await page.click(".top a[hreflang]");
  await page.until("document.documentElement.lang === 'en' && location.hash.includes('code=')");
  await passkey.verified(false);
  await page.click("[data-connect]");
  await page.until("document.querySelector('.status.bad')?.innerText.includes('nothing changed')");
  assert.equal(service.github.state.app, null);
  await passkey.verified(true);
  await page.click("[data-connect]");
  await page.until("location.pathname === '/manage/github' && document.querySelectorAll('.stages .ready').length === 2");
  assert.equal(service.github.state.app!.permissions.workflows, "write");
  assert.equal(await page.run("document.querySelector('.names').innerText"), "weather-app\na-new-project");
  assert.equal(await page.run("document.querySelector('.preview .badge').innerText"), "Unverified");
  // GitHub also returns to this address after a change of repositories. There is nothing to confirm then.
  assert.equal(await page.run("!!document.querySelector('.banner')"), false, "GitHub comes first");
  const publicKey = (await page.run("document.getElementById('public-key').textContent")).replace(" AgentKeyStay", "");
  service.github.signingKeys.push(publicKey);
  // The key is added in another tab. Coming back is enough to see it, and what comes next.
  await page.run("window.dispatchEvent(new Event('focus'))");
  await page.until("document.querySelectorAll('.stages .ready').length === 3");
  assert.equal(await page.run("document.querySelector('.banner h2').innerText"), "Next: Pair a computer");
  await page.click(".banner a");
  await page.until("location.pathname === '/manage' && !!document.querySelector('[data-progress]')");
  assert.equal(await step(), "Pair a computer");
  assert.equal(await page.run("document.getElementById('pair').textContent"), "npx agentkeystay pair --global --server " + service.origin);
  await page.open(service.origin + "/github?installation_id=77&setup_action=update");
  await page.until("location.pathname === '/manage/github' && document.querySelectorAll('.stages .ready').length === 3");
  assert.equal(await page.run("document.querySelector('.preview .badge').innerText"), "Verified");

  // Pairing: the page shows the same code as the terminal and accepts another name.
  const pairing = await call("/v1/pairings", { name: "desk-01", system: "Linux", tokenDigest: device.tokenDigest });
  assert.equal(pairing.status, 201);
  await page.open(pairing.body.url);
  assert.ok((await page.text()).includes(pairing.body.code));
  // The rules are the owner's business. Someone else can sign in and comes back to this page.
  assert.equal(await page.run("document.querySelectorAll('.lines .mode').length"), 6);
  const seen = await (await fetch(pairing.body.url)).text();
  assert.doesNotMatch(seen, /class="mode/);
  const back = /href="(\/\?next=[^"]+)"/.exec(seen)![1]!;
  assert.ok((await (await fetch(service.origin + back)).text()).includes(`data-go="${new URL(pairing.body.url).pathname}"`));
  await page.run("document.getElementById('device-name').value = 'Study desktop'");
  await page.click("[data-intent]");
  await page.until("document.querySelector('.tag.done h1')?.innerText.startsWith('Paired')");
  await page.open(service.origin + "/manage");
  assert.equal(await step(), "Sign the first commit");
  // Nothing has changed, so coming back does not load the page again.
  await page.run("window.same = true, window.dispatchEvent(new Event('focus')), new Promise((done) => setTimeout(done, 700))");
  assert.equal(await page.run("window.same"), true);

  // An ordinary branch on a paired computer needs nobody.
  const ordinary = await ask({ branch: "fix/login" });
  assert.equal(ordinary.body.status, "approved");

  // The default branch waits. A failed passkey check changes nothing.
  const main = await ask({});
  assert.equal(main.body.status, "pending");
  await page.open(main.body.url);
  assert.ok((await page.text()).includes(main.body.code));
  assert.match(await page.text(), /Study desktop/);
  await passkey.verified(false);
  await page.click("[data-intent]");
  await page.until("document.querySelector('.status.bad')?.innerText.includes('nothing changed')");
  assert.equal(await main.state(), "pending");
  await passkey.verified(true);
  await page.click("[data-intent]");
  await page.until("document.querySelector('.tag.done h1')?.innerText.startsWith('Approved')");
  assert.equal(await main.state(), "approved");

  // A second approval is taken back on the same page.
  const regretted = await ask({});
  await page.open(regretted.body.url);
  await page.click("[data-intent]");
  await page.until("document.querySelector('.tag.done h1')?.innerText.startsWith('Approved')");
  assert.match(await page.text(), /You can close this page$/, "no countdown in a tab that cannot close itself");
  await page.click("[data-post$='/revoke']");
  await page.until("document.querySelector('.tag.closed h1')?.innerText === 'Access ended'");
  assert.equal((await call("/v1/requests/" + regretted.body.id, undefined, regretted.token)).body.grant, undefined);

  // Rejecting needs no passkey. An unpaired environment is marked as such.
  const cloud = await ask({ branch: "feature/map" }, false);
  assert.equal(cloud.body.status, "pending");
  await page.open(cloud.body.url);
  assert.match(await page.text(), /Started by you/);
  assert.match(await page.text(), /Not paired/);
  assert.match(await page.text(), /Sample commit/);
  // Whoever sent it can open the page as well, but learns nothing about the repository.
  const stranger = await (await fetch(cloud.body.url)).text();
  assert.match(stranger, /lin\/weather-app/);
  assert.doesNotMatch(stranger, /Sample commit|<code>/);
  await page.click(".tag-body .plain");
  await page.until("document.querySelector('.tag.closed h1')?.innerText === 'Rejected'");
  assert.equal(await cloud.state(), "rejected");

  // The overview shows both live grants. Revoking asks first.
  await page.open(service.origin + "/manage");
  assert.equal(await page.run("document.querySelectorAll('.hooks .tag').length"), 2);
  await page.click(".hooks .tag button");
  await page.click("#ask [value=no]");
  assert.equal(await page.run("document.querySelectorAll('.hooks .tag').length"), 2);
  await page.click(".hooks .tag button");
  await page.click("#ask [value=yes]");
  await page.until("document.querySelectorAll('.hooks .tag').length === 1");

  // The first signature happens in a terminal. After it, the steps make room for the usual overview.
  assert.equal(await step(), "Sign the first commit");
  await service.db.prepare("INSERT INTO events (at, kind, detail) VALUES (?, 'commit.signed', '{}')").bind(Math.floor(Date.now() / 1000)).run();
  await page.run("window.dispatchEvent(new Event('focus'))");
  await page.until("!!document.querySelector('.tiles') && !document.querySelector('[data-progress]')");

  // A rule change needs the passkey and then applies to the next request.
  await page.open(service.origin + "/manage/rules");
  const choose = (action: string, mode: string) => page.click(`[data-action=${action}] label:has([value=${mode}])`);
  const checked = () => page.run("Object.fromEntries([...document.querySelectorAll('[data-action] input:checked')].map((input) => [input.name, input.value]))");
  const hidden = (selector: string) => page.run(`document.querySelector("${selector}").hidden`);
  const saved = (text: string) => page.until(`document.readyState === 'complete' && location.pathname === '/manage/rules' && document.querySelector('main').innerText.includes('${text}')`);
  assert.equal(await hidden("[data-save]"), true);
  // What a sensitive rule means shows up next to it as soon as it is chosen, and nothing else asks.
  const labels = () => page.run("[...document.querySelectorAll('.risk')].filter((one) => one.checkVisibility()).map((one) => one.innerText)");
  assert.deepEqual(await labels(), []);
  await choose("temporary", "auto");
  await choose("tag", "auto");
  assert.deepEqual(await labels(), ["Open to anyone", "Can start releases"]);
  assert.equal(await page.run("document.querySelector('#ask').open"), false);
  await choose("temporary", "ask");
  assert.deepEqual(await labels(), ["Can start releases"]);
  await choose("default_branch", "auto");
  await choose("tag", "never");
  await page.click("[data-save]");
  await page.until("document.readyState === 'complete' && document.querySelector('[data-action=default_branch] [value=auto]')?.defaultChecked");
  assert.equal((await ask({})).body.status, "approved");

  // The same for some repositories. The list comes from GitHub, so they need not have asked for anything yet.
  await page.open(service.origin + "/manage/repositories");
  assert.equal(await page.run("[...document.querySelectorAll('[data-repository]')].length"), 2);
  assert.equal(await page.run("document.querySelector('[data-action]').disabled"), true);
  await page.run("(() => { const field = document.querySelector('[data-search]'); field.value = 'WEATHER'; field.dispatchEvent(new Event('input')); })()");
  await page.click("[data-all]");
  assert.match(await page.text(), /1 selected/);
  assert.deepEqual(await checked(), { branch: "auto", default_branch: "auto", temporary: "ask", workflow: "ask", initial: "ask", tag: "never", handoff: "auto" });
  await choose("branch", "ask");
  await page.click("[data-save]");
  await saved("lin/weather-app");
  assert.equal((await ask({ branch: "fix/one" })).body.status, "pending");
  // Together with a repository that differs, nothing is marked for that rule, and other choices stay as they are.
  await page.click(".rows a");
  await page.until("location.search.startsWith('?r=') && document.querySelector('[data-chosen]')?.innerText === '1 selected'");
  assert.equal(await hidden("[data-follow]"), false);
  await page.click("[data-all]");
  assert.equal((await checked()).branch, undefined);
  assert.equal(await page.run("[...document.querySelectorAll('[data-mixed]')].filter((chip) => !chip.hidden).length"), 1);
  assert.equal(await hidden("[data-save]"), true);
  await choose("tag", "ask");
  await page.click("[data-save]");
  await saved("lin/a-new-project");
  assert.equal((await ask({ branch: "fix/two" })).body.status, "pending");
  await page.open(service.origin + "/manage/repositories");
  await page.click("[data-all]");
  await page.click("[data-follow]");
  await page.until("document.readyState === 'complete' && location.pathname === '/manage/rules' && !document.querySelector('.rows')");
  assert.equal((await ask({ branch: "fix/three" })).body.status, "approved");

  // Notifications for unpaired environments can be chosen once a device has them.
  const box = "[data-switch='/api/push/unpaired']";
  await page.open(service.origin + "/manage/settings");
  assert.equal(await page.run(`document.querySelector("${box}")`), null);
  await page.run(`(async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const text = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
    const keys = { p256dh: text(await crypto.subtle.exportKey("raw", pair.publicKey)), auth: text(crypto.getRandomValues(new Uint8Array(16))) };
    const body = JSON.stringify({ name: "Phone", language: "en", endpoint: "https://fcm.googleapis.com/fcm/send/x", keys });
    return (await fetch("/api/push", { method: "POST", headers: { "Content-Type": "application/json" }, body })).status;
  })()`);
  await page.open(service.origin + "/manage/settings");
  await page.click(box);
  await page.until(`document.querySelector("${box}").checked && !document.querySelector("${box}").ariaDisabled`);
  await page.open(service.origin + "/manage/settings");
  assert.equal(await page.run(`document.querySelector("${box}").checked`), true);
  await page.run("void (window.fetch = () => Promise.reject(new Error()))");
  await page.click(box);
  await page.until("document.querySelector('#push .status.bad')?.innerText.length > 5");
  assert.equal(await page.run(`document.querySelector("${box}").checked`), true, "a change that was not saved is not shown");

  // A device that has them on is shown once, in its own row.
  const shown = "[...document.querySelectorAll('[data-push-id]')].filter((one) => !one.hidden).length";
  await page.open(service.origin + "/manage/settings");
  assert.equal(await page.run(shown), 1);
  const { identifier } = await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `{
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
    const subscription = { unsubscribe: async () => true };
    if (navigator.serviceWorker) navigator.serviceWorker.getRegistration = async () => ({ pushManager: { getSubscription: async () => subscription } });
  }` });
  await page.run("localStorage.setItem('agentkeystay.push', document.querySelector('[data-push-id]').dataset.pushId)");
  await page.open(service.origin + "/manage/settings");
  await page.until("document.querySelector('[data-push-state]').innerText === 'On'");
  assert.equal(await page.run(shown), 0);
  assert.equal(await page.run("document.querySelector('[data-push-test]').dataset.post === '/api/push/' + localStorage.getItem('agentkeystay.push') + '/test'"), true);
  await page.click("[data-push-off]");
  await page.until(`document.readyState === "complete" && !document.querySelector("${box}")`);
  await page.cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier });

  // A choice in a list is saved at once. If that fails, the list shows what is still in place.
  const list = "document.querySelector('[data-name=versions]')";
  const pick = (value: number) => page.run(`{ ${list}.value = "${value}"; ${list}.dispatchEvent(new Event("change", { bubbles: true })); }`);
  await page.open(service.origin + "/manage/settings");
  await pick(200);
  await page.until(`!${list}.ariaDisabled`);
  await page.open(service.origin + "/manage/settings");
  assert.equal(await page.run(`${list}.value`), "200");
  await page.run("void (window.fetch = () => Promise.reject(new Error()))");
  await pick(10);
  await page.until(`${list}.closest('section').querySelector('.status.bad')?.innerText.length > 5`);
  assert.equal(await page.run(`${list}.value`), "200");

  // A handoff can be read here, and deleting it leads back to the list.
  const note = await ask({ type: "handoff" });
  assert.equal(note.body.status, "approved");
  assert.equal((await call("/v1/handoff", { repository: "lin/weather-app", base: 0, text: "Next: the map" }, note.token)).status, 200);
  await page.open(service.origin + "/manage/handoff");
  await page.click(".rows a");
  await page.until("document.querySelector('#note')?.innerText === 'Next: the map'");
  await page.click("[data-post='/api/handoff/remove']");
  await page.click("#ask [value=yes]");
  await page.until("location.pathname === '/manage/handoff' && !location.search && !!document.querySelector('.slot')");

  // Pausing stops approval. Resuming needs the passkey.
  await page.open(service.origin + "/manage/settings");
  await page.click("[data-post='/api/signing/pause']");
  await page.click("#ask [value=yes]");
  await page.until("[...document.querySelectorAll('.todo')].some((one) => one.innerText.includes('Signing is paused'))");
  assert.equal((await ask({})).status, 403);
  await page.open(service.origin + "/manage/settings");
  await page.click("[data-intent*='signing.resume']");
  await page.until("document.readyState === 'complete' && !!document.querySelector(\"[data-post='/api/signing/pause']\")");

  // A request opened while signed out leads through the sign-in and back.
  await page.click("[data-post='/api/session/end']");
  await page.until("location.pathname === '/'");
  const later = await ask({ branch: "feature/later" }, false);
  await page.open(later.body.url);
  await page.click(".facts a");
  await page.until("location.pathname === '/' && !!document.querySelector('[data-intent]')");
  const pages = await page.run("history.length");
  await page.click("[data-intent]");
  await page.until("location.pathname.startsWith('/r/') && document.querySelector('.facts')?.innerText.includes('Sample commit')");
  assert.equal(await page.run("history.length"), pages, "signing in leaves nothing to go back to");

  await page.open(service.origin + "/manage/settings");
  await page.click("[data-post='/api/session/end']");
  await page.until("location.pathname === '/'");
  await page.open(service.origin + "/manage/log");
  assert.equal(await page.run("location.pathname"), "/");
  await page.click("[data-intent]");
  await page.until("location.pathname === '/manage/log' && document.querySelectorAll('.log li').length > 8");
  assert.deepEqual(page.errors.filter((e: string) => !/status of 4\d\d/.test(e)), []);
});

test("the key of an app is added, moved, replaced and removed on the keys page", options, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "aks-browser-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const openssl = (...args: string[]) => {
    const { status, stderr } = spawnSync("openssl", args, { encoding: "utf8", cwd: folder });
    assert.equal(status, 0, stderr);
  };
  const password = "a pass word;$1";
  const make = (name: string, ...more: string[]) => openssl("pkcs12", "-export", "-inkey", name + ".pem", "-in", name + ".crt", "-name", name, "-out", name + ".p12", "-passout", "pass:" + password, ...more);
  for (const name of ["first", "second"]) {
    openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", name + ".pem", "-out", name + ".crt", "-days", "9999", "-subj", "/CN=" + name);
    make(name);
  }
  openssl("pkcs12", "-export", "-legacy", "-inkey", "first.pem", "-in", "first.crt", "-out", "old.p12", "-passout", "pass:" + password);
  const fingerprint = async (name: string) => new X509Certificate(await readFile(join(folder, name + ".crt"))).fingerprint256;

  await page.open(service.origin + "/manage/keys");
  const field = (name: string) => `document.querySelector("#app-key [name='${name}']")`;
  const fill = (name: string, value: string) => page.run(`(() => { const field = ${field(name)}; field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const choose = async (name: string) => {
    const { result } = await page.cdp("Runtime.evaluate", { expression: field("file") });
    await page.cdp("DOM.setFileInputFiles", { files: [join(folder, name)], objectId: result.objectId });
  };
  const select = (name: string) => page.run(`[...${field("repository")}.options].find((one) => one.text === ${JSON.stringify(name)}).selected = true`);
  const save = () => page.click("#app-key .primary");
  const says = (part: string) => page.until(`document.querySelector("#app-key .status").innerText.includes(${JSON.stringify(part)})`);
  const row = "[...document.querySelectorAll('.row')].find((one) => one.innerText.includes('com.example.app'))";
  const shows = (part: string) => page.until(`document.readyState === "complete" && !document.querySelector("#app-key").open && ${row}?.innerText.includes(${JSON.stringify(part)})`);
  const current = () => page.run(`(${row}).querySelector("[data-app]").dataset.app`).then((app: string) => JSON.parse(app).fingerprint);
  const records = async () => (await service.db.prepare("SELECT body FROM records WHERE kind = 'app'").all<{ body: string }>()).results.map((one) => JSON.parse(one.body));
  // Everything that this page sends.
  const watch = () => page.run(`(() => { const send = fetch; window.fetch = (url, options) => { sessionStorage.sent = (sessionStorage.sent ?? "") + url + (options?.body ?? ""); return send(url, options); }; })()`);

  await watch();
  await page.click("[data-app='{}']");
  assert.equal(await page.run("document.querySelector('#app-key h2').innerText"), "Add an app");
  await fill("app", "weather");
  await select("lin/weather-app");
  await choose("old.p12");
  await fill("password", password);
  assert.equal(await page.run(`${field("app")}.checkValidity()`), false, "this is not an application ID");
  await fill("app", "com.example.app");
  await save();
  await says("older format");
  await choose("first.p12");
  await fill("password", "wrong");
  await save();
  await says("password is wrong");
  assert.equal(await page.run("sessionStorage.sent ?? ''"), "", "nothing was sent so far");
  await fill("password", password);
  await passkey.verified(false);
  await save();
  await says("nothing changed");
  assert.deepEqual(await records(), []);
  await passkey.verified(true);
  await save();
  await shows("lin/weather-app");
  assert.equal(await current(), await fingerprint("first"));
  const [added] = await records();
  assert.equal(added.repository, "lin/weather-app");
  const sent = await page.run("sessionStorage.sent");
  assert.ok(sent.includes("/api/android/seal") && !sent.includes(password), "the password stays in the browser");

  // Only the repository: the key stays as it is, and no file is needed.
  await page.click("[data-app*='com.example.app']");
  assert.deepEqual(await page.run(`[document.querySelector("#app-key h2").innerText, ${field("repository")}.selectedOptions[0].text, ${field("app")}.closest("label").hidden, ${field("password")}.closest("label").hidden, ${field("password")}.value]`), ["com.example.app", "lin/weather-app", true, true, ""]);
  await select("lin/a-new-project");
  await save();
  await shows("lin/a-new-project");
  assert.equal((await records())[0].key, added.key);

  // Another key, in the same place. Phones would not accept it, so the owner is asked first.
  await page.click("[data-app*='com.example.app']");
  assert.equal(await page.run("document.querySelector('#app-key [data-current] code').textContent"), await fingerprint("first"));
  await choose("second.p12");
  await page.until(`!${field("password")}.closest("label").hidden`);
  await fill("password", password);
  await save();
  await says("not the key that is used now");
  assert.equal((await records())[0].key, added.key);
  assert.equal(await page.run("document.querySelector('#app-key .primary').innerText"), "Replace anyway");
  // It is asked again for another file, and not for the same key.
  await choose("first.p12");
  await page.until("document.querySelector('#app-key .primary').innerText === 'Save with passkey'");
  await choose("second.p12");
  await save();
  await page.until("document.querySelector('#app-key .primary').innerText === 'Replace anyway'");
  await save();
  await page.until(`document.readyState === "complete" && !document.querySelector("#app-key").open && ${row}?.innerHTML.includes("${await fingerprint("second")}")`);
  assert.equal((await records()).length, 1);

  await page.click("[data-intent*='android.remove']");
  await page.click("#ask [value=yes]");
  await page.until("document.readyState === 'complete' && !!document.querySelector(\"[data-app='{}']\") && !document.querySelector(\"[data-app*='com.example.app']\")");
  assert.deepEqual(await records(), []);
  assert.deepEqual(page.errors.filter((e: string) => !/status of 4\d\d/.test(e)), []);
});

test("another device is added with a link and a code", options, async () => {
  const phone = await browser.page("about:blank", true);
  await phone.cdp("Emulation.setLocaleOverride", { locale: "en-US" });
  await phone.cdp("Network.setExtraHTTPHeaders", { headers: { "Accept-Language": "en" } });
  await phone.cdp("Emulation.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
    userAgentMetadata: { platform: "Android", platformVersion: "16", architecture: "", model: "Pixel 9", mobile: true },
  });
  // From the sign-in page, the way for a device without a passkey is explained.
  await phone.open(service.origin + "/");
  await phone.click("a[href='/device']");
  await phone.until("location.pathname === '/device' && !!document.querySelector('.steps')?.checkVisibility()");
  assert.equal(await phone.run("document.querySelector('[data-join]').checkVisibility()"), false);

  const shown = (step: string) => `!!document.querySelector("#invite[open] [data-step=${step}]")?.checkVisibility()`;
  const begin = async () => {
    await page.click("[data-invite]");
    await page.until(shown("open"));
    return page.run("document.querySelector('#invite-link').textContent");
  };
  await page.open(service.origin + "/manage/settings");
  const before = await page.run("document.querySelectorAll('[data-intent*=\"passkey.remove\"]').length");
  // Closing the window ends the link.
  const closed = await begin();
  await page.click("#invite [data-dismiss]");
  await page.until("!document.querySelector('#invite').open");
  await phone.open(closed);
  await phone.click("[data-join]");
  await phone.until("document.querySelector('.status.bad')?.innerText.includes('has expired')");

  // No passkey on this device yet: it makes one, and waits for the owner.
  const link = await begin();
  const type = (selector: string, value: string) =>
    page.run(`{ const field = document.querySelector(${JSON.stringify(selector)}); field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event("input", { bubbles: true })); 0 }`);
  await type("#invite-name", "Pocket phone");
  await page.until("performance.getEntriesByType('resource').some((one) => one.name.endsWith('/name'))");
  assert.ok(await page.run("document.querySelector('.qr path').getAttribute('d').length > 1000"));
  assert.match(await page.run("document.querySelector('#invite [data-left]').innerText"), /^(10:00|9:5\d) left$/);
  const { stored: kept } = await phone.authenticator();
  await phone.run(`location.href = ${JSON.stringify(link)}`); // Only the part behind the # changes.
  await phone.until("document.readyState === 'complete' && !document.querySelector('.status.bad')");
  await phone.click("[data-join]");
  const code = await phone.until("document.querySelector('[data-step=waiting]').checkVisibility() && document.querySelector('[data-code]').textContent");
  await page.until(shown("waiting"));
  assert.equal(await page.run("document.querySelector('#invite [data-code]').innerText"), code);
  assert.equal(await page.run("document.querySelector('#invite [data-device]').innerText"), "Chrome on Pixel 9", "what it is stays in sight");
  assert.equal(await page.run("document.querySelector('#invite-name').value"), "Pocket phone");
  assert.equal((await kept())[0].userName, "Pocket phone", "the password manager shows the same name");
  await page.click("[data-accept]");
  await page.until("document.readyState === 'complete' && !document.querySelector('#invite').open && document.querySelector('main').innerText.includes('Pocket phone')");
  assert.equal(await page.run("document.querySelectorAll('[data-intent*=\"passkey.remove\"]').length"), Math.max(before, 1) + 1);
  await phone.until("location.pathname === '/manage' && !!document.querySelector('.tabs')");

  // Both devices are signed in at the same time, and this one signs in with its own passkey from now on.
  await page.open(service.origin + "/manage");
  assert.equal(await page.run("location.pathname"), "/manage");
  await phone.click("[data-post='/api/session/end']");
  await phone.until("location.pathname === '/' && !!document.querySelector('[data-intent]')");
  await phone.click("[data-intent]");
  await phone.until("location.pathname === '/manage'");

  // The same device again, and one that is not confirmed.
  await page.open(service.origin + "/manage/settings");
  await phone.open(await begin());
  await phone.click("[data-join]");
  await phone.until("document.querySelector('.status.bad')?.innerText.includes('You can sign in') && document.querySelector('[data-sign-in-instead]').checkVisibility()");
  const other = await browser.page("about:blank", true);
  const { stored } = await other.authenticator();
  await other.open(await page.run("document.querySelector('#invite-link').textContent"));
  await other.click("[data-join]");
  await page.until(shown("waiting"));
  await page.click("#invite [data-step=waiting] [data-dismiss]");
  await other.until("document.querySelector('[data-step=closed]').checkVisibility()");
  // A password manager that syncs keeps one passkey for each user ID. Making another must not replace one that is in use.
  await page.until("!document.querySelector('#invite').open");
  await other.open(await begin());
  await other.click("[data-join]");
  await page.until(shown("waiting"));
  const own = await page.run("document.querySelector('#invite-name').value");
  assert.match(own, /^Chrome on Linux \d$/, "a second one of the same kind gets a number");
  assert.equal(await page.run("document.querySelector('#invite [data-device]').checkVisibility()"), false);
  assert.equal((await stored()).length, 2);
  assert.equal(new Set((await stored()).map((one: { userHandle: string }) => one.userHandle)).size, 2);
  await page.click("[data-accept]");
  await other.until("location.pathname === '/manage'");
  // The name can be changed later on.
  const listed = (name: string) => `document.readyState === 'complete' && [...document.querySelectorAll('[data-rename] b')].some((one) => one.innerText === ${JSON.stringify(name)})`;
  await page.until(listed(own));
  const id = await page.run(`[...document.querySelectorAll('[data-rename]')].find((one) => one.querySelector('b').innerText === ${JSON.stringify(own)}).dataset.rename`);
  await page.click(`[data-rename="${id}"]`);
  assert.equal(await page.run("document.activeElement.value"), own);
  await page.cdp("Input.insertText", { text: "Workshop" });
  await page.click("#rename [data-dismiss]");
  await page.until(`!document.querySelector('#rename').open && ${listed(own)}`);
  await page.click(`[data-rename="${id}"]`);
  await page.cdp("Input.insertText", { text: "Workshop" });
  await page.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 });
  await page.until(listed("Workshop"));
  for (const one of [phone, other, page]) assert.deepEqual(one.errors.filter((e: string) => !/status of 4\d\d/.test(e)), []);
});

test("a page closes itself after a decision, unless someone wants to keep it", options, async () => {
  const decide = async () => {
    const request = await ask({ branch: "feature/map" }, false);
    const tab = await browser.page(request.body.url); // Like a link that was clicked in another program.
    await tab.cdp("Page.addScriptToEvaluateOnNewDocument", { source: "{ const from = Date.now(), real = Date.now; Date.now = () => from + (real() - from) * 8; }" });
    await tab.click("[data-post$='/reject']");
    await tab.until("/closing in \\d+ s|\\d+ 秒后自动关闭/.test(document.querySelector('[data-close]')?.innerText)");
    return tab;
  };
  const [left, kept] = [await decide(), await decide()];
  await kept.click("[data-close] button");
  assert.doesNotMatch(await kept.text(), /\d+ s\b|\d+ 秒/);
  for (const end = Date.now() + 8000; !(await left.closed()); await new Promise((done) => setTimeout(done, 100))) assert.ok(Date.now() < end, "the page did not close");
  await new Promise((done) => setTimeout(done, 1500));
  assert.equal(await kept.closed(), false);
  // Coming back to it later starts no new countdown.
  await kept.run("location.reload()");
  await kept.until("document.readyState === 'complete' && !!document.querySelector('[data-close]')");
  assert.equal(await kept.run("document.querySelector('[data-close] button').hidden"), true);
  assert.deepEqual(kept.errors, []);
});

test("the page after the approval at Cloudflare closes itself where the browser allows it", options, async () => {
  useLanguage("en");
  const arrive = async (before?: string) => {
    let address = "";
    let tab: typeof page | undefined;
    const terminal = {
      say() {},
      browse: (url: string) => void (address = url),
      askUnless: async <T>(_: string, other: Promise<T>) => {
        const { searchParams } = new URL(address);
        const back = `${searchParams.get("redirect_uri")}?error=access_denied&state=${searchParams.get("state")}`;
        tab = await browser.page(before ?? back);
        if (before) {
          // Leaving a page before it has loaded would put the next one in its place in the history.
          await tab.until(`location.origin === ${JSON.stringify(service.origin)} && performance.getEntriesByType("navigation")[0]?.loadEventEnd > 0`);
          await tab.cdp("Page.navigate", { url: back });
        }
        return other;
      },
    } as unknown as Terminal;
    await assert.rejects(authorize(terminal), /You did not approve|你没有同意/);
    return tab!;
  };
  const [first, second] = await Promise.all([arrive(), arrive(service.origin + "/")]);
  assert.match(await first.until("document.querySelector('p')?.textContent"), /^Closing in [1-5] s$/);
  await second.until("document.querySelector('main')?.textContent.startsWith('Not approved')");
  for (const end = Date.now() + 8000; !(await first.closed()); await new Promise((done) => setTimeout(done, 100))) assert.ok(Date.now() < end, "the page did not close");
  assert.equal(await second.closed(), false);
  assert.equal(await second.run("document.querySelector('p').textContent"), "", "nothing is promised that the browser refuses");
  assert.deepEqual([first.errors, second.errors], [[], []]);
});

test("taking back an approval while signed out asks for the passkey first", options, async () => {
  const mine = newToken();
  await page.open(service.origin + "/manage/settings");
  const pairing = await call("/v1/pairings", { name: "desk-02", system: "Linux", tokenDigest: mine.tokenDigest });
  await page.click("[data-post='/api/session/end']");
  await page.until("location.pathname === '/'");
  await page.open(pairing.body.url);
  await page.click("[data-intent]");
  await page.until("document.querySelector('.tag.done h1')?.innerText.startsWith('Paired')");
  await passkey.verified(false);
  await page.click("[data-post$='/remove']");
  await page.until("document.querySelector('.status.bad')?.innerText.includes('nothing changed')");
  await passkey.verified(true);
  await page.click("[data-post$='/remove']");
  await page.until("document.querySelector('.tag.closed h1')?.innerText === 'Computer removed'");
});

test("a browser without passkeys explains the way out", options, async () => {
  const other = await browser.page();
  await other.cdp("Network.clearBrowserCookies"); // The chosen language is remembered.
  await other.cdp("Network.setExtraHTTPHeaders", { headers: { "Accept-Language": "zh-CN" } });
  await other.cdp("Page.addScriptToEvaluateOnNewDocument", { source: "delete window.PublicKeyCredential" });
  const request = await ask({ branch: "feature/map" }, false);
  await other.open(request.body.url);
  assert.match(await other.text(), /这个浏览器不支持 passkey/);
  assert.equal(await other.run("!!document.querySelector('[data-intent]')"), false);
  await other.cdp("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36 MicroMessenger/8.0" });
  await other.open(request.body.url);
  assert.match(await other.text(), /请换到系统浏览器打开/);
});
