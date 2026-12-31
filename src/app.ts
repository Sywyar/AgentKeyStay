import { assets, version } from "virtual:assets";
import { fingerprint as certificateFingerprint, loadApps, oldApp } from "./android/apps.ts";
import { android } from "./android/index.ts";
import { createApi } from "./api/index.ts";
import { reportInvalid } from "./api/push.ts";
import { isPaired, loadDashboard, loadOutcome, loadPairing, loadRequest, loadSession, needsSetup } from "./api/views.ts";
import { cleanup } from "./core/cleanup.ts";
import { lastLogged, lastPackages } from "./core/events.ts";
import { siteOrigin } from "./core/passkeys.ts";
import { loadRules } from "./core/rules.ts";
import { loadSettings, switchedOff } from "./core/settings.ts";
import { MAIN_HANDOFF, type Env, type Language } from "./core/types.ts";
import { handoff } from "./handoff/index.ts";
import { listHandoffs, showHandoff, tidy } from "./handoff/store.ts";
import { isConnected, listRepositories, loadGitHub } from "./git/connection.ts";
import { git } from "./git/index.ts";
import { signer } from "./git/signer.ts";
import { fingerprint } from "./git/ssh.ts";
import { createNotifier, vapidPublicKey } from "./push/index.ts";
import { devicePage, manifest, messagePage, pairingPage, requestPage, setupPage, signInPage } from "./web/focus.ts";
import { finishGitHubPage, githubPage } from "./web/github.ts";
import { handoffPage, handoffsPage } from "./web/handoff.ts";
import type { Html } from "./web/html.ts";
import { keysPage, type KeysView } from "./web/keys.ts";
import { nextStep, progress, startPage } from "./web/start.ts";
import { computersPage, logPage, overviewPage, repositoriesPage, rulesPage, settingsPage } from "./web/manage.ts";
import { language, texts } from "./web/text.ts";

const security = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "publickey-credentials-get=(self), publickey-credentials-create=(self), camera=(), microphone=(), geolocation=()",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

const page = (body: Html, status = 200, headers: Record<string, string> = {}) =>
  new Response(body.value, {
    status,
    headers: { ...security, ...headers, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", Vary: "Accept-Language, Cookie" },
  });

const redirect = (to: string, cookie?: string) =>
  new Response(null, { status: 303, headers: { ...security, Location: to, "Cache-Control": "no-store", ...(cookie && { "Set-Cookie": cookie }) } });

function asset(name: string, cache: string): Response | null {
  const file = Object.hasOwn(assets, name) ? assets[name] : undefined;
  if (!file) return null;
  const body = file.base64 ? Uint8Array.from(atob(file.body), (c) => c.charCodeAt(0)) : file.body;
  return new Response(body, { headers: { ...security, "Content-Type": file.type, "Cache-Control": cache } });
}

/** The only page with a form that leaves the site: GitHub takes the description of a new app this way. */
const toGitHub = { "Content-Security-Policy": security["Content-Security-Policy"].replace("form-action 'none'", "form-action https://github.com") };

async function loadKeys(env: Env): Promise<KeysView> {
  const [own, old] = [signer(env), oldApp(env)];
  const [github, repositories, usedAt, apps, packages] = await Promise.all([
    loadGitHub(env), listRepositories(env), lastLogged(env, "commit.signed", "tag.signed"), loadApps(env), lastPackages(env),
  ]);
  return {
    github,
    git: own && { fingerprint: await fingerprint(own.publicKey), usedAt },
    android: await Promise.all(apps.map(async ({ id, repository, repositoryId, certificate }) =>
      ({ id, repository, repositoryId, fingerprint: await certificateFingerprint(certificate), usedAt: packages.get(id) ?? null }))),
    oldApp: old?.id ?? null,
    repositories: repositories ?? [],
    service: env.NAME,
  };
}

const managePages = {
  "": overviewPage,
  computers: computersPage,
  rules: rulesPage,
  log: logPage,
  settings: settingsPage,
};

async function show(req: Request, env: Env, url: URL, lang: Language): Promise<Response> {
  const { pathname: path } = url;
  const at = { lang, path };
  const notFound = () => {
    const t = texts[lang].errorPage;
    return page(messagePage(at, "closed", t.title, { href: "/", text: t.home }), 404);
  };

  const [, kind, id] = /^\/([rp])\/([A-Za-z0-9_-]{22})$/.exec(path) ?? [];
  if (kind === "r" && id) {
    const [found, settings, session] = await Promise.all([loadRequest(env, id), loadSettings(env), loadSession(env, req)]);
    const outcome = found?.status === "approved" ? await loadOutcome(env, id) : null;
    return page(requestPage(at, found, settings.paused || switchedOff(env), session !== null, outcome), found ? 200 : 404);
  }
  if (kind === "p" && id) {
    const [found, session, paired] = await Promise.all([loadPairing(env, id), loadSession(env, req), isPaired(env, id)]);
    const rules = session && (await loadRules(env)).rules;
    return page(pairingPage(at, found, rules, paired), found ? 200 : 404);
  }
  if (path === "/setup") return page(setupPage(at, await needsSetup(env)));
  if (path === "/device") return page(devicePage(at));
  if (path === "/github") return page(finishGitHubPage(at));
  // Behind the # the code stays out of later requests, and the page can change its language.
  if (path === "/github/callback") return redirect("/github#" + new URLSearchParams([...url.searchParams].filter(([key]) => key === "code" || key === "state")));

  const session = await loadSession(env, req);
  if (path === "/") {
    if (session) return redirect("/manage");
    // Only a page of this site may follow the sign-in.
    const next = url.searchParams.get("next") ?? "";
    return page(signInPage(at, await needsSetup(env), /^\/(manage(\/[a-z]+)?|[rp]\/[\w-]{22})$/.test(next) ? next : "/manage"));
  }
  const section = /^\/manage(?:\/([a-z]+))?$/.exec(path);
  const name = section && (section[1] ?? "");
  if (name === null || !(name === "github" || name === "keys" || name === "repositories" || name === "handoff" || Object.hasOwn(managePages, name))) return notFound();
  if (!session) return redirect("/?next=" + path);
  if (name === "github") {
    const [found, dashboard] = await Promise.all([loadGitHub(env), loadDashboard(env)]);
    return page(githubPage(at, found, nextStep(found, dashboard, texts[lang]), progress(found, dashboard)), 200, toGitHub);
  }
  if (name === "keys") return page(keysPage(at, await loadKeys(env)));
  if (name === "handoff") {
    const [id, version] = ["r", "v"].map((key) => /^\d{1,15}$/.exec(url.searchParams.get(key) ?? "")?.[0]);
    if (!id) return page(handoffsPage(at, await listHandoffs(env)));
    const found = await showHandoff(env, Number(id), url.searchParams.get("n") ?? MAIN_HANDOFF, version ? Number(version) : undefined);
    return found ? page(handoffPage(at, found)) : redirect("/manage/handoff");
  }
  const [dashboard, key, github, apps] = await Promise.all([loadDashboard(env), vapidPublicKey(env), isConnected(env), loadApps(env)]);
  const context = { ...at, now: Math.floor(Date.now() / 1000), off: switchedOff(env), pushKey: !!key, github, origin: siteOrigin(env), android: apps.length > 0 };
  if (name === "repositories") return page(repositoriesPage(context, dashboard, github ? await listRepositories(env) : [], (url.searchParams.get("r") ?? "").split(".")));
  if (name === "" && dashboard.isNew) return page(startPage(context, dashboard, await loadGitHub(env)));
  return page(managePages[name as keyof typeof managePages](context, dashboard));
}

const api = createApi(git, android, handoff);

export const app = {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    // With two slashes at the start, a link or redirect to the same path would lead to another site.
    url.pathname = url.pathname.replace(/^\/{2,}/, "/");
    const path = url.pathname;
    const notifier = createNotifier(env);
    const answer = await api(req, env, ctx, notifier);
    if (answer) return answer;
    if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405, headers: { ...security, Allow: "GET, HEAD" } });

    if (path.startsWith("/assets/")) {
      const current = url.searchParams.get("v") === version;
      const file = asset(path.slice(8), current ? "public, max-age=31536000, immutable" : "no-cache");
      if (file) return file;
    }
    if (path === "/sw.js") return asset("sw.js", "no-cache")!;
    if (path === "/favicon.ico") return redirect("/assets/mark.svg");
    const lang = language(req);
    if (path === "/manifest.webmanifest")
      return Response.json(manifest(lang), { headers: { ...security, "Content-Type": "application/manifest+json", "Cache-Control": "no-cache", Vary: "Accept-Language, Cookie" } });

    const chosen = url.searchParams.get("lang");
    if (chosen === "zh" || chosen === "en")
      return redirect(path, `lang=${chosen}; Path=/; Max-Age=31536000; SameSite=Lax${url.protocol === "https:" ? "; Secure" : ""}`);
    const shown = await show(req, env, url, lang);
    reportInvalid(env, ctx, notifier);
    return shown;
  },
  async scheduled(_event, env) {
    await cleanup(env);
    await tidy(env);
  },
} satisfies ExportedHandler<Env>;
