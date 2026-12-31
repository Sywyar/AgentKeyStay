import { subjectsOf } from "../core/grants.ts";
import { modeOf } from "../core/rules.ts";
import type { AccessRequest, AppBuild, Language, Pairing, Rules } from "../core/types.ts";
import { html, type Html } from "./html.ts";
import { icon, type Icon } from "./icons.ts";
import { asset, focusPage, line, modeChip, status, tag, type Page, type Tone } from "./layout.ts";
import { duration, fill, texts, type Text } from "./text.ts";

const intent = (value: object) => JSON.stringify(value);

/** The question comes first, because the answer decides about everything below. */
const codeBlock = (code: string, question: string) => html`<p class="label">${question}</p>
<p class="code" aria-label="${code.split("").join(" ")}">${code}</p>`;

/** GitHub has confirmed who asks, so there is no code to compare. The version is what the owner recognizes. */
const appBlock = ({ id, version, build }: AppBuild) => html`<p class="label">${id}</p>
<p class="code version">${version} <small>(${build})</small></p>`;

const fact = (shape: Icon, label: string, value: Html | string) => html`<div><dt title="${label}">${icon(shape)}<span class="sr">${label}</span></dt><dd>${value}</dd></div>`;

export const requestTone = (r: Pick<AccessRequest, "type" | "subject">): Tone =>
  (r.type !== "git.branch" && r.type !== "handoff") || r.subject.permissions.includes("workflow") ? "risk" : "waiting";

function requestTitle(r: AccessRequest, t: Text) {
  if (r.type === "android.package") return t.request.title.package;
  if (r.type === "git.tag") return t.request.title.tag;
  if (r.type === "git.initial") return t.request.title.initial;
  if (r.type === "handoff") return t.request.title.handoff;
  if (r.subject.permissions.includes("workflow")) return t.request.title.workflow;
  return r.others ? t.request.title.several : t.request.title.branch;
}

/** Where a request comes from. */
export const source = ({ deviceId, run }: Pick<AccessRequest, "deviceId" | "run">): Icon => (run ? "workflow" : deviceId ? "computer" : "cloud");

const sender = (r: AccessRequest, { request: q }: Text) => r.run
  ? fact("workflow", q.from, html`<a href="https://github.com/${r.subject.repository}/actions/runs/${r.run}" target="_blank" rel="noopener">${r.client}</a>`)
  : fact(r.deviceId ? "computer" : "cloud", q.from, html`<b>${r.client}</b> <span class="chip ${r.deviceId ? "" : "chip-flag"}">${r.deviceId ? q.paired : q.unpaired}</span>`);

function facts(r: AccessRequest, t: Text, lang: Language, signedIn: boolean, signed = 0): Html {
  const { subject: s } = r;
  const q = t.request;
  // Anyone can send a request without a paired computer and open its page. Commit details come from
  // GitHub, so they are for the owner only.
  const known = signedIn || r.deviceId !== null || r.run !== undefined;
  const latest = !known && r.type !== "git.initial"
    ? html`<a href="/?next=/r/${r.id}">${q.signInToSee}</a>`
    : s.head ? html`<code>${s.head.slice(0, 7)}</code> ${s.headTitle ?? ""}` : r.type === "git.initial" ? q.empty : q.newBranch;
  if (s.app) return html`<dl class="facts">
${fact("repository", q.repository, html`<b>${s.repository}</b>`)}
${fact("tag", q.tag, html`<b>${s.tag}</b>`)}
${fact("commit", q.pointsTo, latest)}
${sender(r, t)}
</dl>`;
  const all = subjectsOf(r);
  if (all.length > 1)
    return html`<dl class="facts">
${sender(r, t)}
${!known && fact("commit", q.latest, latest)}
${fact("clock", q.lasts, duration(r.duration, lang))}
${signed > 0 && fact("sign", q.powers.sign!, fill(t.manage.signed, { n: signed }))}
</dl>
<h2>${fill(q.repositories, { n: all.length })}</h2>
<ul class="rows places">${all.map((one) => html`<li>${icon("repository")}<div><b>${one.repository}</b> <span class="chip">${one.private ? q.private : q.public}</span>
<p>${one.branch}${one.defaultBranch ? html` <span class="chip">${q.defaultBranch}</span>` : ""}</p>${known && html`
<p>${one.head ? html`<code>${one.head.slice(0, 7)}</code> ${one.headTitle ?? ""}` : q.newBranch}</p>`}</div></li>`)}</ul>`;
  return html`<dl class="facts">
${sender(r, t)}
${fact("repository", q.repository, html`<b>${s.repository}</b> <span class="chip">${s.private ? q.private : q.public}</span>`)}
${s.tag ? fact("tag", q.tag, html`<b>${s.tag}</b>`) : null}
${s.branch !== "" && html`${fact("branch", q.branch, html`<b>${s.branch}</b>${s.defaultBranch ? html` <span class="chip">${q.defaultBranch}</span>` : ""}`)}
${fact("commit", s.tag ? q.pointsTo : q.latest, latest)}`}
${fact("clock", q.lasts, duration(r.duration, lang))}
${signed > 0 && fact("sign", q.powers.sign!, fill(t.manage.signed, { n: signed }))}
</dl>`;
}

type Power = [shape: Icon, label: string, state: "on" | "hot" | "off"];

/** What the agent gets, and what it does not get. */
function powers({ type, subject: { permissions } }: AccessRequest, t: Text): Html {
  const q = t.request;
  const has = (p: "sign" | "push" | "workflow" | "handoff") => permissions.includes(p);
  const list: Power[] = type === "android.package" ? [["sign", q.powers.package!, "on"], ["phone", q.update, "hot"]]
    : type === "handoff" ? [["note", q.powers.handoff!, "on"]]
    : type === "git.tag" ? [["tag", q.powers.tag!, "on"], ["release", q.release, "hot"]]
    : [
        ["sign", type === "git.initial" ? q.signOnce : q.powers.sign!, has("sign") ? "on" : "off"],
        ["push", q.powers.push!, has("push") ? "on" : "off"],
        ["workflow", q.powers.workflow!, has("workflow") ? "hot" : "off"],
        ...(has("workflow") ? [["key", q.secrets, "hot"] satisfies Power] : []),
        ...(has("handoff") ? [["note", q.powers.handoff!, "on"] satisfies Power] : []),
      ];
  return html`<h2>${type === "android.package" ? q.allows : q.can}</h2><ul class="powers">${list.map(([shape, label, state]) => html`<li class="${state}">${icon(shape)}${state === "off" ? html`<span class="sr">${q.cannot} </span><s>${label}</s>` : label}</li>`)}</ul>`;
}

/** Taking something back needs no passkey check of its own, only a signed-in owner. */
const undo = (label: string, url: string, signedIn: boolean) =>
  html`<div class="actions"><button class="button plain" data-post="${url}"${signedIn ? "" : html` data-sign-in`}>${label}</button></div>`;

/** Nothing is left to do. The script turns this into a countdown right after a decision, where the browser lets a page close itself. */
const closing = ({ close }: Text) =>
  html`<p class="waits" data-close data-template="${close.counts}"><span>${close.ready}</span> <button class="quiet" hidden>${close.stay}</button></p>`;

export function requestPage(page: Page, r: AccessRequest | null, paused: boolean, signedIn: boolean, outcome: { live: boolean; signed: number } | null = null): Html {
  const t = texts[page.lang];
  const q = t.request;
  if (!r) return messagePage(page, "closed", q.missing);

  if (r.status !== "pending") {
    const title = outcome && !outcome.live ? q.ended : !r.subject.app ? q[r.status] : { approved: q.packageApproved, rejected: q.rejected, expired: q.rerun }[r.status];
    return focusPage(page, title, tag(outcome?.live ? "done" : "closed", html`<h1>${title}</h1>`,
      html`${facts(r, t, page.lang, signedIn, outcome?.signed)}
${outcome?.live && undo(q.undo, `/api/grants/${r.id}/revoke`, signedIn)}
${status}
${r.status !== "expired" && closing(t)}`));
  }

  const title = requestTitle(r, t);
  return focusPage(page, title, tag(requestTone(r), html`<h1>${title}</h1>${r.subject.app ? appBlock(r.subject.app) : codeBlock(r.code, r.deviceId ? q.compare : q.compareUnpaired)}`,
    html`${facts(r, t, page.lang, signedIn)}
${powers(r, t)}
${r.reason && html`<h2>${q.reason} <span class="chip">${q.unverified}</span></h2><blockquote>${r.reason}</blockquote>`}
${paused ? html`<p class="alert">${q.paused} <a href="/manage">${q.resume}</a></p>` : html`<div class="actions" data-needs-passkey>
<button class="button primary" data-intent="${intent({ kind: "request.approve", requestId: r.id })}">${q.approve}</button>
<button class="button plain" data-post="/api/requests/${r.id}/reject">${q.reject}</button></div>`}
${status}
<p class="waits" data-expires="${r.expiresAt}" data-template="${q.waits}">${fill(q.waits, { time: "15:00" })}</p>`));
}

/** Without a session there are no rules to show: anyone can start a pairing and open its page. */
export function pairingPage(page: Page, p: Pairing | null, rules: Rules | null, paired: boolean): Html {
  const t = texts[page.lang];
  const q = t.pairing;
  const { actions } = t.manage;
  if (!p) return messagePage(page, "closed", q.missing);
  if (p.status === "approved" || p.status === "rejected") {
    const title = p.status === "rejected" ? t.request.rejected : paired ? q.approved : q.removed;
    return focusPage(page, title, tag(paired ? "done" : "closed", html`<h1>${title}</h1>`,
      html`${paired && undo(q.undo, `/api/devices/${p.id}/remove`, rules !== null)}
${status}
${closing(t)}`));
  }
  if (p.status === "expired") return messagePage(page, "closed", q.expired);
  return focusPage(page, q.title, tag("waiting", html`<h1>${q.title}</h1>${codeBlock(p.code, q.compare)}`,
    html`<label class="field">${q.name}<input id="device-name" name="name" value="${p.name}" maxlength="60" autocomplete="off"></label>
<dl class="facts">${fact("computer", q.system, p.system)}</dl>
<h2>${q.after}</h2>
${rules ? html`<dl class="lines">${(["branch", "default_branch", "workflow", "initial", "tag", "handoff"] as const).map((action) => line(actions[action]!, modeChip(modeOf(rules, action, ""), t)))}</dl>` : html`<p><a href="/?next=/p/${p.id}">${t.request.signInToSee}</a></p>`}
<div class="actions" data-needs-passkey>
<button class="button primary" data-intent="${intent({ kind: "device.pair", pairingId: p.id })}" data-name-from="device-name">${q.approve}</button>
<button class="button plain" data-post="/api/pairings/${p.id}/reject">${t.request.reject}</button></div>
${status}`));
}

export function signInPage(page: Page, waiting: boolean, next: string): Html {
  const t = texts[page.lang];
  const q = t.signIn;
  if (waiting) return messagePage(page, "closed", q.waiting);
  return focusPage(page, q.title, tag("waiting", html`<h1>${q.title}</h1>`,
    html`<div class="actions" data-needs-passkey><button class="button primary" data-intent="${intent({ kind: "sign_in" })}" data-go="${next}">${q.button}</button></div>${status}
<p class="waits"><a href="/device">${t.device.none}</a></p>`));
}

const ways: Icon[] = ["person", "finger", "phone", "key"];

export function setupPage(page: Page, open: boolean): Html {
  const t = texts[page.lang];
  const q = t.setup;
  if (!open) return messagePage(page, "closed", t.errorPage.title, { href: "/", text: t.errorPage.home });
  return focusPage(page, q.title, tag("waiting", html`<h1>${q.title}</h1>`,
    html`<div data-needs-passkey><ul class="ways">${q.ways.map((way, i) => html`<li>${icon(ways[i]!)}${way}</li>`)}</ul>
<label class="field">${q.name}<input id="passkey-name" name="name" maxlength="60" autocomplete="off" data-device-name></label>
<div class="actions"><button class="button primary" data-setup data-name-from="passkey-name" data-go="/manage/settings">${q.button}</button></div></div>
${status}
<p class="alert" hidden data-no-code>${q.noCode}</p>`));
}

/** What a new device opens with the link from a signed-in one. The script shows one step at a time. */
export function devicePage(page: Page): Html {
  const t = texts[page.lang];
  const q = t.device;
  const home = html`<a class="button plain" href="/">${q.signIn}</a>`;
  return focusPage(page, q.title, html`<div data-step="open">${tag("waiting", html`<h1>${q.title}</h1>`,
    html`<div data-needs-passkey><label class="field">${t.setup.name}<input id="passkey-name" name="name" maxlength="60" autocomplete="off" data-device-name></label>
<div class="actions"><button class="button primary" data-join data-name-from="passkey-name">${t.setup.button}</button></div></div>
<ol class="steps list" hidden data-no-code>${q.steps.map((one) => html`<li>${one}</li>`)}</ol>
${status}
<div class="actions" data-sign-in-instead hidden>${home}</div>`)}</div>
<div data-step="waiting" hidden>${tag("waiting", html`<h1>${q.confirm}</h1><p class="label">${q.compare}</p><p class="code" data-code></p>`,
    html`<p class="waits" data-left data-template="${t.request.waits}"></p>${status}`)}</div>
<div data-step="closed" hidden>${tag("closed", html`<h1>${q.closed}</h1>`, html`<div class="actions">${home}</div>`)}</div>`);
}

/** One line that also says what to do next. */
export function messagePage(page: Page, tone: Tone, title: string, link?: { href: string; text: string }): Html {
  return focusPage(page, title, tag(tone, html`<h1>${title}</h1>`,
    link ? html`<div class="actions"><a class="button plain" href="${link.href}">${link.text}</a></div>` : null));
}

export const manifest = (lang: Language) => ({
  id: "/manage",
  name: "AgentKeyStay",
  short_name: "KeyStay",
  description: texts[lang].tagline,
  lang: texts[lang].htmlLang,
  start_url: "/manage",
  scope: "/",
  display: "standalone",
  background_color: "#ffffff",
  theme_color: "#e3a92a",
  icons: [
    { src: asset("icon-192.png"), sizes: "192x192", type: "image/png" },
    { src: asset("icon-512.png"), sizes: "512x512", type: "image/png" },
    { src: asset("icon-mask.png"), sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
});
