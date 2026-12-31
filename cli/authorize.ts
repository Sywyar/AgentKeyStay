// Access to the owner's Cloudflare account. The owner approves it in the browser, it is only kept in memory, and it is
// given back at the end. Cloudflare sends the browser back to this computer, so nobody else takes part.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Problem } from "./service.ts";
import type { Terminal } from "./terminal.ts";
import { text } from "./text.ts";

/** Names this program to Cloudflare. It is not a secret: a new code for each run proves who asked (PKCE). */
const CLIENT = "a11b9ec028214fd9ffabde512e6af023";
const SERVER = "https://dash.cloudflare.com/oauth2/";
/** Workers, the database, a list of accounts and domains, and the connection to a domain of one's own. */
const SCOPES = ["workers-scripts.admin", "d1.write", "account-settings.read", "zone.read", "workers-routes.write"];

export type Access = { token: string; /** False when Cloudflare did not confirm it. The access then ends by itself after an hour. */ end(): Promise<boolean> };
type Answer = { code: string } | { error: string };

const unguessable = () => randomBytes(32).toString("base64url");

async function send(path: string, body: Record<string, string>): Promise<{ ok: boolean; answer: Record<string, unknown> }> {
  const response = await fetch(SERVER + path, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT, ...body }).toString(),
  });
  return { ok: response.ok, answer: (await response.json().catch(() => ({}))) as Record<string, unknown> };
}

/** What Cloudflare has added to the address. Null when this is not the answer to our question. */
function read(address: string, state: string): Answer | null {
  if (!URL.canParse(address)) return null;
  const { searchParams: values } = new URL(address);
  if (values.get("state") !== state) return null;
  const code = values.get("code");
  return code ? { code } : { error: values.get("error") ?? "" };
}

/** A browser closes only a tab that has not shown another page before. In any other one, no countdown appears. */
const CLOSE = `if (history.length === 1) {
  const line = document.querySelector("p"), end = Date.now() + 5000;
  const tick = () => {
    const left = Math.ceil((end - Date.now()) / 1000);
    line.textContent = left > 0 ? line.dataset.template.replace("{n}", left) : "";
    if (left > 0) setTimeout(tick, 200);
    else window.close();
  };
  tick();
}`;

const page = (title: string) => `<!doctype html>
<html lang="${text.lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>AgentKeyStay</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; min-height: 100vh; display: grid; place-content: center; justify-items: center; gap: 24px; font: 600 22px/1.5 system-ui, sans-serif; background: light-dark(#fff, #131210); color: light-dark(#1b1a17, #f2f0eb); text-align: center; }
svg { width: 72px; }
p { margin: 0; font-size: 17px; font-weight: 400; }
p:empty { display: none; }
</style>
<svg viewBox="0 0 64 64" aria-hidden="true"><path fill="#e3a92a" d="M21 5h22l13 13v35a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6V18z"/><path fill="#1b1a17" d="M32 19a9 9 0 0 0-4.6 16.7L25 48h14l-2.4-12.3A9 9 0 0 0 32 19z"/></svg>
<main>${title}</main><p data-template="${text.cloudflare.closing}"></p><script>${CLOSE}</script></html>`;

/** Waits on this computer for the browser to come back. Other programs and pages do not know the state. */
async function listen(state: string): Promise<{ server: Server; address: string; answer: Promise<Answer> }> {
  let found: (answer: Answer) => void;
  const answer = new Promise<Answer>((resolve) => (found = resolve));
  const server = createServer(({ url = "/" }, response) => {
    const got = url.startsWith("/callback?") ? read("http://127.0.0.1" + url, state) : null;
    response.writeHead(got ? 200 : 404, {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", Connection: "close",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${createHash("sha256").update(CLOSE).digest("base64")}'; frame-ancestors 'none'`,
    });
    // Only then the program goes on, because at its end it closes every connection.
    response.end(got ? page("code" in got ? text.cloudflare.approvedPage : text.cloudflare.deniedPage) : "", () => got && found(got));
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return { server, address: `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`, answer };
}

export async function authorize(terminal: Terminal): Promise<Access> {
  const t = text.cloudflare;
  const [state, verifier] = [unguessable(), unguessable()];
  const { server, address, answer } = await listen(state);
  try {
    const question = SERVER + "auth?" + new URLSearchParams({
      response_type: "code", client_id: CLIENT, redirect_uri: address, scope: SCOPES.join(" "), state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
    }).toString().replaceAll("+", "%20");
    terminal.say(t.how(question));
    terminal.browse(question);
    let got: Answer | null = null;
    while (!got) {
      // The browser may run on another computer, where the last page cannot open. Its address has all that is needed.
      const first = await terminal.askUnless(t.waiting, answer);
      got = typeof first === "string" ? read(first, state) : first;
      if (!got) terminal.say("  " + t.wrongAddress);
    }
    if ("error" in got) throw new Problem(got.error === "access_denied" ? t.denied : t.failed);

    const { ok, answer: access } = await send("token", { grant_type: "authorization_code", code: got.code, redirect_uri: address, code_verifier: verifier })
      .catch(() => { throw new Problem(t.noAnswer); });
    const { access_token: token, scope } = access;
    if (!ok || typeof token !== "string") throw new Problem(t.failed);
    const end = async () => {
      for (let tries = 2; tries; tries--) if (await send("revoke", { token }).then((done) => done.ok, () => false)) return true;
      return false;
    };
    if (typeof scope === "string" && !SCOPES.every((one) => scope.split(" ").includes(one))) {
      await end();
      throw new Problem(t.incomplete);
    }
    return { token, end };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
