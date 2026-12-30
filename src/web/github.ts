import type { GitHubView } from "../git/connection.ts";
import { html, type Html } from "./html.ts";
import { focusPage, managePage, status, type Page } from "./layout.ts";
import { fill, texts, type Text } from "./text.ts";

const outside = (href: string, text: string, kind: "primary" | "plain", newTab = false) =>
  html`<a class="button ${kind}" href="${href}"${newTab ? html` target="_blank" rel="noopener"` : ""}>${text}</a>`;

function stage(done: boolean, title: string, body: Html, t: Text): Html {
  return html`<li class="${done ? "ready" : ""}"><section><h2 class="section">${title}${done && html` <span class="chip">${t.github.done}</span>`}</h2>${body}</section></li>`;
}

function createStage(v: GitHubView, t: Text): Html {
  const q = t.github;
  if (v.app)
    return stage(v.app.state !== "deleted", q.app, html`<p class="lead">${fill(q.appIs, { name: v.app.slug, owner: v.app.owner })}</p>
${v.app.state === "deleted" && html`<p class="note note-flag">${q.deleted}</p>`}
${v.app.state === "unknown" && html`<p class="note">${q.unknown}</p>`}
<div class="actions start"><button class="button plain" data-post="/api/github/disconnect" data-ask="${q.disconnectAsk}" data-ask-note="${q.disconnectNote}">${q.disconnect}</button></div>${status}`, t);
  const { state, manifests } = v.create!;
  return stage(false, q.app, html`<p class="lead">${q.appNote}</p>
<label class="check"><input type="checkbox" data-manifest="${manifests[1]}"> <span>${q.workflows}</span></label>
<form method="post" action="https://github.com/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value="${manifests[0]}"><button class="button primary">${q.create}</button></form>`, t);
}

function repositoriesStage(v: GitHubView, t: Text): Html {
  const q = t.github;
  const usable = v.app && v.app.state !== "deleted" ? v.app : null;
  const count = usable?.repositories?.count ?? 0;
  const names = usable?.repositories?.names.slice(0, 8) ?? [];
  return stage(count > 0, q.choose, html`<p class="lead">${count > 0 ? fill(q.chosen, { n: count, names: names.join(", ") + (count > names.length ? " …" : "") }) : q.chooseNote}</p>
${usable && html`<div class="actions start">${outside(`https://github.com/apps/${usable.slug}/installations/new`, count > 0 ? q.change : q.choose, count > 0 ? "plain" : "primary")}</div>`}
${usable && count > 0 && usable.workflows === false && html`<p class="soft gap">${q.noWorkflows} <a href="https://github.com/settings/apps/${usable.slug}/permissions" target="_blank" rel="noopener">${q.permissions}</a></p>`}`, t);
}

function keyStage(v: GitHubView, t: Text): Html {
  const q = t.github;
  const added = v.app?.keyAdded === true;
  return stage(added, q.key, v.publicKey && v.signer
    ? html`<p class="lead">${q.keyNote}</p>
<pre class="start"><code id="public-key">${v.publicKey} AgentKeyStay</code></pre>
<div class="actions start"><button class="button plain" data-copy="public-key">${t.client.copyKey}</button>${outside("https://github.com/settings/ssh/new", q.openKeys, !added && v.app?.repositories?.count ? "primary" : "plain", true)}</div>
<p class="soft gap">${fill(q.identity, { name: v.signer.name, email: v.signer.email })}</p>`
    : html`<p class="note note-flag">${q.noKey}</p>`, t);
}

export function githubPage(page: Page, v: GitHubView): Html {
  const t = texts[page.lang];
  return managePage(page, "settings", html`<h1>${t.github.title}</h1><p class="lead">${t.github.note}</p>
<ol class="stages">${createStage(v, t)}${repositoriesStage(v, t)}${keyStage(v, t)}</ol>`, t.github.title);
}

/** GitHub returns here with a one-time code, which the page keeps behind the # of its address. */
export function finishGitHubPage(page: Page): Html {
  const t = texts[page.lang];
  const q = t.github;
  return focusPage(page, q.finish, html`<article class="tag waiting"><header><h1>${q.finish}</h1><p>${q.finishNote}</p></header>
<div class="tag-body"><div class="actions" data-needs-passkey><button class="button primary" data-connect data-go="/manage/github">${q.finishButton}</button></div>${status}</div></article>`);
}
