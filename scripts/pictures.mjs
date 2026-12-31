// Renders the pictures of the README and the preview card for GitHub from the real pages: npm run pictures. Needs Chromium.
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { launch } from "../test/browser/chromium.mjs";
import { text, useLanguage } from "../cli/text.ts";
import { bundle } from "./build.mjs";

const out = fileURLToPath(new URL("../docs/images/", import.meta.url));
const { outputFiles } = await bundle({ entryPoints: ["scripts/samples.ts"], write: false, platform: "node" });
const { samples, assets } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

const titles = { en: "Add weather alerts", zh: "新增天气预警" };
const card = (lang) => /<article[\s\S]*<\/article>/.exec(samples(lang)["request-commit"]())[0];

const style = `
html, body { background: transparent; min-height: 0; }
main { position: relative; overflow: hidden; display: grid; grid-template-rows: 100%; align-items: center; max-width: none !important; margin: 0 !important; }
.tag { width: 488px; align-self: start; }
.tag::before { height: 200px !important; }
.hero { width: 1040px; height: 700px; grid-template-columns: 1fr 352px; gap: 40px; padding: 0 44px 0 40px !important; border-radius: 20px; background: var(--field); }
.hero .tag { zoom: 0.72; margin-top: 60px; }
.left { display: grid; gap: 24px; }
.terminal { padding: 22px 24px; border-radius: 14px; background: #1b1a17; color: #f2f0eb; box-shadow: 0 0 0 1px rgb(242 240 235 / 0.14); font: 14.5px/1.8 var(--mono); white-space: pre; }
.terminal i { font-style: normal; color: #b0aca3; }
.terminal b { color: #e3a92a; }
.row { display: flex; align-items: center; gap: 14px; padding: 18px 22px; border-radius: 14px; background: var(--ground); box-shadow: 0 0 0 1px var(--line); font-size: 17px; }
.row .face { flex: none; display: grid; place-items: center; width: 42px; height: 42px; border-radius: 50%; background: var(--ink); color: var(--ground); font-weight: 700; }
.row p { flex: 1; line-height: 1.4; color: var(--ink); }
.row small { display: block; font-size: 15px; color: var(--soft); }
.row em { padding: 3px 13px; border: 1.5px solid; border-radius: 99px; color: var(--done); font-size: 15px; font-style: normal; font-weight: 650; }
@media (prefers-color-scheme: dark) { .row em { color: #4fb8aa; } }
.preview { width: 1280px; height: 640px; grid-template-columns: 1fr 440px; padding: 0 80px !important; background: var(--field); }
.preview .tag { zoom: 0.9; margin-top: 78px; }
.logo { display: flex; align-items: center; gap: 16px; font-size: 38px; }
.logo svg { width: 58px; height: 58px; }
.pitch h1 { margin-top: 36px; font-size: 68px; line-height: 1.12; letter-spacing: -0.02em; }
.pitch p { margin-top: 26px; font-size: 27px; line-height: 1.45; color: var(--soft); }
`;
const page = (lang, body) => `<!doctype html><html lang="${lang}"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><style>${style}</style><body class="focus">${body}</html>`;
/** What `git commit` prints in a terminal, in the words of the program itself. */
const terminal = (lang) => {
  useLanguage(lang);
  const lines = `AgentKeyStay: ${text.sign.needed("main", "lin/weather-app", false)}\n${text.link("https://keys.example.com/r/Vt3mXc8QpLrN5sYwZk2aHg", "<b>K7M-4XQ</b>")}${text.waiting}`;
  return `<div class="terminal"><i>$</i> git commit -m "${titles[lang]}"\n${lines}\n[main 5c7d9e2] ${titles[lang]}\n 3 files changed, 84 insertions(+), 2 deletions(-)</div>`;
};
const hero = (lang) => page(lang, `<main class="hero"><div class="left">${terminal(lang)}
<div class="row"><span class="face">L</span><p><b>${titles[lang]}</b><small>lin · 5c7d9e2</small></p><em>Verified</em></div></div>${card(lang)}</main>`);
const preview = page("en", `<main class="preview"><div class="pitch"><div class="logo">${assets["mark.svg"].body}<span>Agent<b>KeyStay</b></span></div><h1>Agents commit.<br>The key stays.</h1><p>Verified Git commits from coding agents,<br>approved with a passkey.</p></div>${card("en")}</main>`);

const pages = { "/en": () => hero("en"), "/zh": () => hero("zh"), "/preview": () => preview };
const server = createServer((req, res) => {
  if (req.url === "/app.css") return void res.setHeader("Content-Type", "text/css").end(assets["app.css"].body);
  res.setHeader("Content-Type", "text/html; charset=utf-8").end(pages[req.url]?.() ?? "");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await launch();
try {
  await mkdir(out, { recursive: true });
  const jobs = [["/en", "light"], ["/en", "dark"], ["/zh", "light"], ["/zh", "dark"], ["/preview", "light"]];
  await Promise.all(jobs.map(async ([path, mode]) => {
    const { cdp, open, run } = await browser.page();
    const social = path === "/preview";
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1300, height: 700, deviceScaleFactor: social ? 1 : 2, mobile: false });
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: mode }, { name: "prefers-reduced-motion", value: "reduce" }] });
    await cdp("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
    await open(`http://127.0.0.1:${server.address().port}${path}`);
    const { width, height } = await run("(({ width, height }) => ({ width, height }))(document.querySelector('main').getBoundingClientRect())");
    const { data } = await cdp("Page.captureScreenshot", { ...(social ? { format: "png" } : { format: "webp", quality: 92 }), clip: { x: 0, y: 0, width, height, scale: 1 } });
    await writeFile(out + (social ? "preview.png" : `approval${path.replace("/", "-")}-${mode}.webp`), Buffer.from(data, "base64"));
  }));
} finally {
  await browser.close();
  server.close();
}
