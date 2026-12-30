import { RULES, type AccessRequest, type Action, type Device, type Grant, type LogEvent, type Passkey, type PushSubscriptionRecord, type Rules, type Settings } from "../core/types.ts";
import { html, type Html } from "./html.ts";
import { requestTone } from "./focus.ts";
import { managePage, status, time, type Page } from "./layout.ts";
import { duration, fill, texts, type Text } from "./text.ts";

export type Dashboard = {
  settings: Settings;
  grants: Grant[];
  pending: AccessRequest[];
  devices: Device[];
  passkeys: Passkey[];
  rules: Rules[];
  push: PushSubscriptionRecord[];
  events: LogEvent[];
};

export type ManageContext = Page & { now: number; off: boolean; pushKey: boolean; github: boolean };

const intent = (value: object) => JSON.stringify(value);
const empty = (title: string, body: Html | string) => html`<div class="empty"><h2>${title}</h2>${typeof body === "string" ? html`<p>${body}</p>` : body}</div>`;

/** A button that asks first, then posts. Only for changes that reduce access. */
const askButton = (label: string, url: string, title: string, note: string, kind = "plain") =>
  html`<button class="button ${kind}" data-post="${url}" data-ask="${title}" data-ask-note="${note}">${label}</button>`;

function signingState(d: Dashboard, page: ManageContext, t: Text): Html | null {
  const m = t.manage;
  if (page.off) return html`<section class="banner risk"><div><h2>${m.off}</h2><p>${m.offNote}</p></div></section>`;
  if (!d.settings.paused) return null;
  return html`<section class="banner risk"><div><h2>${m.paused}</h2><p>${m.pausedNote}</p></div>
<button class="button light" data-intent="${intent({ kind: "signing.resume" })}">${m.resume}</button></section>`;
}

function rack(d: Dashboard, page: ManageContext, t: Text): Html {
  const m = t.manage;
  const usable = d.settings.paused || page.off ? [] : d.grants;
  return html`<section class="rack" aria-labelledby="rack"><h1 id="rack">${m.rackTitle}</h1>
<ul class="hooks">${usable.map((g) => html`<li class="tag small ${requestTone(g)}"><header>
<h2>${g.subject.repository.split("/")[1] ?? g.subject.repository}</h2><p>${g.subject.tag ?? g.subject.branch}</p></header>
<div class="tag-body"><p>${g.client}</p><p class="soft">${fill(m.left, { time: duration(g.expiresAt - page.now, page.lang) })} · ${fill(m.signed, { n: g.signed })}</p>
${askButton(m.revoke, `/api/grants/${g.id}/revoke`, m.revokeAsk, m.revokeNote)}</div></li>`)}
${usable.length === 0 && html`<li class="bare"><h2>${m.rackEmpty}</h2><p>${m.rackEmptyNote}</p></li>`}</ul></section>`;
}

function entry(e: LogEvent, t: Text): Html {
  const d = e.detail;
  const label = t.events[e.kind === "request.approved" && d.auto === true ? "request.approved.auto" : e.kind] ?? e.kind;
  const facts = [
    d.client ?? d.name,
    d.repository,
    d.tag ?? d.branch,
    typeof d.commit === "string" && d.commit.slice(0, 7),
    typeof d.action === "string" && t.manage.actions[d.action as Action],
    typeof d.access === "string" && t.manage.access[d.access as keyof Text["manage"]["access"]],
    typeof d.mode === "string" && t.manage.modes[d.mode as keyof Text["manage"]["modes"]],
  ].filter((fact) => typeof fact === "string" && fact !== "");
  return html`<li class="${alarming.has(e.kind) ? "alarm" : ""}"><b>${label}</b><span>${facts.join(" · ")}</span>${time(e.at)}</li>`;
}

const alarming = new Set(["record.invalid", "signing.paused"]);
const log = (events: LogEvent[], t: Text) => html`<ol class="log">${events.map((e) => entry(e, t))}</ol>`;

export function overviewPage(page: ManageContext, d: Dashboard): Html {
  const t = texts[page.lang];
  const m = t.manage;
  const tips = [
    d.passkeys.length < 2 && { title: m.tipPasskey, note: m.tipPasskeyNote },
    page.pushKey && d.push.length === 0 && { title: m.tipPush, note: m.tipPushNote },
  ].filter((tip) => !!tip);
  return managePage(page, "overview", html`${signingState(d, page, t)}
${!page.github && html`<section class="banner waiting"><div><h2>${m.noGitHub}</h2><p>${m.noGitHubNote}</p></div><a class="button light" href="/manage/github">${m.connectGitHub}</a></section>`}
${d.pending.length > 0 && html`<section><h2 class="section">${m.pending}</h2><ul class="rows">${d.pending.map((r) => html`<li><div><b>${r.subject.repository}</b><p class="soft">${r.subject.tag ?? r.subject.branch} · ${r.client} · <span class="mono">${r.code}</span></p></div><a class="button primary" href="/r/${r.id}">${m.open}</a></li>`)}</ul></section>`}
${rack(d, page, t)}
${status}
${tips.length > 0 && html`<section><h2 class="section">${m.tips}</h2><ul class="rows">${tips.map((tip) => html`<li><div><b>${tip.title}</b><p class="soft">${tip.note}</p></div><a class="button plain" href="/manage/settings">${m.go}</a></li>`)}</ul></section>`}
<section><div class="section-head"><h2 class="section">${m.recent}</h2><a href="/manage/log">${m.all}</a></div>${d.events.length ? log(d.events.slice(0, 8), t) : html`<p class="soft">${m.logEmpty}</p>`}</section>`);
}

export function computersPage(page: ManageContext, d: Dashboard): Html {
  const t = texts[page.lang];
  const m = t.manage;
  return managePage(page, "computers", html`<h1>${m.nav.computers}</h1><p class="lead">${m.computersNote}</p>
${d.devices.length ? html`<ul class="rows">${d.devices.map((c) => html`<li><div><b>${c.name}</b><p class="soft">${c.system} · ${m.lastUsed} ${time(c.lastUsedAt)}</p></div>
${askButton(m.remove, `/api/devices/${c.id}/remove`, fill(m.removeDeviceAsk, { name: c.name }), m.removeDeviceNote)}</li>`)}</ul>`
    : empty(m.computersEmpty, html`<p>${m.computersEmptyNote}</p><pre><code>npx agentkeystay pair</code></pre>`)}
${status}`);
}

const actionOrder: Action[] = ["branch", "default_branch", "temporary", "workflow", "initial", "tag"];

export function rulesPage(page: ManageContext, d: Dashboard): Html {
  const t = texts[page.lang];
  const m = t.manage;
  const repositories = new Map<string, string>();
  for (const x of [...d.grants, ...d.pending]) repositories.set(String(x.subject.repositoryId), x.subject.repository);
  for (const r of d.rules) repositories.set(r.id, r.repository);
  const sorted = [...repositories].sort((a, b) => a[1].localeCompare(b[1]));
  return managePage(page, "rules", html`<h1>${m.nav.rules}</h1><p class="lead">${m.rulesNote}</p>
${sorted.length ? sorted.map(([id, name]) => {
    const modes = d.rules.find((r) => r.id === id)?.modes ?? {};
    return html`<section class="repo"><h2>${name}</h2>${actionOrder.map((action) => {
      const now = modes[action] ?? RULES[action].default;
      return html`<fieldset class="rule" data-rule="${intent({ kind: "rule.set", repositoryId: id, action })}"><legend>${m.actions[action]}</legend>
<div class="choices">${RULES[action].choices.map((mode) => html`<label><input type="radio" name="${id}-${action}" value="${mode}"${mode === now ? html` checked` : ""}><span>${m.modes[mode]}</span></label>`)}</div>
<button class="button primary" hidden>${m.save}</button>${status}</fieldset>`;
    })}</section>`;
  }) : empty(m.rulesEmpty, m.rulesEmptyNote)}`);
}

export function logPage(page: ManageContext, d: Dashboard): Html {
  const t = texts[page.lang];
  const m = t.manage;
  return managePage(page, "log", html`<h1>${m.nav.log}</h1><p class="lead">${m.logNote}</p>${d.events.length ? log(d.events, t) : empty(m.logEmpty, "")}`);
}

export function settingsPage(page: ManageContext, d: Dashboard): Html {
  const t = texts[page.lang];
  const m = t.manage;
  const only = d.passkeys.length < 2;
  return managePage(page, "settings", html`<h1>${m.nav.settings}</h1>
<section><h2 class="section">${m.passkeys}</h2><p class="lead">${m.passkeysNote}</p>
<ul class="rows">${d.passkeys.map((k) => html`<li><div><b>${k.name}</b><p class="soft">${k.synced ? m.synced : m.bound} · ${m.lastUsed} ${time(k.lastUsedAt)}</p></div>
${only ? html`<span class="soft">${m.lastPasskey}</span>` : html`<button class="button plain" data-intent="${intent({ kind: "passkey.remove", passkeyId: k.id })}" data-ask="${fill(m.removePasskeyAsk, { name: k.name })}" data-ask-note="${m.removePasskeyNote}">${m.remove}</button>`}</li>`)}</ul>
<div class="add" data-needs-passkey><label class="field">${m.newName}<input id="passkey-name" maxlength="60" autocomplete="off" data-device-name></label>
<button class="button primary" data-intent="${intent({ kind: "passkey.add" })}" data-name-from="passkey-name">${m.addPasskey}</button></div>
<p class="soft">${m.addPasskeyNote}</p>${status}</section>
<section><h2 class="section">GitHub</h2><p class="lead">${page.github ? m.gitHubNote : m.noGitHubNote}</p>
<div class="actions start"><a class="button ${page.github ? "plain" : "primary"}" href="/manage/github">${page.github ? m.openGitHub : m.connectGitHub}</a></div></section>
<section id="push" data-push="${page.pushKey ? "ready" : "disabled"}" data-push-ids="${d.push.map((s) => s.id).join(" ")}"><h2 class="section">${m.push}</h2><p class="lead">${m.pushNote}</p>
<p data-push-state>${page.pushKey ? m.pushState.checking : m.pushState.disabled}</p>
<ol class="steps" data-push-steps hidden>${m.homeSteps.map((s) => html`<li>${s}</li>`)}</ol>
<div class="actions start"><button class="button primary" data-push-on hidden>${m.pushHere}</button><button class="button plain" data-push-off hidden>${m.pushOffHere}</button></div>${status}
${d.push.length > 0 && html`<h3>${m.pushDevices}</h3><ul class="rows">${d.push.map((s) => html`<li><div><b>${s.name}</b><p class="soft">${m.added} ${time(s.createdAt)}</p></div>
<div class="actions"><button class="button plain" data-post="/api/push/${s.id}/test" data-done="${t.client.pushSent}">${m.pushTest}</button><button class="button plain" data-post="/api/push/${s.id}/remove">${m.remove}</button></div></li>`)}</ul>`}</section>
<section><h2 class="section">${m.pause2}</h2><p class="lead">${m.pauseSection}</p>
${d.settings.paused || page.off ? signingState(d, page, t) : html`<div class="actions start">${askButton(m.pause, "/api/signing/pause", m.pauseAsk, m.pauseNote, "danger")}</div>`}${status}</section>`);
}
