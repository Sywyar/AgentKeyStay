import type { AccessRequest, Language, Pairing } from "../core/types.ts";
import { html, type Html } from "./html.ts";
import { asset, focusPage, status, type Page } from "./layout.ts";
import { duration, fill, texts, type Text } from "./text.ts";

// Colour shows the risk at a glance. The title always says it in words as well.
export type Tone = "waiting" | "risk" | "done" | "closed";

const intent = (value: object) => JSON.stringify(value);

function tag(tone: Tone, head: Html, body: Html | null): Html {
  return html`<article class="tag ${tone}"><header>${head}</header>${body && html`<div class="tag-body">${body}</div>`}</article>`;
}

const codeBlock = (t: Text, code: string, compare: string) => html`<p class="label">${t.request.code}</p>
<p class="code" aria-label="${code.split("").join(" ")}">${code}</p>
<p>${compare}</p>`;

const row = (label: string, value: Html | string | null) =>
  value && html`<div><dt>${label}</dt><dd>${value}</dd></div>`;

export const requestTone = (r: Pick<AccessRequest, "type" | "subject">): Tone =>
  r.type !== "git.branch" || r.subject.permissions.includes("workflow") ? "risk" : "waiting";

function requestTitle(r: AccessRequest, t: Text) {
  if (r.type === "git.tag") return t.request.title.tag;
  if (r.type === "git.initial") return t.request.title.initial;
  return r.subject.permissions.includes("workflow") ? t.request.title.workflow : t.request.title.branch;
}

function facts(r: AccessRequest, t: Text, lang: Language, signedIn: boolean): Html {
  const { subject: s } = r;
  const q = t.request;
  // Anyone can send a request without a paired computer and open its page. Commit details come from
  // GitHub, so they are for the owner only.
  const known = signedIn || r.deviceId !== null;
  const latest = !known && r.type !== "git.initial"
    ? html`<a href="/?next=/r/${r.id}">${q.signInToSee}</a>`
    : s.head ? html`<code>${s.head.slice(0, 7)}</code> ${s.headTitle ?? ""}` : r.type === "git.initial" ? q.empty : q.newBranch;
  return html`<dl class="facts">
${row(q.repository, html`<b>${s.repository}</b> <span class="chip">${s.private ? q.private : q.public}</span>`)}
${s.tag ? row(q.tag, html`<b>${s.tag}</b>`) : null}
${row(q.branch, html`<b>${s.branch}</b>${s.defaultBranch ? html` <span class="chip">${q.defaultBranch}</span>` : ""}`)}
${row(s.tag ? q.pointsTo : q.latest, latest)}
${row(q.from, html`${r.client} <span class="chip ${r.deviceId ? "" : "chip-flag"}">${r.deviceId ? q.paired : q.unpaired}</span>`)}
${row(q.lasts, duration(r.duration, lang))}
</dl>`;
}

export function requestPage(page: Page, r: AccessRequest | null, paused: boolean, signedIn: boolean): Html {
  const t = texts[page.lang];
  const q = t.request;
  if (!r) return messagePage(page, "closed", q.missing, q.missingNote);

  if (r.status !== "pending") {
    const tone = r.status === "approved" ? "done" : "closed";
    const note = { approved: q.approvedNote, rejected: q.rejectedNote, expired: q.expiredNote }[r.status];
    return focusPage(page, q[r.status], tag(tone, html`<h1>${q[r.status]}</h1><p>${note}</p>`,
      html`${facts(r, t, page.lang, signedIn)}${r.status === "approved" && html`<div class="actions"><a class="button plain" href="/manage">${q.manage}</a></div>`}`));
  }

  const permissions = r.type === "git.initial"
    ? [q.signOnce, ...r.subject.permissions.filter((p) => p !== "sign").map((p) => q.permissions[p])]
    : r.subject.permissions.map((p) => q.permissions[p]);
  const warning = r.type === "git.tag" ? q.tagNote : r.subject.permissions.includes("workflow") ? q.workflowNote : null;
  const title = requestTitle(r, t);
  return focusPage(page, title, tag(requestTone(r), html`<h1>${title}</h1>${codeBlock(t, r.code, q.compare)}`,
    html`${facts(r, t, page.lang, signedIn)}
<h2>${q.can}</h2>
<ul class="can">${permissions.map((p) => html`<li>${p}</li>`)}</ul>
${r.reason && html`<h2>${q.reason} <span class="chip">${q.unverified}</span></h2><blockquote>${r.reason}</blockquote>`}
${!r.deviceId && html`<p class="note note-flag">${q.unpairedNote}</p>`}
${warning && html`<p class="note note-flag">${warning}</p>`}
${paused ? html`<p class="note note-flag">${q.pausedNote}</p>` : html`<div class="actions" data-needs-passkey>
<button class="button primary" data-intent="${intent({ kind: "request.approve", requestId: r.id })}">${q.approve}</button>
<button class="button plain" data-post="/api/requests/${r.id}/reject">${q.reject}</button></div>`}
${status}
<p class="waits" data-expires="${r.expiresAt}" data-template="${q.waits}">${fill(q.waits, { time: "15:00" })}</p>`));
}

export function pairingPage(page: Page, p: Pairing | null): Html {
  const t = texts[page.lang];
  const q = t.pairing;
  if (!p) return messagePage(page, "closed", q.missing, q.missingNote);
  if (p.status === "approved") return messagePage(page, "done", q.approved, q.approvedNote, { href: "/manage/computers", text: q.manage });
  if (p.status === "rejected") return messagePage(page, "closed", t.request.rejected, q.rejectedNote);
  if (p.status === "expired") return messagePage(page, "closed", q.expired, q.expiredNote);
  return focusPage(page, q.title, tag("waiting", html`<h1>${q.title}</h1>${codeBlock(t, p.code, q.compare)}`,
    html`<label class="field">${q.name}<input id="device-name" name="name" value="${p.name}" maxlength="60" autocomplete="off"></label>
<dl class="facts">${row(q.system, p.system)}</dl>
<h2>${q.after}</h2><ul class="can">${q.can.map((line) => html`<li>${line}</li>`)}</ul>
<p class="note">${q.note}</p>
<div class="actions" data-needs-passkey>
<button class="button primary" data-intent="${intent({ kind: "device.pair", pairingId: p.id })}" data-name-from="device-name">${q.approve}</button>
<button class="button plain" data-post="/api/pairings/${p.id}/reject">${t.request.reject}</button></div>
${status}`));
}

export function signInPage(page: Page, waiting: boolean, next: string): Html {
  const t = texts[page.lang];
  const q = t.signIn;
  if (waiting) return messagePage(page, "closed", q.waiting, q.waitingNote);
  return focusPage(page, q.title, tag("waiting", html`<h1>${q.title}</h1><p>${q.note}</p>`,
    html`<div class="actions" data-needs-passkey><button class="button primary" data-intent="${intent({ kind: "sign_in" })}" data-go="${next}">${q.button}</button></div>${status}`));
}

export function setupPage(page: Page, open: boolean): Html {
  const t = texts[page.lang];
  const q = t.setup;
  if (!open) return messagePage(page, "closed", t.errorPage.title, t.errorPage.note, { href: "/", text: t.errorPage.home });
  return focusPage(page, q.title, tag("waiting", html`<h1>${q.title}</h1><p>${q.note}</p>`,
    html`<div data-needs-passkey><label class="field">${q.name}<input id="passkey-name" name="name" maxlength="60" autocomplete="off" data-device-name></label>
<p class="note">${q.advice}</p>
<div class="actions"><button class="button primary" data-setup data-name-from="passkey-name" data-go="/manage/settings">${q.button}</button></div></div>
${status}
<div hidden data-no-code><h2>${q.noCode}</h2><p>${q.noCodeNote}</p></div>`));
}

export function messagePage(page: Page, tone: Tone, title: string, note: string, link?: { href: string; text: string }): Html {
  return focusPage(page, title, tag(tone, html`<h1>${title}</h1><p>${note}</p>`,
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
