import { MAIN_HANDOFF } from "../core/types.ts";
import type { Version } from "../handoff/store.ts";
import { html, type Html } from "./html.ts";
import { icon } from "./icons.ts";
import { askButton, managePage, messageSlot, status, time, type Page } from "./layout.ts";
import { fill, texts, type Text } from "./text.ts";

const author = ({ client, paired }: Version, t: Text) => html`${client}${!paired && html` <span class="chip chip-flag">${t.request.unpaired}</span>`}`;

const link = ({ repositoryId: r, name: n, version }: Version, current = false) =>
  "/manage/handoff?" + new URLSearchParams({ r: String(r), ...(n !== MAIN_HANDOFF && { n }), ...(!current && { v: String(version) }) });

export function handoffsPage(page: Page, list: Version[]): Html {
  const t = texts[page.lang];
  const q = t.handoff;
  const commands = [["read", "git keystay handoff"], ["save", "git keystay handoff --save notes.md"], ["named", "git keystay handoff login --save notes.md"]] as const;
  return managePage(page, "handoff", html`<h1>${t.manage.nav.handoff}</h1>
${list.length > 0 ? html`<ul class="rows">${list.map((one) => html`<li>${icon("note")}<div><b>${one.repository}</b><span class="chip">${one.name}</span><p>${fill(q.version, { n: one.version })} · ${author(one, t)} · ${time(one.savedAt)}</p></div>
<a class="button plain" href="${link(one, true)}">${t.manage.open}</a></li>`)}</ul>` : messageSlot(q.none)}
<section><h2 class="section">${q.inRepository}</h2><div class="panel">${commands.map(([name, command]) =>
    html`<div class="row"><div><b>${q[name]}</b><p><code id="${name}">${command.split(/( )/).map((part) => (part.startsWith("--") ? html`<span class="option">${part}</span>` : part))}</code></p></div><button class="button plain" data-copy="${name}">${t.client.copyCommand}</button></div>`)}</div></section>`);
}

/** The text as it was saved, so that it can be copied. Only headings stand out. */
const lines = (text: string) => text.split(/^(#{1,6} .*)$/m).map((part, i) => (i % 2 ? html`<b>${part}</b>` : part));

export function handoffPage(page: Page, { shown, text, versions }: { shown: Version; text: string | null; versions: Version[] }): Html {
  const t = texts[page.lang];
  const q = t.handoff;
  const current = versions[0]!;
  const others = versions.filter(({ version }) => version !== shown.version);
  return managePage(page, "handoff", html`<a class="back" href="/manage/handoff">${t.manage.nav.handoff}</a><h1>${shown.repository}</h1><p class="name"><span class="chip">${shown.name}</span></p>
<section class="note"><div class="panel"><div class="row">${icon("note")}<div><b>${fill(q.version, { n: shown.version })}</b><span class="chip ${shown.version === current.version ? "" : "chip-flag"}">${shown.version === current.version ? q.current : q.older}</span><p>${author(shown, t)} · ${time(shown.savedAt)}</p></div>
<div class="actions">${text !== null && html`<button class="button plain" data-copy="note">${q.copy}</button>`}${shown.version === current.version
    ? askButton(q.remove, "/api/handoff/remove", fill(q.removeAsk, { name: shown.name, n: versions.length }), "danger", { repository: shown.repositoryId, name: shown.name }, "/manage/handoff")
    : html`${askButton(q.removeVersion, "/api/handoff/remove", fill(q.removeVersionAsk, { n: shown.version }), "danger", { repository: shown.repositoryId, name: shown.name, version: shown.version }, link(shown, true))}<a class="button primary" href="${link(shown, true)}">${q.toCurrent}</a>`}</div></div>
${text === null ? html`<p class="alert">${q.unreadable}</p>` : html`<pre id="note" tabindex="0">${lines(text)}</pre>`}</div>${status}</section>
${others.length > 0 && html`<section><h2 class="section">${q.others}</h2><ul class="rows">${others.map((one) => html`<li>${icon("clock")}<div><b>${fill(q.version, { n: one.version })}</b><p>${author(one, t)} · ${time(one.savedAt)}</p></div>
<a class="button plain" href="${link(one, one === current)}">${t.manage.open}</a></li>`)}</ul></section>`}`, `${shown.repository} · ${shown.name}`);
}
