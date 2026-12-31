import type { GitHubView } from "../git/connection.ts";
import { isReady, missing } from "./github.ts";
import { html, type Html } from "./html.ts";
import { icon, type Icon } from "./icons.ts";
import { managePage, status, time, type Page } from "./layout.ts";
import { fill, texts, type Text } from "./text.ts";

export type KeysView = {
  github: GitHubView;
  /** Null when the deployment is incomplete. */
  git: { usedAt: number | null } | null;
  /** The number of the repository is null for a key that the terminal added. The fingerprint is that of the certificate. */
  android: { id: string; repository: string; repositoryId: number | null; fingerprint: string; usedAt: number | null }[];
  /** The app whose key is still in the variables of the Worker. */
  oldApp: string | null;
  /** What an app can come from. Empty when GitHub did not say. */
  repositories: { id: string; name: string }[];
  /** Name of the service in Cloudflare, as far as it is known. */
  service: string | undefined;
};

/** One key is one row: its name, what it belongs to and when it was last used, and what can be done with it. */
const row = (shape: Icon, name: string, chip: string | false, about: string, usedAt: number | null, actions: Html, t: Text) =>
  html`<div class="row">${icon(shape)}<div><b>${name}</b>${chip && html`<span class="chip">${chip}</span>`}<p>${about}${usedAt !== null && html` · ${t.manage.lastUsed} ${time(usedAt)}`}</p></div>${actions}</div>`;

function gitKey({ git, github }: KeysView, t: Text): Html {
  const q = t.keys;
  if (!git || !github.signer) return html`<p class="alert">${t.github.noKey}</p>`;
  const { name, email } = github.signer;
  const ready = isReady(github);
  return html`<div class="panel">
${row("key", name, ready && q.onGitHub, email, git.usedAt, html`<button class="button plain" data-copy="public-key">${t.client.copyKey}</button>`, t)}
${!ready && html`<div class="row todo">${icon("repository")}<div><b>GitHub</b><p>${missing(github, t)}</p></div><a class="button primary" href="/manage/github">${github.app ? t.start.go : t.manage.connectGitHub}</a></div>`}</div>
<span class="sr" id="public-key">${github.publicKey} AgentKeyStay</span>`;
}

/** One form for a new app and for changes to one. The script fills it in, and opens the keystore in the browser. */
function appDialog({ repositories }: KeysView, t: Text): Html {
  const q = t.keys;
  const field = (label: string, control: Html, more = "") => html`<label class="field"${more && html` ${more}`}><span>${label}</span>${control}</label>`;
  return html`<dialog id="app-key"><form method="dialog"><h2 data-title="${q.addApp}"></h2>
${field(q.app, html`<input name="app" placeholder="com.example.app" pattern="[A-Za-z]\\w*(\\.[A-Za-z]\\w*)+" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" required>`)}
${field(q.repository, html`<select name="repository" required><option value="" hidden></option>${repositories.map(({ id, name }) => html`<option value="${id}">${name}</option>`)}</select>`)}
<div class="field" data-current><span>${q.certificate}</span><code></code></div>
${field(q.file, html`<input type="file" name="file">`)}
${field(q.password, html`<input type="password" name="password" autocomplete="off">`, "hidden")}
${field(q.which, html`<select name="key"></select>`, "hidden")}
<div class="actions"><button type="button" class="button plain" data-dismiss>${t.client.cancel}</button><button class="button primary">${t.manage.save}</button></div>
${status}</form></dialog>`;
}

export function keysPage(page: Page, v: KeysView): Html {
  const t = texts[page.lang];
  const q = t.keys;
  // Without a repository to choose, there is nothing to fill in. The row for GitHub above says what is missing.
  const button = (label: string, app: object) => html`<button class="button plain" data-app="${JSON.stringify(app)}"${v.repositories.length === 0 && html` disabled`}>${label}</button>`;
  // Until the app has a key of its own here, the old one is in use. After that it is only left over, and the app would fall back to it.
  const left = v.android.some(({ id, repositoryId }) => id === v.oldApp && repositoryId !== null);
  const command = ["npx agentkeystay android", "--remove", ...(v.service && v.service !== "agentkeystay" ? ["--name", v.service] : [])];
  return managePage(page, "keys", html`<h1>${t.manage.nav.keys}</h1>
<section><h2 class="section">${q.git}</h2>${gitKey(v, t)}</section>
<section><h2 class="section">${q.android}</h2><div class="panel">${v.android.map(({ id, repository, repositoryId, fingerprint, usedAt }) =>
    row("phone", id, false, repository, usedAt, html`<div class="actions">${button(q.edit, { id, repository, repositoryId, fingerprint })}${id !== v.oldApp &&
      html`<button class="button plain" data-intent="${JSON.stringify({ kind: "android.remove", app: id })}" data-ask="${fill(q.removeAsk, { app: id })}">${t.manage.remove}</button>`}</div>`, t))}
<div class="row">${icon("plus")}<div><b>${v.android.length ? q.another : q.none}</b></div>${button(q.addApp, {})}</div></div>${status}</section>
${left && html`<section><h2 class="section">${q.inTerminal}</h2><div class="panel"><div class="row todo">${icon("key")}<div><b>${q.removeOld}</b>
<p><code id="old-key">${command.map((part, i) => html`${i > 0 && " "}<span class="option">${part}</span>`)}</code></p></div><button class="button primary" data-copy="old-key">${t.client.copyCommand}</button></div></div></section>`}
${appDialog(v, t)}`);
}
