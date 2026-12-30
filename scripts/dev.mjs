// Runs the service locally with an empty database: npm run dev, then open the link shown.
import { createHash, randomBytes, webcrypto } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { bundle } from "./build.mjs";

export async function start(port = 0, extra = {}) {
  const { outputFiles } = await bundle({ entryPoints: ["scripts/dev-worker.ts"], write: false });
  const { privateKey } = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const code = randomBytes(32).toString("base64url");
  // Passkeys are tied to the exact origin, so the port has to be known before the Worker starts.
  port ||= await new Promise((resolve) => import("node:net").then(({ createServer }) => {
    const probe = createServer().listen(0, "127.0.0.1", () => { const { port: free } = probe.address(); probe.close(() => resolve(free)); });
  }));
  const origin = `http://localhost:${port}`;
  const mf = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1", port, cf: false, modules: true, script: outputFiles[0].text, compatibilityDate: "2026-12-08", d1Databases: ["DB"],
    bindings: {
      ORIGIN: origin,
      RECORD_KEY: randomBytes(32).toString("base64url"),
      SETUP_DIGEST: createHash("sha256").update(code).digest("base64url"),
      SETUP_EXPIRES: String(Math.floor(Date.now() / 1000) + 3600),
      PUSH_KEY: JSON.stringify(await webcrypto.subtle.exportKey("jwk", privateKey)),
      ...extra,
    },
  }));
  const db = await mf.getD1Database("DB");
  const folder = new URL("../migrations/", import.meta.url);
  for (const file of (await readdir(folder)).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = (await readFile(new URL(file, folder), "utf8")).replace(/^\s*--.*$/gm, "");
    await db.batch(sql.split(";").filter((s) => s.trim()).map((s) => db.prepare(s)));
  }
  return { origin, setup: `${origin}/setup#${code}`, db, stop: () => mf.dispose() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { setup } = await start(Number(process.env.PORT ?? 8787));
  console.log(`Register a passkey: ${setup}\nThe database is empty again after a restart.`);
}
