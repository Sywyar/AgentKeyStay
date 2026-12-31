import type { GitHubView } from "../git/connection.ts";
import { html, type Html } from "./html.ts";
import { focusPage, line, managePage, status, tag, type Page } from "./layout.ts";
import { fill, texts, type Text } from "./text.ts";

const outside = (href: string, text: string, kind: "primary" | "plain") =>
  html`<a class="button ${kind}" href="${href}" target="_blank" rel="noopener">${text}</a>`;

/** GitHub's private addresses name their account. With the key in another account, commits stay Unverified. */
function otherAccount(v: GitHubView): string | null {
  const account = /^(?:\d+\+)?([\w-]+)@users\.noreply\.github\.com$/i.exec(v.signer?.email ?? "")?.[1];
  return v.app && account && account.toLowerCase() !== v.app.owner.toLowerCase() ? account : null;
}

/** Commits will be Verified. */
export const isReady = (v: GitHubView): boolean => v.app?.state === "ready" && v.app.key === "signing" && !otherAccount(v) && !!v.app.repositories?.count;

/** The first thing that GitHub still needs. */
export function missing(v: GitHubView, t: Text): string {
  const q = t.github;
  if (!v.app) return t.manage.notConnected;
  if (v.app.state !== "ready") return v.app.state === "deleted" ? q.deleted : q.unknown;
  if (otherAccount(v)) return q.app;
  return v.app.repositories?.count ? q.key : q.choose;
}

/** A commit as GitHub lists it. The badge shows whether everything below is done. */
function preview(v: GitHubView, t: Text): Html | null {
  if (!v.signer) return null;
  const { name, email } = v.signer;
  const verified = v.app?.state === "ready" && v.app.key === "signing" && !otherAccount(v);
  return html`<figure class="preview"><figcaption>${t.github.preview}<span class="chip">${t.github.identity}</span></figcaption>
<div class="commit"><span class="avatar" aria-hidden="true">${[...name][0]?.toUpperCase()}</span><p><b>${name}</b><span>${email}</span></p>
${v.app?.state !== "unknown" && html`<span class="badge ${verified ? "good" : ""}">${verified ? "Verified" : "Unverified"}</span>`}</div></figure>`;
}

function stage(done: boolean, title: string, body: Html, actions: Html | null, t: Text): Html {
  return html`<li class="${done ? "ready" : ""}"><section><h2>${title}${done && html`<span class="sr"> ${t.github.done}</span>`}</h2>${body}${actions && html`<div class="actions">${actions}</div>`}${status}</section></li>`;
}

function createStage(v: GitHubView, t: Text): Html {
  const q = t.github;
  if (v.app) {
    const { app } = v;
    const account = otherAccount(v);
    return stage(app.state !== "deleted" && !account, q.app, html`<div class="commit"><span class="avatar" aria-hidden="true">${app.owner[0]?.toUpperCase()}</span><p><b>${app.owner}</b><span>${app.slug}</span></p></div>
${app.state === "deleted" && html`<p class="alert">${q.deleted}</p>`}${app.state === "unknown" && html`<p class="alert">${q.unknown}</p>`}
${account && html`<p class="alert">${fill(q.mismatch, { owner: app.owner, account })}</p>`}
${app.state === "ready" && html`<dl class="lines">${line(q.code, q.readWrite)}${app.workflows !== null && line(q.workflows, app.workflows ? q.on : html`<a href="https://github.com/settings/apps/${app.slug}/permissions" target="_blank" rel="noopener">${q.turnOn}</a>`)}</dl>`}`,
    html`<button class="button ${account || app.state === "deleted" ? "primary" : "plain"}" data-post="/api/github/disconnect" data-ask="${q.disconnectAsk}">${q.disconnect}</button>`, t);
  }
  const { state, manifests } = v.create!;
  return stage(false, q.app, html`<div class="lines"><div><span>${q.code}</span><span>${q.readWrite}</span></div>
<label><span>${q.workflows}</span><input type="checkbox" role="switch" data-manifest="${manifests[1]}"></label></div>`,
  html`<form method="post" action="https://github.com/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value="${manifests[0]}"><button class="button primary">${q.create}</button></form>`, t);
}

function repositoriesStage(v: GitHubView, t: Text): Html {
  const q = t.github;
  const usable = v.app && v.app.state !== "deleted" ? v.app : null;
  const count = usable?.repositories?.count ?? 0;
  const names = usable?.repositories?.all ? [`${t.manage.allRepositories} · ${count}`] : usable?.repositories?.names.slice(0, 6) ?? [];
  const more = usable?.repositories?.all ? 0 : count - names.length;
  return stage(count > 0, q.choose, count > 0
    ? html`<ul class="names">${names.map((name) => html`<li>${name}</li>`)}${more > 0 && html`<li>+${more}</li>`}</ul>`
    : html`<p class="slot">${q.none}</p>`,
  usable && outside(`https://github.com/apps/${usable.slug}/installations/new`, count > 0 ? q.change : q.choose, count > 0 ? "plain" : "primary"), t);
}

/** The fields carry the names they have in GitHub's own form, which exists in English only. */
function keyStage(v: GitHubView, t: Text): Html {
  const q = t.github;
  const added = v.app?.key === "signing";
  const login = v.app?.key === "login";
  if (!v.publicKey) return stage(false, q.key, html`<p class="alert">${q.noKey}</p>`, null, t);
  return stage(added, q.key, html`<dl class="lines form" lang="en">${line("Title", "AgentKeyStay")}${line("Key type", html`<mark>Signing Key</mark>`)}${line("Key", html`<code id="public-key">${v.publicKey} AgentKeyStay</code>`)}</dl>${login && html`<p class="alert">${q.loginKey}</p>`}`,
    html`<button class="button plain" data-copy="public-key">${t.client.copyKey}</button>${outside(login ? "https://github.com/settings/keys" : "https://github.com/settings/ssh/new", q.openKeys, !added && v.app?.repositories?.count && !otherAccount(v) ? "primary" : "plain")}`, t);
}

/** `next` leads on to what comes after GitHub, and `progress` tells the script what has been done so far. */
export function githubPage(page: Page, v: GitHubView, next: Html | null = null, progress = ""): Html {
  const t = texts[page.lang];
  return managePage(page, "settings", html`${next}<h1>${t.github.title}</h1>${preview(v, t)}
<ol class="stages" data-progress="${progress}">${createStage(v, t)}${repositoriesStage(v, t)}${keyStage(v, t)}</ol>`, t.github.title);
}

/** GitHub sends the owner here after it created the app. */
export function finishGitHubPage(page: Page): Html {
  const t = texts[page.lang];
  return focusPage(page, t.github.finish, tag("waiting", html`<h1>${t.github.finish}</h1>`,
    html`<div class="actions" data-needs-passkey><button class="button primary" data-connect data-go="/manage/github">${t.github.finishButton}</button></div>${status}`));
}
