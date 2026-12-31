// Runs the service locally with an empty database: npm run dev, then open the link shown.
import { createHash, randomBytes, webcrypto } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { bundle } from "./build.mjs";
import { fakeGitHub } from "./fake-github.ts";

export const signer = { name: "Lin Example", email: "lin@example.com" };

/** Fresh secrets for one run, in the form in which the Worker expects them. */
export async function secrets() {
  const [push, signing] = await Promise.all([
    webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]),
    webcrypto.subtle.generateKey("Ed25519", true, ["sign"]),
  ]);
  const jwk = await webcrypto.subtle.exportKey("jwk", signing.privateKey);
  return {
    RECORD_KEY: randomBytes(32).toString("base64url"),
    VAULT_KEY: randomBytes(32).toString("base64url"),
    PUSH_KEY: JSON.stringify(await webcrypto.subtle.exportKey("jwk", push.privateKey)),
    SIGNING_JWK: JSON.stringify(jwk),
    SIGNING_PUBLIC_KEY: jwk.x,
    SIGNER_NAME: signer.name,
    SIGNER_EMAIL: signer.email,
  };
}

export async function migrate(db) {
  const folder = new URL("../migrations/", import.meta.url);
  for (const file of (await readdir(folder)).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = (await readFile(new URL(file, folder), "utf8")).replace(/^\s*--.*$/gm, "");
    await db.batch(sql.split(";").filter((s) => s.trim()).map((s) => db.prepare(s)));
  }
}

/** Sends requests for GitHub to the stand-in and everything else, such as notifications, to the network. */
export const outside = (github) => (request) => (["api.github.com", "token.actions.githubusercontent.com"].includes(new URL(request.url).hostname) ? github.handle(request) : fetch(request));

const freePort = () => new Promise((resolve) => {
  const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

export async function start(port = 0, extra = {}) {
  const { outputFiles } = await bundle({ entryPoints: ["scripts/dev-worker.ts"], write: false });
  const code = randomBytes(32).toString("base64url");
  const github = fakeGitHub();
  // Passkeys are tied to the exact origin, so the port has to be known before the Worker starts.
  port ||= await freePort();
  const origin = `http://localhost:${port}`;
  const mf = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1", port, cf: false, modules: true, script: outputFiles[0].text, compatibilityDate: "2026-12-08", d1Databases: ["DB"],
    outboundService: outside(github),
    bindings: {
      ...(await secrets()),
      ORIGIN: origin,
      SETUP_DIGEST: createHash("sha256").update(code).digest("base64url"),
      SETUP_EXPIRES: String(Math.floor(Date.now() / 1000) + 3600),
      ...extra,
    },
  }));
  const db = await mf.getD1Database("DB");
  await migrate(db);
  return { origin, setup: `${origin}/setup#${code}`, db, github, stop: () => mf.dispose() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { setup, github } = await start(Number(process.env.PORT ?? 8787));
  const app = github.addRepository("weather-app");
  github.addCommit(app, "Fix chart colours in dark mode", [], "main");
  github.addRepository("a-new-project", { private: false });
  console.log(`Register a passkey: ${setup}\nGitHub is invented here. It has lin/weather-app and the empty lin/a-new-project.\nThe database is empty again after a restart.`);
}
