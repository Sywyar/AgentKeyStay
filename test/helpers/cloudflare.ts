// A stand-in for the parts of Cloudflare that the setup and upgrade commands use. It runs what was uploaded.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

type Binding = { type: string; name: string; text?: string; id?: string; key_base64?: string; format?: string; algorithm?: object; usages?: string[] };
type Failure = { status: number; code: number; message: string };
export const TOKEN = "cfoat_" + "t".repeat(40);
const online = globalThis.fetch; // Tests replace the global one.

// Cloudflare hands the keys over ready to use. Miniflare cannot, so this small module imports them the same way.
const wrapper = `import app from "./worker.js";
export default { async fetch(req, env, ctx) {
  const keys = await Promise.all(JSON.parse(env.KEY_BINDINGS).map(async ({ name, format, key_base64, algorithm, usages }) =>
    [name, await crypto.subtle.importKey(format, Uint8Array.from(atob(key_base64), (c) => c.charCodeAt(0)), algorithm, false, usages)]));
  return app.fetch(req, { ...env, ...Object.fromEntries(keys) }, ctx);
} };`;

export async function fakeCloudflare() {
  const base = { compatibilityDate: "2026-12-08", modules: true as const, d1Databases: ["DB"], cf: false as const };
  const mf = new Miniflare(convertV4MiniflareOptions({ ...base, script: "export default { fetch: () => new Response(null, { status: 404 }) }" }));
  const state = {
    accounts: [{ id: "acc1", name: "Lin's Account" }],
    zones: [{ id: "zone1", name: "example.com" }],
    subdomain: "lin" as string | null,
    databases: [] as { uuid: string; name: string }[],
    bindings: null as Binding[] | null,
    otherWorker: null as Binding[] | null,
    domains: [] as { hostname: string; service: string }[],
    reachable: { free: false, domain: null as string | null },
    schedules: [] as object[],
    /** What the owner does in the browser, and what Cloudflare then gives. */
    owner: "approves" as "approves" | "denies" | "leaves out a permission",
    /** True from the approval until the access is given back. */
    access: false,
    /** What the browser was asked to open. */
    asked: null as URLSearchParams | null,
    uploads: 0,
    calls: [] as string[],
    /** Answers a call in place of the API: with a failure, or "lost" for a connection that breaks. */
    before: null as ((call: string) => Failure | "lost" | null) | null,
  };
  // Every restart of the service needs a new handle, the data stays.
  const database = () => mf.getD1Database("DB");

  async function start(script: string): Promise<void> {
    const values = state.bindings!.filter((one) => one.text !== undefined).map((one) => [one.name, one.text!]);
    await mf.setOptions(convertV4MiniflareOptions({
      ...base,
      modules: [{ type: "ESModule", path: "main.js", contents: wrapper }, { type: "ESModule", path: "worker.js", contents: script }],
      bindings: { ...Object.fromEntries(values), KEY_BINDINGS: JSON.stringify(state.bindings!.filter((one) => one.type === "secret_key")) },
    }));
  }

  let script = "";
  async function api(request: Request): Promise<unknown> {
    const url = new URL(request.url);
    const path = url.pathname.replace("/client/v4", "");
    const call = `${request.method} ${path}`;
    state.calls.push(call);
    const early = state.before?.(call);
    if (early) throw early;
    if (request.headers.get("Authorization") !== "Bearer " + TOKEN || !state.access) throw { status: 403, code: 9109, message: "Invalid access token" };
    const body = request.headers.get("Content-Type")?.startsWith("application/json") ? ((await request.json()) as any) : null;
    const [, worker, part] = /^\/accounts\/acc1\/workers\/scripts\/([\w-]+)(\/\w+)?$/.exec(path) ?? [];
    if (worker) {
      if (part === "/settings") {
        const bindings = worker === "taken" ? [{ type: "plain_text", name: "OTHER", text: "x" }] : state.bindings;
        if (!bindings) throw { status: 404, code: 10007, message: "This Worker does not exist on your account." };
        return { bindings: bindings.map(({ type, name, text, id }) => ({ type, name, ...(type === "plain_text" && { text }), ...(id && { id, database_id: id }) })) };
      }
      if (part === "/subdomain") return (state.reachable.free = body.enabled), assert.equal(body.previews_enabled, false), body;
      if (part === "/schedules") return (state.schedules = body);
      if (part === "/secrets") {
        const found = state.bindings!.find((one) => one.name === body.name);
        assert.equal(found?.type, body.type);
        found!.text = body.text;
        await start(script);
        return { name: body.name, type: body.type };
      }
      const form = await request.formData();
      const text = async (name: string) => (form.get(name) as unknown as Blob).text();
      const metadata = JSON.parse(await text("metadata"));
      assert.equal(metadata.main_module, "worker.js");
      assert.equal(metadata.compatibility_date, base.compatibilityDate);
      const strict = url.searchParams.get("bindings_inherit") === "strict";
      state.bindings = (metadata.bindings as (Binding & { version_id?: string })[]).flatMap((one) => {
        if (one.type !== "inherit") return [one];
        assert.equal(one.version_id, "latest");
        const kept = state.bindings?.find(({ name }) => name === one.name);
        if (!kept && strict) throw { status: 400, code: 10057, message: `The binding ${one.name} cannot be inherited.` };
        return kept ? [kept] : [];
      });
      state.uploads++;
      script = await text("worker.js");
      await start(script);
      return { id: worker };
    }
    if (call === "GET /accounts") return state.accounts;
    if (call === "GET /zones") return url.searchParams.get("account.id") === "acc1" ? state.zones : [];
    if (path === "/accounts/acc1/workers/subdomain") {
      if (body && body.subdomain === "used") throw { status: 409, code: 10036, message: "This name is not available." };
      if (body) state.subdomain = body.subdomain;
      if (!state.subdomain) throw { status: 404, code: 10007, message: "You do not have a workers.dev subdomain." };
      return { subdomain: state.subdomain };
    }
    if (path === "/accounts/acc1/workers/domains") {
      if (!body) return state.domains.filter((one) => one.hostname === url.searchParams.get("hostname"));
      state.reachable.domain = body.hostname;
      return state.domains.push(body), body;
    }
    if (call === "GET /accounts/acc1/d1/database") return state.databases.filter((one) => one.name.includes(url.searchParams.get("name")!));
    if (call === "POST /accounts/acc1/d1/database") {
      const made = { uuid: "db" + (state.databases.length + 1), name: body.name };
      return state.databases.push(made), made;
    }
    if (/^\/accounts\/acc1\/d1\/database\/db\d\/query$/.test(path)) {
      const statements = (body.sql as string).replace(/^\s*--.*$/gm, "").split(";").filter((one) => one.trim());
      const db = await database();
      return db.batch(statements.map((one) => db.prepare(one)));
    }
    throw { status: 404, code: 7003, message: "No route for " + call };
  }

  /** In place of the browser: the owner answers, and Cloudflare names the address that opens next. */
  function visit(address: string): string {
    const { origin, pathname, searchParams } = new URL(address);
    assert.equal(origin + pathname, "https://dash.cloudflare.com/oauth2/auth");
    state.asked = searchParams;
    const next = new URL(searchParams.get("redirect_uri")!);
    if (state.owner === "denies") next.searchParams.set("error", "access_denied");
    else next.searchParams.set("code", "code1");
    next.searchParams.set("state", searchParams.get("state")!);
    return next.href;
  }

  async function oauth(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    state.calls.push(`${request.method} ${pathname}`);
    const early = state.before?.(`${request.method} ${pathname}`);
    if (early === "lost") throw new TypeError("fetch failed");
    const form = new URLSearchParams(await request.text());
    if (form.get("client_id") !== state.asked?.get("client_id")) return Response.json({ error: "invalid_client" }, { status: 401 });
    if (pathname === "/oauth2/revoke") {
      if (form.get("token") === TOKEN) state.access = false;
      return new Response(null, { status: 200 });
    }
    const proof = createHash("sha256").update(form.get("code_verifier")!).digest("base64url");
    const right = form.get("grant_type") === "authorization_code" && form.get("code") === "code1" && proof === state.asked.get("code_challenge") && form.get("redirect_uri") === state.asked.get("redirect_uri");
    if (!right || early) return Response.json({ error: "invalid_grant" }, { status: 400 });
    state.access = true;
    const scopes = state.asked.get("scope")!.split(" ");
    return Response.json({ access_token: TOKEN, token_type: "bearer", expires_in: 3599, scope: scopes.slice(state.owner === "approves" ? 0 : 1).join(" ") });
  }

  /** In place of the global fetch. */
  async function handle(input: unknown, init?: RequestInit): Promise<Response> {
    const request = new Request(input as string, { ...init, signal: null });
    const { hostname } = new URL(request.url);
    if (hostname === "127.0.0.1") return online(request);
    if (hostname === "dash.cloudflare.com") return oauth(request);
    if (hostname === "api.cloudflare.com")
      return api(request).then((result) => Response.json({ success: true, errors: [], result }), (error) => {
        if (error === "lost") throw new TypeError("fetch failed");
        if (!error.code) throw error;
        return Response.json({ success: false, errors: [{ code: error.code, message: error.message }], result: null }, { status: error.status });
      });
    const known = hostname === state.reachable.domain || (state.reachable.free && hostname.endsWith(`.${state.subdomain}.workers.dev`));
    if (!known) throw new TypeError("fetch failed");
    const response = await mf.dispatchFetch(request.url, { method: request.method, headers: Object.fromEntries(request.headers), body: request.method === "GET" ? undefined : await request.text(), redirect: "manual" });
    return new Response(await response.text(), { status: response.status, headers: [...response.headers] as [string, string][] });
  }
  return { state, database, handle, visit, stop: () => mf.dispose() };
}
