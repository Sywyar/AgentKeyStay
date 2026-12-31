// Sample content for the page preview. All names are invented.
import type { AccessRequest, Device, Grant, Language, LogEvent, Pairing, Passkey } from "../src/core/types.ts";
import { devicePage, pairingPage, requestPage, setupPage, signInPage, messagePage } from "../src/web/focus.ts";
import type { GitHubView } from "../src/git/connection.ts";
import type { Version } from "../src/handoff/store.ts";
import { finishGitHubPage, githubPage } from "../src/web/github.ts";
import { handoffPage, handoffsPage } from "../src/web/handoff.ts";
import { computersPage, logPage, overviewPage, repositoriesPage, rulesPage, settingsPage, type Dashboard, type ManageContext } from "../src/web/manage.ts";
import { keysPage, type KeysView } from "../src/web/keys.ts";
import { nextStep, startPage } from "../src/web/start.ts";
import { texts } from "../src/web/text.ts";
export { assets } from "virtual:assets";
export { manifest } from "../src/web/focus.ts";

const now = Math.floor(Date.now() / 1000);
const id = (n: number) => String(n).padStart(22, "A");
const token = "x".repeat(43);

export function samples(lang: Language): Record<string, () => string> {
  const zh = lang === "zh";
  const page = (path: string) => ({ lang, path });
  const base: AccessRequest = {
    id: id(1), type: "git.branch", action: "default_branch", duration: 3600, code: "K7M-4XQ", tokenDigest: token, status: "pending",
    subject: { repository: "lin/weather-app", repositoryId: 1, private: true, branch: "main", defaultBranch: true, head: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
      headTitle: zh ? "修复夜间模式下的图表颜色" : "Fix chart colours in dark mode", permissions: ["sign", "push"] },
    reason: zh ? "合并天气预警功能，并更新说明文档。" : "Merge the weather alert feature and update the documentation.",
    deviceId: id(2), client: zh ? "书房电脑" : "Study desktop", createdAt: now - 20, expiresAt: now + 760,
  };
  const change = (over: Partial<AccessRequest>, subject: Partial<AccessRequest["subject"]> = {}): AccessRequest => ({ ...base, ...over, subject: { ...base.subject, ...subject } });
  const cloud = { deviceId: null, client: "ChatGPT", action: "temporary" as const };
  const several = change({ ...cloud, others: [
    { ...base.subject, repository: "lin/notes", repositoryId: 2, branch: "feature/map-layers", defaultBranch: false, head: null, headTitle: undefined },
    { ...base.subject, repository: "lin/map-tiles", repositoryId: 3, private: false, branch: "feature/map-layers", defaultBranch: false, headTitle: zh ? "新增地形图层" : "Add a terrain layer" },
  ] });
  const grant = (n: number, over: Partial<Grant>, subject: Partial<Grant["subject"]>): Grant => ({
    id: id(n), type: "git.branch", subject: { ...base.subject, defaultBranch: false, ...subject }, deviceId: id(2), client: base.client, tokenDigest: token, signed: 3, createdAt: now - 900, expiresAt: now + 2520, ...over,
  });
  const devices: Device[] = [
    { id: id(2), name: base.client, system: "Windows 11", tokenDigest: token, createdAt: now - 9e5, lastUsedAt: now - 240 },
    { id: id(3), name: zh ? "旧笔记本" : "Old laptop", system: "macOS 26", tokenDigest: token, createdAt: now - 8e6, lastUsedAt: now - 3e6 },
  ];
  const passkeys: Passkey[] = [
    { id: id(4), name: zh ? "Edge · Windows" : "Edge on Windows", publicKey: "", algorithm: -7, signCount: 0, synced: false, createdAt: now - 9e5, lastUsedAt: now - 700 },
    { id: id(5), name: "iPhone", publicKey: "", algorithm: -7, signCount: 0, synced: true, createdAt: now - 8e5, lastUsedAt: now - 90000 },
  ];
  const who = { client: base.client, repository: "lin/weather-app" };
  const events: LogEvent[] = ([
    ["commit.signed", { ...who, commit: "9f8e7d6c5b4a" }], ["handoff.saved", { ...who, branch: "" }], ["request.approved", { ...who }], ["request.approved", { ...who, repository: "lin/notes", auto: true }],
    ["record.invalid", {}], ["rule.changed", { all: true, action: "default_branch", mode: "auto" }], ["tag.signed", { ...who, tag: "v1.4.0" }],
    ["github.connected", { name: "lin" }], ["token.issued", { ...who, access: "push" }], ["device.added", { name: devices[1]!.name }], ["request.rejected", { ...who, client: "ChatGPT" }], ["passkey.added", { name: "iPhone" }],
  ] as [LogEvent["kind"], LogEvent["detail"]][]).map(([kind, detail], i) => ({ id: 99 - i, at: now - i * i * 1900 - 60, kind, detail }));
  const full: Dashboard = {
    settings: { id: "main", paused: false }, devices, passkeys, events,
    grants: [grant(6, {}, { branch: "fix/login", repository: "lin/notes", repositoryId: 2 }), grant(7, { client: "ChatGPT", deviceId: null, signed: 0, expiresAt: now + 1100, others: several.others }, { branch: "main", defaultBranch: true }),
      grant(8, { type: "git.tag", signed: 0, expiresAt: now + 540 }, { tag: "v1.4.1", permissions: ["tag"] }),
      grant(13, { type: "handoff", signed: 0, expiresAt: now + 2900 }, { branch: "", head: null, permissions: ["handoff"] })],
    pending: [base],
    rules: { id: "main", modes: { default_branch: "auto" }, repositories: { 2: { name: "lin/notes", modes: { default_branch: "ask", tag: "never" } }, 11: { name: "lin/blog", modes: { branch: "ask" } }, 12: { name: "lin/recipes", modes: { branch: "ask" } } } },
    push: [{ id: id(9), name: passkeys[0]!.name, endpoint: "", p256dh: "", auth: "", language: lang, createdAt: now - 5e5 }],
    isNew: false,
  };
  const none: Dashboard = { settings: { id: "main", paused: false }, grants: [], pending: [], devices: [], passkeys: [passkeys[0]!], rules: { id: "main", modes: {}, repositories: {} }, push: [], events: [], isNew: true };
  const ctx = (path: string): ManageContext => ({ ...page(path), now, off: false, pushKey: true, github: true, origin: "https://keys.example.com", android: false });
  const build = change({ type: "android.package", action: "package", deviceId: null, run: "18273645501", client: "GitHub Actions", duration: 900, reason: "" }, { tag: "android-v1.4.1", permissions: ["package"], app: { id: "com.example.weather", version: "1.4.1", build: 27, digest: token } });
  const version = (n: number, over: Partial<Version> = {}): Version => ({ repositoryId: 1, name: "main", version: n, repository: "lin/weather-app", client: n % 3 ? base.client : "ChatGPT", paired: n % 3 !== 0, savedAt: now - (12 - n) * 40000 - 600, ...over });
  const versions = [12, 11, 10, 9].map((n) => version(n));
  const handoffs = [versions[0]!, version(4, { name: "feature/map-layers", savedAt: now - 9000 }), version(2, { name: "login", savedAt: now - 4e5 }), version(3, { repositoryId: 2, repository: "lin/notes", savedAt: now - 2e5 }), version(41, { repositoryId: 3, repository: "lin/a-new-project", client: devices[1]!.name, savedAt: now - 3e6 })];
  const note = zh
    ? "# 目标\n\n让图表在夜间模式下也清楚易读\n\n## 已完成\n\n- 新配色已写进 src/theme.ts，对比度测试通过\n- 折线图和柱状图已改用新配色\n\n## 下一步\n\n1. 修改雷达图，它仍然写死了颜色\n2. 在手机上检查一遍，再合并 fix/dark-charts\n\n## 注意\n\n- 地图图例暂时不要动，等新的图层合并后再改"
    : "# Goal\n\nMake the charts readable in dark mode\n\n## Done\n\n- New colours are in src/theme.ts, and the contrast test passes\n- Line and bar charts use them\n\n## Next\n\n1. Change the radar chart, which still has fixed colours\n2. Check it on a phone, then merge fix/dark-charts\n\n## Notes\n\n- Leave the map legend alone until the new layers are merged";
  const repositories = ["weather-app", "notes", "a-new-project", ..."garden lights chess-clock photo-sorter homepage dotfiles tide-table".split(" ")].map((name, i) => ({ id: String(i + 1), name: "lin/" + name })).concat({ id: "11", name: "lin/blog" }, { id: "12", name: "lin/recipes" });
  const paused = { ...full, settings: { id: "main" as const, paused: true, pausedAt: now - 60 } };
  const pairing: Pairing = { id: id(10), name: zh ? "客厅电脑" : "Living room PC", system: "Windows 11", code: "R2T-9HW", tokenDigest: token, status: "pending", createdAt: now, expiresAt: now + 800 };
  const t = texts[lang];
  const app: NonNullable<GitHubView["app"]> = { slug: "agentkeystay-x7k2q9", owner: "lin", state: "ready", repositories: { count: 3, names: ["weather-app", "notes", "a-new-project"], all: false }, workflows: true, key: "signing" };
  const connected: GitHubView = { publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJ8mV0b3nTqk5r2w7XcYpLzD4sHfGtUe1oRiNaQvKjBx", signer: { name: "Lin Example", email: "lin@example.com" }, app, create: null };
  const github = (over: Partial<GitHubView>) => githubPage(page("/manage/github"), { ...connected, ...over });
  const unconnected: GitHubView = { ...connected, app: null, create: { state: "1", manifests: ["{}", "{}"] } };
  const begin = (over: Partial<Dashboard>, view = connected) => startPage({ ...ctx("/manage"), github: view.app !== null }, { ...none, ...over }, view);
  const signed = (name: string, repository: string, usedAt: number | null, repositoryId: number | null = 1) => ({
    id: "com.example." + name, repository: "lin/" + repository, repositoryId, usedAt,
    fingerprint: Array.from({ length: 32 }, (_, i) => (i * 37 + name.length * 11).toString(16).slice(-2).padStart(2, "0").toUpperCase()).join(":"),
  });
  const keys = (over: Partial<KeysView>) => keysPage(page("/manage/keys"), {
    github: connected, git: { fingerprint: "SHA256:q0T1m9Xo4uVbR7sJ2kLwZc8NfYhD5gEaPi3rQxWtB6M", usedAt: now - 260 },
    android: [signed("garden", "garden", null, 4), signed("weather", "weather-app", now - 2e5)], oldApp: null, repositories, service: "agentkeystay", ...over });
  const pages = {
    "request": () => requestPage(page("/r/x"), base, false, true),
    "request-commit": () => requestPage(page("/r/x"), change({ reason: zh ? "新增天气预警" : "Add weather alerts" }, { permissions: ["sign"] }), false, true), // In the pictures of the README.
    "request-cloud": () => requestPage(page("/r/x"), change(cloud, { branch: "feature/map-layers", defaultBranch: false }), false, true),
    "request-several": () => requestPage(page("/r/x"), several, false, true),
    "request-several-signed-out": () => requestPage(page("/r/x"), several, false, false),
    "request-several-approved": () => requestPage(page("/r/x"), { ...several, status: "approved" }, false, true, { live: true, signed: 4 }),
    "request-signed-out": () => requestPage(page("/r/x"), change(cloud), false, false),
    "request-workflow": () => requestPage(page("/r/x"), change({ action: "workflow", reason: "" }, { permissions: ["sign", "push", "workflow"], branch: "ci/faster-tests", defaultBranch: false }), false, true),
    "request-initial": () => requestPage(page("/r/x"), change({ type: "git.initial", action: "initial" }, { head: null, headTitle: undefined, repository: "lin/a-new-project" }), false, true),
    "request-tag": () => requestPage(page("/r/x"), change({ type: "git.tag", action: "tag", duration: 900 }, { tag: "v1.4.1", permissions: ["tag"] }), false, true),
    "request-package": () => requestPage(page("/r/x"), build, false, false),
    "request-package-approved": () => requestPage(page("/r/x"), { ...build, status: "approved" }, false, true, { live: true, signed: 0 }),
    "request-package-long": () => requestPage(page("/r/x"), change({ ...build }, { ...build.subject, app: { ...build.subject.app!, id: "com.example.a_very_long_application_name.for.weather", version: "2026.12.31-beta.1+build.20261231.1" } }), false, true),
    "request-handoff": () => requestPage(page("/r/x"), change({ ...cloud, type: "handoff", duration: 86400, reason: "" }, { branch: "", defaultBranch: false, head: null, permissions: ["handoff"] }), false, true),
    "request-with-handoff": () => requestPage(page("/r/x"), change(cloud, { branch: "feature/map-layers", defaultBranch: false, permissions: ["sign", "push", "handoff"] }), false, true),
    "request-hostile": () => requestPage(page("/r/x"), change({ ...cloud, client: "<img src=x onerror=alert(1)>", reason: "</script><script>alert(1)</script> ".repeat(12) }, { repository: "lin/" + "very-long-repository-name-".repeat(3), branch: "feature/" + "x".repeat(120), defaultBranch: false }), false, true),
    "request-paused": () => requestPage(page("/r/x"), base, true, true),
    "request-approved": () => requestPage(page("/r/x"), change({ status: "approved" }), false, true, { live: true, signed: 0 }),
    "request-ended": () => requestPage(page("/r/x"), change({ status: "approved" }), false, true, { live: false, signed: 1 }),
    "request-rejected": () => requestPage(page("/r/x"), change({ status: "rejected" }), false, true),
    "request-expired": () => requestPage(page("/r/x"), change({ status: "expired" }), false, true),
    "request-missing": () => requestPage(page("/r/x"), null, false, true),
    "pairing": () => pairingPage(page("/p/x"), pairing, none.rules, false),
    "pairing-signed-out": () => pairingPage(page("/p/x"), pairing, null, false),
    "pairing-done": () => pairingPage(page("/p/x"), { ...pairing, status: "approved" }, none.rules, true),
    "pairing-removed": () => pairingPage(page("/p/x"), { ...pairing, status: "approved" }, none.rules, false),
    "sign-in": () => signInPage(page("/"), false, "/manage"),
    "sign-in-waiting": () => signInPage(page("/"), true, "/manage"),
    "setup": () => setupPage(page("/setup"), true),
    "device": () => devicePage(page("/device")),
    "not-found": () => messagePage(page("/"), "closed", t.errorPage.title, { href: "/", text: t.errorPage.home }),
    "start": () => begin({}, unconnected),
    "start-key": () => begin({}, { ...connected, app: { ...app, key: "missing" } }),
    "start-computer": () => begin({ passkeys }),
    "start-commit": () => begin({ passkeys, devices: [devices[0]!] }),
    "start-request": () => begin({ passkeys, devices: [devices[0]!], pending: [base] }),
    "overview": () => overviewPage(ctx("/manage"), full),
    "overview-empty": () => overviewPage({ ...ctx("/manage"), github: false }, none),
    "overview-paused": () => overviewPage(ctx("/manage"), paused),
    "computers": () => computersPage(ctx("/manage/computers"), full),
    "computers-empty": () => computersPage(ctx("/manage/computers"), none),
    "rules": () => rulesPage(ctx("/manage/rules"), full),
    "rules-open": () => rulesPage(ctx("/manage/rules"), { ...full, rules: { id: "main", modes: { default_branch: "auto", temporary: "auto", workflow: "auto", initial: "auto", tag: "auto" }, repositories: { 2: { name: "lin/notes", modes: { workflow: "auto", tag: "never" } } } } }),
    "rules-android": () => rulesPage({ ...ctx("/manage/rules"), android: true }, { ...full, rules: { ...full.rules, modes: { package: "auto" } } }),
    "overview-android": () => overviewPage({ ...ctx("/manage"), android: true }, { ...full, pending: [build] }),
    "rules-empty": () => rulesPage(ctx("/manage/rules"), none),
    "repositories": () => repositoriesPage(ctx("/manage/repositories"), full, repositories, ["2", "11"]),
    "repositories-unknown": () => repositoriesPage(ctx("/manage/repositories"), full, null, []),
    "repositories-empty": () => repositoriesPage({ ...ctx("/manage/repositories"), github: false }, none, [], []),
    "handoffs": () => handoffsPage(page("/manage/handoff"), handoffs),
    "handoffs-empty": () => handoffsPage(page("/manage/handoff"), []),
    "handoff": () => handoffPage(page("/manage/handoff"), { shown: versions[0]!, text: note, versions }),
    "handoff-old": () => handoffPage(page("/manage/handoff"), { shown: { ...versions[2]!, name: "feature/map-layers" }, text: note, versions: versions.map((one) => ({ ...one, name: "feature/map-layers" })) }),
    "handoff-unreadable": () => handoffPage(page("/manage/handoff"), { shown: versions[0]!, text: null, versions }),
    "keys": () => keys({}),
    "keys-old-app": () => keys({ android: [signed("weather", "weather-app", now - 2e5, null)], oldApp: "com.example.weather", service: "team-keys" }),
    "keys-replaced-app": () => keys({ oldApp: "com.example.weather" }),
    "keys-no-app": () => keys({ android: [] }),
    "keys-new": () => keys({ github: unconnected, git: { fingerprint: "SHA256:q0T1m9Xo4uVbR7sJ2kLwZc8NfYhD5gEaPi3rQxWtB6M", usedAt: null }, android: [], repositories: [] }),
    "keys-none": () => keys({ github: { ...unconnected, publicKey: null, signer: null }, git: null, android: [], repositories: [] }),
    "log": () => logPage(ctx("/manage/log"), full),
    "settings": () => settingsPage(ctx("/manage/settings"), full),
    "settings-one-passkey": () => settingsPage({ ...ctx("/manage/settings"), github: false }, none),
    "github-new": () => github(unconnected),
    "github-no-repository": () => github({ app: { ...app, repositories: { count: 0, names: [], all: false }, workflows: null, key: "missing" } }),
    "github-all": () => github({ app: { ...app, repositories: { ...app.repositories!, count: 42, all: true } } }),
    "github-ready": () => github({ app: { ...app, workflows: false } }),
    "github-next": () => githubPage(page("/manage/github"), connected, nextStep(connected, none, t)),
    "github-deleted": () => github({ app: { ...app, state: "deleted", repositories: null, workflows: null, key: null } }),
    "github-unknown": () => github({ app: { ...app, state: "unknown", repositories: null, workflows: null, key: null } }),
    "github-no-key": () => github({ publicKey: null, signer: null }),
    "github-login-key": () => github({ app: { ...app, key: "login" } }),
    "github-other-account": () => github({ signer: { name: "Lin Example", email: "4242+lin@users.noreply.github.com" }, app: { ...app, owner: "lin-work" } }),
    "github-finish": () => finishGitHubPage(page("/github")),
  };
  return Object.fromEntries(Object.entries(pages).map(([name, make]) => [name, () => make().value]));
}
