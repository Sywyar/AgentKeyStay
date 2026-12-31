import type { GitHubView } from "../git/connection.ts";
import { icon, type Icon } from "./icons.ts";
import { html, type Html } from "./html.ts";
import { isReady, missing } from "./github.ts";
import { managePage, status } from "./layout.ts";
import { pendingRequests, rack, signingState, type Dashboard, type ManageContext } from "./manage.ts";
import { fill, texts, type Text } from "./text.ts";

type Step = { shape: Icon; name: string; done: boolean; body: Html; action?: (current: boolean) => Html };

const link = (href: string, label: string, current: boolean) => html`<a class="button ${current ? "primary" : "plain"}" href="${href}">${label}</a>`;

/** From the first passkey to the first signature, in the order in which it is done. */
function steps(page: ManageContext, d: Dashboard, github: GitHubView, t: Text): Step[] {
  const m = t.manage;
  const ready = isReady(github);
  return [
    { shape: "key", name: m.passkeys, done: true, body: html`<p>${d.passkeys.map(({ name }) => name).join(", ")}</p>`,
      ...(d.passkeys.length < 2 && { action: () => link("/manage/settings", m.addSecond, false) }) },
    { shape: "repository", name: "GitHub", done: ready, body: html`<p>${ready ? github.app!.owner : missing(github, t)}</p>`,
      action: (current) => link("/manage/github", ready ? m.openGitHub : github.app ? t.start.go : m.connectGitHub, current) },
    { shape: "computer", name: t.start.pair, done: d.devices.length > 0,
      ...(d.devices.length ? { body: html`<p>${d.devices.map(({ name }) => name).join(", ")}</p>` } : {
        body: html`<p><code id="pair">npx agentkeystay pair --global --server ${page.origin}</code></p>`,
        action: (current: boolean) => html`<button class="button ${current ? "primary" : "plain"}" data-copy="pair">${t.client.copyCommand}</button>`,
      }) },
    { shape: "commit", name: t.start.commit, done: false, body: html`<p><code>git commit</code></p>` },
  ];
}

/** Changes whenever a step is done or a request comes in. The script compares it when the owner comes back to the page. */
export const progress = (github: GitHubView, d: Dashboard) =>
  JSON.stringify([github.app && [github.app.state, github.app.repositories?.count, github.app.key], d.passkeys.length, d.devices.length, [...d.pending, ...d.grants].map(({ id }) => id)]);

/** What comes after GitHub, shown there as soon as GitHub is done. */
export function nextStep(github: GitHubView, d: Dashboard, t: Text): Html | null {
  if (!d.isNew || !isReady(github)) return null;
  return html`<section class="banner waiting"><h2>${fill(t.start.next, { step: d.devices.length ? t.start.commit : t.start.pair })}</h2><a class="button light" href="/manage">${t.start.go}</a></section>`;
}

/** The overview of a service that has not signed anything yet. What is in use can be revoked here as well. */
export function startPage(page: ManageContext, d: Dashboard, github: GitHubView): Html {
  const t = texts[page.lang];
  const list = steps(page, d, github, t);
  const next = list.findIndex(({ done }) => !done);
  return managePage(page, "overview", html`${signingState(d, page, t)}${pendingRequests(d, t)}
<section data-progress="${progress(github, d)}"><h1>${t.start.title}</h1><ol class="rows">${list.map(({ shape, name, done, body, action }, i) =>
    html`<li class="${done ? "ready" : i === next ? "todo" : ""}"${i === next && html` aria-current="step"`}>${icon(done ? "check" : shape)}<div><b>${name}</b>${done && html`<span class="sr"> ${t.github.done}</span>`}${body}</div>${action?.(i === next)}</li>`)}</ol>${status}</section>
${d.grants.length > 0 && html`${rack(d, page, t)}${status}`}`, t.start.title);
}
