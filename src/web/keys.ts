import type { GitHubView } from "../git/connection.ts";
import { isReady, missing } from "./github.ts";
import { html, type Html } from "./html.ts";
import { icon, type Icon } from "./icons.ts";
import { managePage, status, time, type Page } from "./layout.ts";
import { fill, texts, type Text } from "./text.ts";

export type KeysView = {
  github: GitHubView;
  /** Null when the deployment is incomplete. */
  git: { fingerprint: string; usedAt: number | null } | null;
  /** The number of the repository is null for a key that the terminal added. */
  android: { id: string; repository: string; repositoryId: number | null; fingerprint: string; usedAt: number | null }[];
  /** The app whose key is still in the variables of the Worker. */
  oldApp: string | null;
  /** What an app can come from. Empty when GitHub did not say. */
  repositories: { id: string; name: string }[];
  /** Name of the service in Cloudflare, as far as it is known. */
  service: string | undefined;
};

const row = (shape: Icon, title: string, body: Html, action: Html | null = null, todo = false) =>
  html`<div class="row${todo ? " todo" : ""}">${icon(shape)}<div><b>${title}</b>${body}</div>${action}</div>`;

const copy = (id: string, label: string) => html`<button class="button plain" data-copy="${id}">${label}</button>`;

/** Long, so it may continue on the next line, but not within a byte. */
const bytes = (fingerprint: string) => fingerprint.split(":").map((byte, i) => html`${i > 0 && html`:<wbr>`}${byte}`);

const used = (at: number | null, t: Text) => at !== null && html`<p>${t.manage.lastUsed} ${time(at)}</p>`;

function gitKey({ git, github }: KeysView, t: Text): Html {
  const q = t.keys;
  if (!git || !github.signer) return html`<p class="alert">${t.github.noKey}</p>`;
  const ready = isReady(github);
  return html`<div class="panel">
${row("person", github.signer.name, html`<p>${github.signer.email}</p>`)}
${row("key", q.fingerprint, html`<p><code>${git.fingerprint}</code></p>${used(git.usedAt, t)}<span class="sr" id="public-key">${github.publicKey} AgentKeyStay</span>`, copy("public-key", t.client.copyKey))}
${row("repository", "GitHub", html`<p>${ready ? q.added : missing(github, t)}</p>`, html`<a class="button ${ready ? "plain" : "primary"}" href="/manage/github">${ready ? t.manage.openGitHub : github.app ? t.start.go : t.manage.connectGitHub}</a>`, !ready)}
${row("note", q.backup, html`<p>${q.noBackup}</p>`)}</div>`;
}

/** One form for a new app and for changes to one. The script fills it in, and opens the keystore in the browser. */
function appDialog({ repositories }: KeysView, t: Text): Html {
  const q = t.keys;
  const field = (label: string, control: Html, more = "") => html`<label class="field"${more && html` ${more}`}><span>${label}</span>${control}</label>`;
  return html`<dialog id="app-key"><form method="dialog"><h2 data-title="${q.newApp}"></h2>
${field(q.app, html`<input name="app" placeholder="com.example.app" pattern="[A-Za-z]\\w*(\\.[A-Za-z]\\w*)+" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" required>`)}
${field(q.repository, html`<select name="repository" required><option value="" hidden></option>${repositories.map(({ id, name }) => html`<option value="${id}">${name}</option>`)}</select>`)}
${field(q.file, html`<input type="file" name="file">`)}
${field(q.password, html`<input type="password" name="password" autocomplete="off">`, "hidden")}
${field(q.which, html`<select name="key"></select>`, "hidden")}
<div class="actions"><button type="button" class="button plain" data-dismiss>${t.client.cancel}</button><button class="button primary">${t.manage.save}</button></div>
${status}</form></dialog>`;
}

export function keysPage(page: Page, v: KeysView): Html {
  const t = texts[page.lang];
  const q = t.keys;
  const replaced = v.android.some(({ id, repositoryId }) => id === v.oldApp && repositoryId !== null);
  const command = `npx agentkeystay android --remove${v.service && v.service !== "agentkeystay" ? ` --name ${v.service}` : ""}`;
  // Without a repository to choose, there is nothing to fill in. The row for GitHub above says what is missing.
  const button = (label: string, app: object) => html`<button class="button plain" data-app="${JSON.stringify(app)}"${v.repositories.length === 0 && html` disabled`}>${label}</button>`;
  return managePage(page, "keys", html`<h1>${t.manage.nav.keys}</h1>
<section><h2 class="section">Git</h2>${gitKey(v, t)}</section>
<section><h2 class="section">Android</h2><div class="panel">${v.android.map(({ id, repository, repositoryId, fingerprint, usedAt }) => html`
${row("phone", id, html`<p>${repository}</p><p>${q.certificate} <code>${bytes(fingerprint)}</code></p>${used(usedAt, t)}`, html`<div class="actions">${button(q.edit, { id, repository, repositoryId })}${id !== v.oldApp &&
    html`<button class="button danger" data-intent="${JSON.stringify({ kind: "android.remove", app: id })}" data-ask="${fill(q.removeAsk, { app: id })}">${t.manage.remove}</button>`}</div>`)}`)}
${v.oldApp && row("key", fill(q.old, { app: v.oldApp }), html`<p><code id="old-key">${command}</code></p>`, copy("old-key", t.client.copyCommand), replaced)}
${v.android.length > 0 && row("note", q.backup, html`<p>${q.keystore}</p>`)}
${row("plus", v.android.length ? q.another : q.none, html``, button(q.add, {}))}</div>${status}</section>${appDialog(v, t)}`);
}
