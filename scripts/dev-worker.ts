// The real service for local work and tests. Only GitHub is invented, see fake-github.ts.
import { app } from "../src/app.ts";
import type { Env } from "../src/core/types.ts";

type DevEnv = Env & { SIGNING_JWK: string; ANDROID_JWK?: string };

const github = "https://github.com/settings/apps/new";

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    // In place of GitHub's own page: creates an invented app and sends the browser back.
    if (url.pathname === "/dev/app" && req.method === "POST") {
      const manifest = (await req.formData()).get("manifest") as string;
      const { code } = await (await fetch("https://api.github.com/dev/app", { method: "POST", body: manifest })).json<{ code: string }>();
      return new Response(null, { status: 303, headers: { Location: `/github/callback?code=${code}&state=${url.searchParams.get("state")}` } });
    }
    // Cloudflare binds the keys ready to use. Locally they have to be imported first.
    const SIGNING_KEY = await crypto.subtle.importKey("jwk", JSON.parse(env.SIGNING_JWK) as JsonWebKey, "Ed25519", false, ["sign"]);
    const ANDROID_SIGNING_KEY = env.ANDROID_JWK && await crypto.subtle.importKey("jwk", JSON.parse(env.ANDROID_JWK) as JsonWebKey, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" }, false, ["sign"]);
    const response = await app.fetch(req, { ...env, SIGNING_KEY, ...(ANDROID_SIGNING_KEY && { ANDROID_SIGNING_KEY }) }, ctx);
    if (url.pathname !== "/manage/github" || response.status !== 200) return response;
    const headers = new Headers(response.headers);
    headers.set("Content-Security-Policy", headers.get("Content-Security-Policy")!.replace("form-action https://github.com", "form-action 'self'"));
    return new Response((await response.text()).replace(github, "/dev/app"), { headers });
  },
  scheduled: app.scheduled,
} satisfies ExportedHandler<DevEnv>;
