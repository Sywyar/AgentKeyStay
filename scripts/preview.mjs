// Serves every page state with sample content: npm run preview, then open the address shown.
import { createServer } from "node:http";
import { bundle } from "./build.mjs";

const { outputFiles } = await bundle({ entryPoints: ["scripts/samples.ts"], write: false, platform: "node" });
const { samples, assets, manifest } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const send = (type, body, status = 200) => res.writeHead(status, { "Content-Type": type, "Content-Security-Policy": csp }).end(body);
  const name = url.pathname.replace(/^\/assets\//, "");
  if (url.pathname.startsWith("/assets/") && assets[name]) return send(assets[name].type, assets[name].base64 ? Buffer.from(assets[name].body, "base64") : assets[name].body);
  const [, lang, page] = /^\/(zh|en)\/([\w-]+)$/.exec(url.pathname) ?? [];
  if (url.pathname === "/manifest.webmanifest") return send("application/manifest+json", JSON.stringify(manifest("zh")));
  if (page && samples(lang)[page]) return send("text/html; charset=utf-8", samples(lang)[page]());
  if (url.pathname !== "/") return send("application/json", "{}", 404);
  const names = Object.keys(samples("zh"));
  send("text/html; charset=utf-8", `<!doctype html><meta charset="utf-8"><title>Preview</title><ul>${names.map((n) => `<li>${n} <a href="/zh/${n}">zh</a> <a href="/en/${n}">en</a>`).join("")}</ul>`);
});
server.listen(Number(process.env.PORT ?? 8790), "127.0.0.1", () => console.log(`http://localhost:${server.address().port}/`));
