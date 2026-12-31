import type { GitHubView } from "../git/connection.ts";
import { isReady, missing } from "./github.ts";
import { html, type Html } from "./html.ts";
import { icon, type Icon } from "./icons.ts";
import { managePage, status, time, type Page } from "./layout.ts";
import { texts, type Text } from "./text.ts";

export type KeysView = {
  github: GitHubView;
  /** Null when the deployment is incomplete. */
  git: { fingerprint: string; usedAt: number | null } | null;
  android: { id: string; repository: string; fingerprint: string; usedAt: number | null }[];
  /** Name of the service in Cloudflare, as far as it is known. */
  service: string | undefined;
};

const row = (shape: Icon, title: string, body: Html, action: Html | null = null, todo = false) =>
  html`<div class="row${todo ? " todo" : ""}">${icon(shape)}<div><b>${title}</b>${body}</div>${action}</div>`;

const copy = (id: string, label: string) => html`<button class="button plain" data-copy="${id}">${label}</button>`;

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

/** Keys are only shown here. Adding or replacing one needs access to Cloudflare, which the service does not have. */
export function keysPage(page: Page, v: KeysView): Html {
  const t = texts[page.lang];
  const q = t.keys;
  const command = `npx agentkeystay android release.p12${v.service && v.service !== "agentkeystay" ? ` --name ${v.service}` : ""}`;
  return managePage(page, "keys", html`<h1>${t.manage.nav.keys}</h1>
<section><h2 class="section">Git</h2>${gitKey(v, t)}</section>
<section><h2 class="section">Android</h2><div class="panel">${v.android.map((app, i) => html`
${row("phone", app.id, html`<p>${app.repository}</p>`)}
${row("key", q.certificate, html`<p><code id="certificate-${i}">${app.fingerprint}</code></p>${used(app.usedAt, t)}`, copy(`certificate-${i}`, t.client.copyFingerprint))}
${row("note", q.backup, html`<p>${q.keystore}</p>`)}`)}
${row(v.android.length ? "pencil" : "plus", v.android.length ? q.replace : q.add, html`<p><code id="android">${command}</code></p>`, copy("android", t.client.copyCommand))}</div>${status}</section>`);
}
