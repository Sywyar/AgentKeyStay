import { MODES, type AccessRequest, type Action, type Device, type Grant, type LogEvent, type Mode, type Modes, type Passkey, type PushSubscriptionRecord, type Rules, type Settings } from "../core/types.ts";
import { listed } from "../core/events.ts";
import { subjectsOf, summary } from "../core/grants.ts";
import { modeOf, ownModes } from "../core/rules.ts";
import { CHOICES, limitsOf } from "../handoff/store.ts";
import { html, type Html } from "./html.ts";
import { requestTone, source } from "./focus.ts";
import { icon, type Icon } from "./icons.ts";
import { askButton, managePage, messageSlot, modeChip, status, time, type Page } from "./layout.ts";
import { duration, fill, texts, type Text } from "./text.ts";

export type Dashboard = {
  settings: Settings;
  grants: Grant[];
  pending: AccessRequest[];
  devices: Device[];
  passkeys: Passkey[];
  rules: Rules;
  push: PushSubscriptionRecord[];
  events: LogEvent[];
  /** Nothing has been signed yet. */
  isNew: boolean;
};

export type ManageContext = Page & { now: number; off: boolean; pushKey: boolean; github: boolean; origin: string; android: { id: string; repository: string } | null };

const intent = (value: object) => JSON.stringify(value);

export function signingState(d: Dashboard, page: ManageContext, t: Text): Html | null {
  const m = t.manage;
  if (page.off) return html`<section class="banner risk"><h2>${m.off}</h2><code>SIGNING=off</code></section>`;
  if (!d.settings.paused) return null;
  return html`<section class="banner risk"><h2>${m.paused}</h2><button class="button light" data-intent="${intent({ kind: "signing.resume" })}">${m.resume}</button></section>`;
}

export function rack(d: Dashboard, page: ManageContext, t: Text): Html {
  const m = t.manage;
  const usable = d.settings.paused || page.off ? [] : d.grants;
  return html`<section class="rack" aria-labelledby="rack"><h1 class="section" id="rack">${m.rackTitle}</h1>
<ul class="hooks">${usable.map((g) => {
    const left = g.expiresAt - page.now;
    return html`<li class="tag small ${requestTone(g)}"><header>
<h2>${listed(subjectsOf(g).map(({ repository }) => repository.split("/")[1] ?? repository))}</h2><p>${g.subject.tag ?? (summary(g).branch || m.actions.handoff)}</p></header>
<div class="tag-body"><p class="who">${icon(source(g))}${g.client}</p>
<progress max="${g.expiresAt - g.createdAt}" value="${left}" aria-hidden="true"></progress>
<p class="split"><span>${fill(m.left, { time: duration(left, page.lang) })}</span>${g.type !== "handoff" && html`<span>${fill(m.signed, { n: g.signed })}</span>`}</p>
${askButton(m.revoke, `/api/grants/${g.id}/revoke`, m.revokeAsk)}</div></li>`;
  })}
${usable.length === 0 && html`<li class="ghost"><p>${m.rackEmpty}</p></li>`}</ul></section>`;
}

function entry(e: LogEvent, t: Text): Html {
  const d = e.detail;
  const label = t.events[e.kind === "request.approved" && d.auto === true ? "request.approved.auto" : e.kind] ?? e.kind;
  const facts = [
    d.client ?? d.name,
    d.paired === false && t.request.unpaired,
    d.all === true && t.manage.allRepositories,
    d.repository,
    d.tag ?? d.branch,
    d.handoff,
    typeof d.version === "number" && fill(t.handoff.version, { n: d.version }),
    typeof d.commit === "string" && d.commit.slice(0, 7),
    typeof d.action === "string" && t.manage.actions[d.action as Action],
    typeof d.access === "string" && t.manage.access[d.access as keyof Text["manage"]["access"]],
    typeof d.mode === "string" && (d.mode === "follow" ? t.manage.followAll : t.manage.modes[d.mode as Mode]),
  ].filter((fact) => typeof fact === "string" && fact !== "");
  return html`<li class="${alarming.has(e.kind) ? "alarm" : ""}"><b>${label}</b><span>${facts.join(" · ")}</span>${time(e.at)}</li>`;
}

const alarming = new Set(["record.invalid", "signing.paused"]);
const log = (events: LogEvent[], t: Text) => events.length ? html`<ol class="log">${events.map((e) => entry(e, t))}</ol>` : messageSlot(t.manage.logEmpty);

export const pendingRequests = (d: Dashboard, t: Text): Html | false =>
  d.pending.length > 0 && html`<section><h2 class="section">${t.manage.pending}</h2><ul class="rows">${d.pending.map((r) => html`<li class="todo">${icon(source(r))}<div><b>${summary(r).repository}</b><p>${r.subject.tag ?? (summary(r).branch || t.manage.actions.handoff)} · ${r.client}</p></div><span class="mono">${r.subject.app?.version ?? r.code}</span><a class="button primary" href="/r/${r.id}">${t.manage.open}</a></li>`)}</ul></section>`;

/** How complete the service is. A tile that needs the owner says what to do. */
function tiles(d: Dashboard, page: ManageContext, t: Text): Html {
  const m = t.manage;
  const list: [shape: Icon, label: string, href: string, value: string | number, todo: string | false][] = [
    ["repository", "GitHub", "/manage/github", page.github ? m.connected : m.notConnected, !page.github && m.connectGitHub],
    ["computer", m.nav.computers, "/manage/computers", d.devices.length, d.devices.length === 0 && m.pairFirst],
    ["key", m.passkeys, "/manage/settings", d.passkeys.length, d.passkeys.length < 2 && m.addSecond],
    ...(page.pushKey ? [["phone", m.push, "/manage/settings#push", d.push.length || m.pushOff, d.push.length === 0 && m.pushHere] satisfies [Icon, string, string, string | number, string | false]] : []),
  ];
  return html`<section><h2 class="section">${m.state}</h2><ul class="tiles">${list.map(([shape, label, href, value, todo]) =>
    html`<li><a class="${todo ? "todo" : ""}" href="${href}"><span class="what">${icon(shape)}${label}</span><b>${value}</b>${todo && html`<span class="chip">${todo}</span>`}</a></li>`)}</ul></section>`;
}

export function overviewPage(page: ManageContext, d: Dashboard): Html {
  const t = texts[page.lang];
  const m = t.manage;
  return managePage(page, "overview", html`${signingState(d, page, t)}
${!page.github && html`<section class="banner waiting"><h2>${m.noGitHub}</h2><a class="button light" href="/manage/github">${m.connectGitHub}</a></section>`}
${pendingRequests(d, t)}
${rack(d, page, t)}
${status}
${tiles(d, page, t)}
<section><div class="section-head"><h2 class="section">${m.recent}</h2>${d.events.length > 0 && html`<a href="/manage/log">${m.all}</a>`}</div>${log(d.events.slice(0, 8), t)}</section>`);
}

const LONG_UNUSED = 30 * 86400;

export function computersPage(page: ManageContext, d: Dashboard): Html {
  const t = texts[page.lang];
  const m = t.manage;
  return managePage(page, "computers", html`<h1>${m.nav.computers}</h1>
${d.devices.length > 0 && html`<ul class="rows">${d.devices.map((c) => html`<li>${icon("computer")}<div><b>${c.name}</b>${page.now - c.lastUsedAt > LONG_UNUSED && html`<span class="chip chip-flag">${m.unused}</span>`}<p>${c.system} · ${m.lastUsed} ${time(c.lastUsedAt)}</p></div>
${askButton(m.remove, `/api/devices/${c.id}/remove`, fill(m.removeDeviceAsk, { name: c.name }))}</li>`)}</ul>`}
${status}
<section><h2 class="section">${m.pairAnother}</h2><div class="panel"><div class="row"><code id="pair">npx agentkeystay pair --global --server ${page.origin}</code><button class="button plain" data-copy="pair">${t.client.copyCommand}</button></div></div></section>`);
}

const always: Action[] = ["branch", "default_branch", "temporary", "workflow", "initial", "tag", "handoff"];
/** The rule for packages appears with the app that it is for. */
const actionsOn = (page: ManageContext): Action[] => (page.android ? [...always, "package"] : always);

/** What follows from "auto", in a few words. It appears as soon as that is chosen. */
const risk = (action: Action, t: Text) => t.manage.risks[action] && html`<span class="chip chip-flag risk">${t.manage.risks[action]}</span>`;

/** The script fills in what applies to a selection. */
function ruleForm(title: Html, modes: Modes | null, page: "all" | "some", t: Text, all: Modes, actions: Action[]): Html {
  const m = t.manage;
  return html`<section class="repo" data-rules="${JSON.stringify(all)}" data-for="${page}">${title}<div class="panel">${actions.map((action) =>
    html`<fieldset class="rule" data-action="${action}"${modes ? "" : html` disabled`}><legend><span>${m.actions[action]}</span>${page === "some" && html`<span class="chip" data-mixed hidden>${m.mixed}</span>`}${risk(action, t)}</legend>
<div class="choices">${MODES.map((mode) => html`<label><input type="radio" name="${action}" value="${mode}"${modes?.[action] === mode ? html` checked` : ""}><span>${m.modes[mode]}</span></label>`)}</div></fieldset>`)}</div>
<div class="actions"><button class="button primary" data-save data-go="/manage/rules" hidden>${m.save}</button>${page === "some" && html`<button class="button plain" data-follow data-go="/manage/rules" hidden>${m.followAll}</button>`}</div>${status}</section>`;
}

const scopes = (current: "all" | "some", t: Text) => {
  const m = t.manage;
  const link = (name: typeof current, href: string, label: string) => html`<a href="${href}"${name === current ? html` aria-current="page"` : ""}>${label}</a>`;
  return html`<h1>${m.nav.rules}</h1><nav class="scopes" aria-label="${m.nav.rules}">${link("all", "/manage/rules", m.allRepositories)}${link("some", "/manage/repositories", m.someRepositories)}</nav>`;
};

const modesForAll = (rules: Rules, actions: Action[]): Modes => Object.fromEntries(actions.map((action) => [action, modeOf(rules, action, "")]));

export function rulesPage(page: ManageContext, d: Dashboard): Html {
  const t = texts[page.lang];
  const m = t.manage;
  const actions = actionsOn(page);
  const all = modesForAll(d.rules, actions);
  // Repositories that were set together are shown together.
  const groups = new Map<string, { ids: string[]; names: string[]; modes: Modes }>();
  for (const [id, { name, modes }] of Object.entries(d.rules.repositories).sort(([, a], [, b]) => a.name.localeCompare(b.name))) {
    const key = JSON.stringify(actions.map((action) => modes[action]));
    const group = groups.get(key) ?? { ids: [], names: [], modes };
    groups.set(key, group);
    group.ids.push(id);
    group.names.push(name);
  }
  return managePage(page, "rules", html`${scopes("all", t)}${ruleForm(html`<h2 class="section">${m.everywhere}</h2>`, all, "all", t, all, actions)}
${groups.size > 0 && html`<section><h2 class="section">${m.ownRules}</h2><ul class="rows">${[...groups.values()].map(({ ids, names, modes }) => html`<li>${icon("repository")}<div><b>${names.slice(0, 4).join(", ")}${names.length > 4 && ` +${names.length - 4}`}</b>
<p class="modes">${actions.filter((action) => modes[action]).map((action) => html`<span>${m.actions[action]} ${modeChip(modes[action]!, t)}${modes[action] === "auto" && risk(action, t)}</span>`)}</p></div><a class="button plain" href="/manage/repositories?r=${ids.join(".")}">${m.change}</a></li>`)}</ul></section>`}`);
}

/** One set of rules for any number of repositories. The list is null when GitHub did not answer. */
export function repositoriesPage(page: ManageContext, d: Dashboard, list: { id: string; name: string }[] | null, chosen: string[]): Html {
  const t = texts[page.lang];
  const m = t.manage;
  const actions = actionsOn(page);
  const names = new Map(Object.entries(d.rules.repositories).map(([id, { name }]) => [id, name]));
  if (!list) for (const subject of [...d.grants, ...d.pending].flatMap(subjectsOf)) names.set(String(subject.repositoryId), subject.repository);
  for (const { id, name } of list ?? []) names.set(id, name);
  const sorted = [...names].sort(([, a], [, b]) => a.localeCompare(b));
  const problem = list === null && html`<p class="alert">${t.github.unknown}</p>`;
  if (!sorted.length)
    return managePage(page, "rules", html`${scopes("some", t)}${problem || html`<section class="slot"><p>${t.github.none}</p><a class="button plain" href="/manage/github">${page.github ? t.github.choose : m.connectGitHub}</a></section>`}`, t.github.choose);
  return managePage(page, "rules", html`${scopes("some", t)}${problem}<div class="pick"><section class="picker">
<input type="search" data-search placeholder="${m.search}" aria-label="${m.search}" autocomplete="off">
<div class="panel"><label class="check all"><input type="checkbox" data-all><span>${m.selectAll}</span></label>
<ul>${sorted.map(([id, name]) => {
    const own = ownModes(d.rules, id);
    return html`<li><label class="check"><input type="checkbox" value="${id}" data-repository="${JSON.stringify({ name, modes: own })}"${chosen.includes(id) ? html` checked` : ""}><span>${name}</span>${Object.keys(own).length > 0 && html`<span class="chip">${m.ownRules}</span>`}</label></li>`;
  })}</ul></div></section>
${ruleForm(html`<h2 class="section" data-chosen data-template="${m.chosen}" aria-live="polite">${fill(m.chosen, { n: 0 })}</h2>`, null, "some", t, modesForAll(d.rules, actions), actions)}</div>`, t.github.choose);
}

export function logPage(page: ManageContext, d: Dashboard): Html {
  const t = texts[page.lang];
  return managePage(page, "log", html`<h1>${t.manage.logTitle}</h1>${log(d.events, t)}`, t.manage.nav.log);
}

/** A row that needs the owner has the same mark as a tile on the overview. */
const row = (shape: Icon, body: Html, action: Html | false, todo = false) => html`<div class="row${todo ? " todo" : ""}">${icon(shape)}<div>${body}</div>${action}</div>`;

/** What can be chosen for handoffs. It is saved at once. */
function handoffSettings(settings: Settings, t: Text): Html {
  const q = t.handoff;
  const limits = limitsOf(settings);
  const names = { count: (n: number) => fill(q.many, { n }), versions: (n: number) => fill(q.count, { n }), days: (n: number) => (n === 0 ? q.never : n === 365 ? q.year : fill(q.days, { n })), size: (n: number) => `${n} KB` };
  const icons = { count: "note", versions: "commit", days: "clock", size: "release" } as const;
  return html`<section><h2 class="section">${t.manage.nav.handoff}</h2><div class="panel">${(["count", "versions", "days", "size"] as const).map((name) =>
    html`<label class="row">${icon(icons[name])}<span>${q.limits[name]}</span><select autocomplete="off" data-choice="/api/handoff/settings" data-name="${name}">${CHOICES[name].map((n) =>
      html`<option value="${n}"${n === limits[name] ? " selected" : ""}>${names[name](n)}</option>`)}</select></label>`)}</div>${status}</section>`;
}

/**
 * Adds a device that has no passkey yet. The script fills in the link, and later the code. The name stays in place
 * between the two, so that it can be typed at any time.
 */
const inviteDialog = (t: Text) => html`<dialog id="invite">
<div data-step="open"><h2 tabindex="-1" autofocus>${t.manage.openThere}</h2><svg class="qr" role="img" aria-label="${t.manage.qr}"><path/></svg><span class="sr" id="invite-link"></span></div>
<div data-step="waiting" hidden><h2>${t.manage.acceptTitle}</h2><p>${t.manage.acceptCompare}</p><p class="code" data-code></p><p class="chip" data-device></p></div>
<label class="nameplate"><span>${t.manage.newName}</span><input id="invite-name" maxlength="60" autocomplete="off" placeholder="${t.manage.autoName}"></label>
<div class="actions" data-step="open"><button class="button plain" data-dismiss>${t.client.cancel}</button><button class="button primary" data-copy="invite-link">${t.client.copy}</button></div>
<div class="actions" data-step="waiting" hidden><button class="button plain" data-dismiss>${t.request.reject}</button><button class="button primary" data-accept data-name-from="invite-name">${t.manage.accept}</button></div>
${status}<p class="waits" data-left data-template="${t.request.waits}"></p></dialog>`;

const renameDialog = (t: Text) => html`<dialog id="rename"><form method="dialog"><h2>${t.manage.rename}</h2>
<label class="nameplate"><span>${t.manage.newName}</span><input maxlength="60" autocomplete="off" required autofocus></label>
<div class="actions"><button type="button" class="button plain" data-dismiss>${t.client.cancel}</button><button class="button primary">${t.manage.saveName}</button></div>
${status}</form></dialog>`;

export function settingsPage(page: ManageContext, d: Dashboard): Html {
  const t = texts[page.lang];
  const m = t.manage;
  const only = d.passkeys.length < 2;
  const { paused } = d.settings;
  const noneYet = page.pushKey && d.push.length === 0;
  const testButton = (url: Html | string) => html`<button class="button plain" ${url} data-done="${t.client.pushSent}">${m.pushTest}</button>`;
  return managePage(page, "settings", html`<h1>${m.nav.settings}</h1>
<section><h2 class="section">${m.passkeys}</h2><div class="panel">
<ul class="rows">${d.passkeys.map((k) => html`<li>${icon("key")}<div><button class="rename" data-rename="${k.id}"><b>${k.name}</b>${icon("pencil")}<span class="sr">${m.rename}</span></button><span class="chip">${k.synced ? m.synced : m.bound}</span><p>${m.lastUsed} ${time(k.lastUsedAt)}</p></div>
${!only && html`<button class="button plain" data-intent="${intent({ kind: "passkey.remove", passkeyId: k.id })}" data-ask="${fill(m.removePasskeyAsk, { name: k.name })}">${m.remove}</button>`}</li>`)}</ul>
<div class="row add" data-needs-passkey>${icon("plus")}<input id="passkey-name" maxlength="60" autocomplete="off" data-device-name aria-label="${m.newName}" placeholder="${m.newName}">
<button class="button plain" data-intent="${intent({ kind: "passkey.add" })}" data-name-from="passkey-name">${m.addPasskey}</button></div>
${row("phone", html`<b>${m.otherDevice}</b>`, html`<button class="button ${only ? "primary" : "plain"}" data-invite>${m.showLink}</button>`, only)}</div>${status}
${inviteDialog(t)}${renameDialog(t)}</section>
<section><h2 class="section">GitHub</h2><div class="panel">${row("repository", html`<b>${page.github ? m.connected : m.notConnected}</b>`,
    html`<a class="button ${page.github ? "plain" : "primary"}" href="/manage/github">${page.github ? m.openGitHub : m.connectGitHub}</a>`, !page.github)}</div></section>
${page.android && html`<section><h2 class="section">Android</h2><div class="panel">${row("phone", html`<b>${page.android.id}</b><p>${page.android.repository}</p>`, false)}</div></section>`}
<section id="push" data-push="${page.pushKey ? "ready" : "disabled"}"><h2 class="section">${m.push}</h2><div class="panel">
${row("bell", html`<b>${m.thisDevice}</b><p data-push-state>${page.pushKey ? m.pushState.checking : m.pushState.disabled}</p>`,
    html`<div class="actions"><button class="button ${noneYet ? "primary" : "plain"}" data-push-on hidden>${m.pushOn}</button>${testButton(html`data-push-test hidden`)}<button class="button plain" data-push-off hidden>${m.pushStop}</button></div>`, noneYet)}
<ol class="steps row" data-push-steps hidden>${m.homeSteps.map((s) => html`<li>${s}</li>`)}</ol>
${d.push.length > 0 && html`<ul class="rows">${d.push.map((s) => html`<li data-push-id="${s.id}">${icon("phone")}<div><b>${s.name}</b><p>${m.added} ${time(s.createdAt)}</p></div>
<div class="actions">${testButton(html`data-post="/api/push/${s.id}/test"`)}<button class="button plain" data-post="/api/push/${s.id}/remove">${m.remove}</button></div></li>`)}</ul>
<label class="row">${icon("cloud")}<span>${m.pushUnpaired}</span><input type="checkbox" role="switch" autocomplete="off" data-switch="/api/push/unpaired"${d.settings.notifyUnpaired ? " checked" : ""}></label>`}</div>${status}</section>
${handoffSettings(d.settings, t)}
<section><h2 class="section">${m.signing}</h2><div class="panel">${page.off ? row("sign", html`<b>${m.off}</b>`, html`<code>SIGNING=off</code>`, true)
    : paused ? row("sign", html`<b>${m.paused}</b>`, html`<button class="button primary" data-intent="${intent({ kind: "signing.resume" })}">${m.resume}</button>`, true)
    : row("sign", html`<b>${m.running}</b>`, askButton(m.pause, "/api/signing/pause", m.pauseAsk, "danger"))}</div>${status}</section>`);
}
