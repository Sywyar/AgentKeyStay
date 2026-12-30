import type { AccessRequest, Language, Pairing } from "../core/types.ts";
import { html, type Html } from "./html.ts";
import { icon, type Icon } from "./icons.ts";
import { asset, focusPage, line, modeChip, status, tag, type Page, type Tone } from "./layout.ts";
import { duration, fill, texts, type Text } from "./text.ts";

const intent = (value: object) => JSON.stringify(value);

/** The question comes first, because the answer decides about everything below. */
const codeBlock = (code: string, question: string) => html`<p class="label">${question}</p>
<p class="code" aria-label="${code.split("").join(" ")}">${code}</p>`;

const fact = (shape: Icon, label: string, value: Html | string) => html`<div><dt title="${label}">${icon(shape)}<span class="sr">${label}</span></dt><dd>${value}</dd></div>`;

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
${fact(r.deviceId ? "computer" : "cloud", q.from, html`<b>${r.client}</b> <span class="chip ${r.deviceId ? "" : "chip-flag"}">${r.deviceId ? q.paired : q.unpaired}</span>`)}
${fact("repository", q.repository, html`<b>${s.repository}</b> <span class="chip">${s.private ? q.private : q.public}</span>`)}
${s.tag ? fact("tag", q.tag, html`<b>${s.tag}</b>`) : null}
${fact("branch", q.branch, html`<b>${s.branch}</b>${s.defaultBranch ? html` <span class="chip">${q.defaultBranch}</span>` : ""}`)}
${fact("commit", s.tag ? q.pointsTo : q.latest, latest)}
${fact("clock", q.lasts, duration(r.duration, lang))}
</dl>`;
}

type Power = [shape: Icon, label: string, state: "on" | "hot" | "off"];

/** What the agent gets, and what it does not get. */
function powers({ type, subject: { permissions } }: AccessRequest, t: Text): Html {
  const q = t.request;
  const has = (p: "sign" | "push" | "workflow") => permissions.includes(p);
  const list: Power[] = type === "git.tag"
    ? [["tag", q.powers.tag!, "on"], ["release", q.release, "hot"]]
    : [
        ["sign", type === "git.initial" ? q.signOnce : q.powers.sign!, has("sign") ? "on" : "off"],
        ["push", q.powers.push!, has("push") ? "on" : "off"],
        ["workflow", q.powers.workflow!, has("workflow") ? "hot" : "off"],
        ...(has("workflow") ? [["key", q.secrets, "hot"] satisfies Power] : []),
      ];
  return html`<h2>${q.can}</h2><ul class="powers">${list.map(([shape, label, state]) => html`<li class="${state}">${icon(shape)}${state === "off" ? html`<span class="sr">${q.cannot} </span><s>${label}</s>` : label}</li>`)}</ul>`;
}

export function requestPage(page: Page, r: AccessRequest | null, paused: boolean, signedIn: boolean): Html {
  const t = texts[page.lang];
  const q = t.request;
  if (!r) return messagePage(page, "closed", q.missing);

  if (r.status !== "pending") {
    const approved = r.status === "approved";
    return focusPage(page, q[r.status], tag(approved ? "done" : "closed", html`<h1>${q[r.status]}</h1>`,
      html`${facts(r, t, page.lang, signedIn)}${approved && html`<div class="actions"><a class="button plain" href="/manage">${q.manage}</a></div>`}`));
  }

  const title = requestTitle(r, t);
  return focusPage(page, title, tag(requestTone(r), html`<h1>${title}</h1>${codeBlock(r.code, r.deviceId ? q.compare : q.compareUnpaired)}`,
    html`${facts(r, t, page.lang, signedIn)}
${powers(r, t)}
${r.reason && html`<h2>${q.reason} <span class="chip">${q.unverified}</span></h2><blockquote>${r.reason}</blockquote>`}
${paused ? html`<p class="alert">${q.paused} <a href="/manage">${q.resume}</a></p>` : html`<div class="actions" data-needs-passkey>
<button class="button primary" data-intent="${intent({ kind: "request.approve", requestId: r.id })}">${q.approve}</button>
<button class="button plain" data-post="/api/requests/${r.id}/reject">${q.reject}</button></div>`}
${status}
<p class="waits" data-expires="${r.expiresAt}" data-template="${q.waits}">${fill(q.waits, { time: "15:00" })}</p>`));
}

export function pairingPage(page: Page, p: Pairing | null): Html {
  const t = texts[page.lang];
  const q = t.pairing;
  const { actions } = t.manage;
  if (!p) return messagePage(page, "closed", q.missing);
  if (p.status === "approved") return messagePage(page, "done", q.approved, { href: "/manage/computers", text: q.manage });
  if (p.status === "rejected") return messagePage(page, "closed", t.request.rejected);
  if (p.status === "expired") return messagePage(page, "closed", q.expired);
  return focusPage(page, q.title, tag("waiting", html`<h1>${q.title}</h1>${codeBlock(p.code, q.compare)}`,
    html`<label class="field">${q.name}<input id="device-name" name="name" value="${p.name}" maxlength="60" autocomplete="off"></label>
<dl class="facts">${fact("computer", q.system, p.system)}</dl>
<h2>${q.after}</h2>
<dl class="lines">${line(actions.branch!, modeChip("auto", t))}${(["default_branch", "tag", "workflow"] as const).map((action) => line(actions[action]!, modeChip("ask", t)))}</dl>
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
    html`<div class="actions" data-needs-passkey><button class="button primary" data-intent="${intent({ kind: "sign_in" })}" data-go="${next}">${q.button}</button></div>${status}`));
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
