// Renders the PNG icons from the logo. Run only after changing it. Needs Chromium.
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const out = fileURLToPath(new URL("../src/web/assets/", import.meta.url));
const tag = "M21 5h22l13 13v35a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6V18z";
const hole = "M32 19a9 9 0 0 0-4.6 16.7L25 48h14l-2.4-12.3A9 9 0 0 0 32 19z";
// App icons are an ink tag on brass, with room for the round mask of Android.
const icon = (scale) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="100%" height="100%">
<rect width="64" height="64" fill="#e3a92a"/><g transform="translate(32 32) scale(${scale}) translate(-32 -32)"><path fill="#1b1a17" d="${tag}"/><path fill="#e3a92a" d="${hole}"/></g></svg>`;

const dir = await mkdtemp(join(tmpdir(), "aks-icons-"));
try {
  await Promise.all(
    [["icon-180.png", 180, 0.72], ["icon-192.png", 192, 0.72], ["icon-512.png", 512, 0.72], ["icon-mask.png", 512, 0.56]].map(async ([name, size, scale]) => {
      const page = join(dir, name + ".html");
      await writeFile(page, `<!doctype html><style>*{margin:0}html,body{width:${size}px;height:${size}px;overflow:hidden}svg{display:block}</style>${icon(scale)}`);
      await run(process.env.CHROMIUM ?? "chromium", ["--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${join(dir, name)}`,
        `--window-size=${size},${size}`, `--screenshot=${join(out, name)}`, "file://" + page], { timeout: 40000 });
    }),
  );
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
