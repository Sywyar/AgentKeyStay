// Bundles the Worker and the command line. Files for the browser are embedded as "virtual:assets".
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build, transform } from "esbuild";

const root = new URL("../", import.meta.url);
const files = {
  "app.css": ["src/web/assets/app.css", "text/css; charset=utf-8"],
  "app.js": ["src/web/assets/app.js", "text/javascript; charset=utf-8"],
  "push.js": ["src/push/client.js", "text/javascript; charset=utf-8"],
  "keystore.js": ["src/android/keystore.ts", "text/javascript; charset=utf-8"],
  "sw.js": ["src/push/sw.js", "text/javascript; charset=utf-8"],
  "mark.svg": ["src/web/assets/mark.svg", "image/svg+xml"],
  "icon-180.png": ["src/web/assets/icon-180.png", "image/png"],
  "icon-192.png": ["src/web/assets/icon-192.png", "image/png"],
  "icon-512.png": ["src/web/assets/icon-512.png", "image/png"],
  "icon-mask.png": ["src/web/assets/icon-mask.png", "image/png"],
};

export async function collect() {
  const assets = {};
  const hash = createHash("sha256");
  await Promise.all(
    Object.entries(files).map(async ([name, [path, type]]) => {
      if (path.endsWith(".ts")) {
        // This one shares code with the Worker.
        const { outputFiles } = await build({ entryPoints: [path], absWorkingDir: fileURLToPath(root), bundle: true, write: false, minify: true, format: "esm", target: "es2022" });
        assets[name] = { type, body: outputFiles[0].text };
        return;
      }
      const raw = await readFile(new URL(path, root));
      if (type === "image/png") assets[name] = { type, body: raw.toString("base64"), base64: true };
      else if (/\.(css|js)$/.test(name)) {
        const loader = name.endsWith(".css") ? "css" : "js";
        const { code } = await transform(raw.toString(), { loader, minify: true, target: "es2022" });
        assets[name] = { type, body: code };
      } else assets[name] = { type, body: raw.toString().trim() };
    }),
  );
  const sorted = Object.fromEntries(Object.keys(files).map((name) => [name, assets[name]]));
  for (const [name, { body }] of Object.entries(sorted)) hash.update(name + "\0" + body + "\0");
  return { assets: sorted, version: hash.digest("hex").slice(0, 10) };
}

const embedded = {
  name: "assets",
  setup(b) {
    b.onResolve({ filter: /^virtual:assets$/ }, () => ({ path: "assets", namespace: "virtual" }));
    b.onLoad({ filter: /.*/, namespace: "virtual" }, async () => {
      const { assets, version } = await collect();
      return { contents: `export const assets=${JSON.stringify(assets)};export const version=${JSON.stringify(version)};`, loader: "js" };
    });
  },
};

const { version } = JSON.parse(await readFile(new URL("package.json", root), "utf8"));

/** @param {import("esbuild").BuildOptions} options */
export const bundle = (options) =>
  build({ bundle: true, define: { VERSION: JSON.stringify(version) }, format: "esm", target: "es2022", platform: "browser", plugins: [embedded], absWorkingDir: fileURLToPath(root), ...options });

/** The command line as one file without dependencies. */
export const bundleCli = (options) => bundle({ entryPoints: ["cli/index.ts"], platform: "node", target: "node24", ...options });

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!existsSync(new URL("src/web/assets/icon-512.png", root))) throw new Error("Run scripts/icons.mjs first.");
  await Promise.all([
    bundle({ entryPoints: ["src/index.ts"], outfile: "dist/worker.js", minify: true }),
    bundleCli({ outfile: "dist/cli.mjs" }),
  ]);
  console.log("dist/worker.js\ndist/cli.mjs");
}
