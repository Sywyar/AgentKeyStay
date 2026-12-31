import { version } from "virtual:assets";
import type { Language, Mode } from "../core/types.ts";
import { data, html, type Html } from "./html.ts";
import { texts, type Text } from "./text.ts";

export type Page = { lang: Language; path: string };

export const asset = (name: string) => `/assets/${name}?v=${version}`;

const mark = html`<svg class="mark" viewBox="0 0 64 64" aria-hidden="true"><path class="mark-tag" d="M21 5h22l13 13v35a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6V18z"/><path class="mark-hole" d="M32 19a9 9 0 0 0-4.6 16.7L25 48h14l-2.4-12.3A9 9 0 0 0 32 19z"/></svg>`;

const brand = (href: string) =>
  html`<a class="brand" href="${href}" aria-label="AgentKeyStay">${mark}<span>Agent<b>KeyStay</b></span></a>`;

function shell(page: Page, title: string, kind: string, body: Html): Html {
  const t = texts[page.lang];
  return html`<!doctype html>
<html lang="${t.htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title} · AgentKeyStay</title>
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#131210" media="(prefers-color-scheme: dark)">
<meta name="apple-mobile-web-app-title" content="KeyStay">
<link rel="icon" href="${asset("mark.svg")}" type="image/svg+xml">
<link rel="apple-touch-icon" href="${asset("icon-180.png")}">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="stylesheet" href="${asset("app.css")}">
<script type="module" src="${asset("app.js")}"></script>
</head>
<body class="${kind}">
<a class="skip" href="#main">${t.skip}</a>
${body}
${data("text", { lang: page.lang, push: asset("push.js"), opener: asset("keystore.js"), ...t.client, pushState: t.manage.pushState })}
</body>
</html>`;
}

const languageLink = (page: Page, t: Text) => {
  const other = page.lang === "zh" ? "en" : "zh";
  return html`<a class="quiet" href="${page.path}?lang=${other}" lang="${texts[other].htmlLang}" hreflang="${texts[other].htmlLang}" data-keep-hash>${t.other}</a>`;
};

/** One decision on one screen: approval, pairing, sign-in, setup. */
export function focusPage(page: Page, title: string, body: Html): Html {
  const t = texts[page.lang];
  return shell(page, title, "focus", html`<header class="top">${brand("/")}${languageLink(page, t)}</header>
<main id="main" tabindex="-1">${body}
<noscript><p class="alert">${t.noscript}</p></noscript></main>`);
}

export type Section = keyof Text["manage"]["nav"];
const sections: Section[] = ["overview", "handoff", "computers", "rules", "keys", "log", "settings"];

export function managePage(page: Page, current: Section, body: Html, title?: string): Html {
  const t = texts[page.lang];
  return shell(page, title ?? t.manage.nav[current], "manage", html`<header class="top">${brand("/manage")}
<div class="top-end">${languageLink(page, t)}<button class="quiet" data-post="/api/session/end" data-go="/">${t.manage.signOut}</button></div></header>
<nav class="tabs" aria-label="AgentKeyStay">${sections.map((name) => html`<a href="${name === "overview" ? "/manage" : "/manage/" + name}"${name === current ? html` aria-current="page"` : ""}>${t.manage.nav[name]}</a>`)}</nav>
<main id="main" tabindex="-1">${body}</main>
<dialog id="ask"><form method="dialog"><h2></h2><div class="actions"><button value="no" class="button plain">${t.client.cancel}</button><button value="yes" class="button danger"></button></div></form></dialog>`);
}

// Colour shows the risk at a glance. The title always says it in words as well.
export type Tone = "waiting" | "risk" | "done" | "closed";

export function tag(tone: Tone, head: Html, body: Html | null): Html {
  return html`<article class="tag ${tone}"><header>${head}</header>${body && html`<div class="tag-body">${body}</div>`}</article>`;
}

/** A name and its value on one line, inside <dl class="lines">. */
export const line = (label: string, value: Html | string) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`;

export const modeChip = (mode: Mode, t: Text) => html`<span class="mode ${mode}">${t.manage.modes[mode]}</span>`;

export const time = (at: number) => {
  // The log is not authenticated, and one damaged entry must not take the page with it.
  const iso = new Date(Math.min(Math.max(at, 0), 253402300799) * 1000).toISOString();
  return html`<time datetime="${iso}">${iso.slice(0, 16).replace("T", " ")} UTC</time>`;
};

/** A button that asks first, then posts. The question says what will happen. Only for changes that reduce access or delete something. */
export const askButton = (label: string, url: string, question: string, kind = "plain", body?: object, next?: string) =>
  html`<button class="button ${kind}" data-post="${url}" data-ask="${question}"${body && html` data-body="${JSON.stringify(body)}"`}${next && html` data-go="${next}"`}>${label}</button>`;

export const messageSlot = (text: string) => html`<p class="slot">${text}</p>`;

/** Where the script reports progress and problems. */
export const status = html`<p class="status" role="status" aria-live="polite"></p>`;
