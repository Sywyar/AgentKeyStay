import { equal, tokenDigest } from "../core/encoding.ts";
import { Refused } from "../core/errors.ts";
import { endGrant, revokeGrant, whyEnded } from "../core/grants.ts";
import { confirmIntent, createIntent } from "../core/intents.ts";
import { cancelInvite, createInvite, enterWithInvite, findInvite, finishAnswer, nameInvite, ownInvite, startAnswer } from "../core/invites.ts";
import { authenticateDevice, createPairing, rejectPairing, removeDevice } from "../core/pairings.ts";
import { finishRegistration, renamePasskey, siteOrigin, startSetup } from "../core/passkeys.ts";
import { read } from "../core/records.ts";
import { createRequest, rejectRequest } from "../core/requests.ts";
import { endSession } from "../core/sessions.ts";
import { setNotifyUnpaired, setPaused } from "../core/settings.ts";
import type { AccessRequest, Change, Env, Grant, Notifier, Pairing, RequestKind } from "../core/types.ts";
import { vapidPublicKey } from "../push/index.ts";
import { qrPath } from "../web/qr.ts";
import { bearer, json, readJson, sessionCookie } from "./http.ts";
import { countRequest, countVisitor } from "./limits.ts";
import { notify, reportInvalid, sendTest, subscribe, unsubscribe } from "./push.ts";
import { loadPairing, loadRequest, loadSession } from "./views.ts";

type Session = { id: string; expiresAt: number };
export type Call = {
  req: Request;
  env: Env;
  ctx: ExecutionContext;
  module: Module;
  notifier: Notifier;
  id: string;
  body: Record<string, unknown>;
  session: Session | null;
};

/**
 * client: tokens, never cookies. public: the browser without signing in. session: signed in.
 * Every browser POST must come from this site.
 */
export type Route = [
  method: "GET" | "POST",
  path: string,
  access: "client" | "public" | "session",
  run: (call: Call) => Promise<Response>,
  /** Bytes of JSON to accept. With 0 the route reads the body itself, if it needs one. */
  options?: { maxBody: number },
];

/** What a module adds. The core stores and confirms, and the module knows what it is about. */
export type Module = { kinds: RequestKind[]; changes: Change[]; routes: Route[] };

const done = async (work: Promise<unknown>) => {
  await work;
  return json({ ok: true });
};

const waiting = (env: Env, page: "r" | "p", { id, status, code, expiresAt }: AccessRequest | Pairing) =>
  json({ id, status, url: `${siteOrigin(env)}/${page}/${id}`, code, expiresAt }, 201);

/** A client may only follow what its own token asked for. */
async function requireOwn<T extends AccessRequest | Pairing>(req: Request, found: T | null): Promise<T> {
  const digest = await tokenDigest(bearer(req));
  if (!digest || !found || !equal(digest, found.tokenDigest)) throw new Refused(401, "invalid_token");
  return found;
}

/** Stores a request and tells the owner if it has to wait. */
export async function ask({ env, ctx, notifier }: Call, kinds: RequestKind[], input: Record<string, unknown>, deviceToken: string | null): Promise<Response> {
  const { request, repeated } = await createRequest(env, kinds, input, deviceToken);
  if (!repeated && request.status === "pending")
    notify(env, ctx, notifier, { kind: request.deviceId || request.run ? "request" : "unpaired", requestId: request.id, expiresAt: request.expiresAt });
  return waiting(env, "r", request);
}

const routes: Route[] = [
  ["POST", "/v1/requests", "client", async (call) => {
    const { req, env, module, body } = call;
    if (bearer(req) === null) {
      await countVisitor(env, req);
      await countRequest(env, body);
    }
    return ask(call, module.kinds, body, bearer(req));
  }],
  ["GET", "/v1/requests/:id", "client", async ({ req, env, id }) => {
    const { status, expiresAt } = await requireOwn(req, await loadRequest(env, id));
    const grant = status === "approved" ? (await read<Grant>(env, "grant", id))?.value : undefined;
    const live = grant && !(await whyEnded(env, grant));
    return json({ id, status, expiresAt, ...(live && { grant: { expiresAt: grant.expiresAt } }) });
  }],
  ["POST", "/v1/pairings", "client", async ({ req, env, body }) => {
    await countVisitor(env, req);
    return waiting(env, "p", await createPairing(env, body));
  }],
  ["GET", "/v1/pairings/:id", "client", async ({ req, env, id }) => {
    const { status, expiresAt } = await requireOwn(req, await loadPairing(env, id));
    return json({ id, status, expiresAt });
  }],
  // A computer can end its own access. Its grants end with it.
  ["POST", "/v1/unpair", "client", async ({ req, env }) => {
    await removeDevice(env, (await authenticateDevice(env, bearer(req) ?? "")).id);
    return json({ ended: true });
  }],
  ["POST", "/v1/grants/end", "client", async ({ req, env }) => {
    await endGrant(env, bearer(req));
    return json({ ended: true });
  }, { maxBody: 0 }],

  ["POST", "/api/intents", "public", async ({ env, module, body, session }) => json(await createIntent(env, body, session, module.changes)), { maxBody: 128 * 1024 }],
  ["POST", "/api/intents/:id/confirm", "public", async ({ env, ctx, module, notifier, id, body, session }) => {
    const { reply, session: started, alert } = await confirmIntent(env, id, body, session, module.changes);
    if (alert) notify(env, ctx, notifier, { kind: "alert", event: alert });
    return json({ ok: true, ...reply }, 200, started && sessionCookie(env, started));
  }],
  ["POST", "/api/setup/start", "public", async ({ env, body }) => json(await startSetup(env, body.code, body.name))],
  ["POST", "/api/passkeys", "public", async ({ env, ctx, notifier, body, session }) => {
    const { session: started } = await finishRegistration(env, body, session?.id ?? null);
    notify(env, ctx, notifier, { kind: "alert", event: "passkey.added" });
    return json({ ok: true }, 200, started && sessionCookie(env, started));
  }],
  ["POST", "/api/passkeys/rename", "session", ({ env, body }) => done(renamePasskey(env, body.id, body.name))],
  // Another device: the signed-in one shows a link, the new one answers and waits, and the first one confirms.
  ["POST", "/api/invites", "session", async ({ env, session }) => {
    const { id, link, expiresAt } = await createInvite(env, session!.id);
    return json({ id, link, expiresAt, qr: qrPath(link) }, 201);
  }],
  ["GET", "/api/invites/:id", "session", async ({ env, id, session }) => {
    const { status, code, passkey, device } = (await findInvite(env, id, session!.id)).value;
    return json({ status, code, name: passkey?.name, device });
  }],
  ["POST", "/api/invites/:id/name", "session", ({ env, id, body, session }) => done(nameInvite(env, id, session!.id, body.name))],
  ["POST", "/api/invites/:id/cancel", "session", ({ env, id, session }) => done(cancelInvite(env, id, session!.id))],
  ["POST", "/api/invites/start", "public", async ({ env, body }) => json(await startAnswer(env, body))],
  ["POST", "/api/invites/finish", "public", async ({ env, body }) => json(await finishAnswer(env, body))],
  // With a token of its own, so that asking every few seconds does not count as an attempt.
  ["GET", "/v1/invites/:id", "client", async ({ req, env, id }) => json({ status: (await ownInvite(env, id, bearer(req))).value.status })],
  ["POST", "/api/invites/:id/enter", "public", async ({ env, id, body }) => json({ ok: true }, 200, sessionCookie(env, await enterWithInvite(env, id, body.token)))],
  ["POST", "/api/requests/:id/reject", "public", ({ env, id }) => done(rejectRequest(env, id))],
  ["POST", "/api/pairings/:id/reject", "public", ({ env, id }) => done(rejectPairing(env, id))],

  ["POST", "/api/grants/:id/revoke", "session", ({ env, id }) => done(revokeGrant(env, id))],
  ["POST", "/api/devices/:id/remove", "session", ({ env, id }) => done(removeDevice(env, id))],
  ["POST", "/api/signing/pause", "session", ({ env }) => done(setPaused(env, true))],
  ["POST", "/api/session/end", "session", async ({ env, session }) => {
    await endSession(env, session!.id);
    return json({ ok: true }, 200, sessionCookie(env, null));
  }],
  ["GET", "/api/push/key", "session", async ({ env }) => {
    const key = await vapidPublicKey(env);
    if (!key) throw new Refused(404, "push_off");
    return json({ key });
  }],
  ["POST", "/api/push", "session", async ({ env, body }) => json({ ok: true, id: await subscribe(env, body) })],
  ["POST", "/api/push/unpaired", "session", ({ env, body }) => done(setNotifyUnpaired(env, body.on))],
  ["POST", "/api/push/:id/remove", "session", ({ env, id }) => done(unsubscribe(env, id))],
  ["POST", "/api/push/:id/test", "session", ({ env, notifier, id }) => done(sendTest(env, notifier, id))],
];

const compile = (all: Route[]) => all.map(([method, path, access, run, options]) => ({
  method, access, run, maxBody: options?.maxBody, pattern: new RegExp("^" + path.replace(":id", "([A-Za-z0-9_-]{22})") + "$"),
}));

type Api = (req: Request, env: Env, ctx: ExecutionContext, notifier: Notifier) => Promise<Response | null>;

/** Answers the client and browser endpoints. Null when the path is not one of them. */
export function createApi(...modules: Module[]): Api {
  const module: Module = {
    kinds: modules.flatMap(({ kinds }) => kinds),
    changes: modules.flatMap(({ changes }) => changes),
    routes: modules.flatMap(({ routes }) => routes),
  };
  const table = compile([...routes, ...module.routes]);
  return (req, env, ctx, notifier) => handle(table, { req, env, ctx, module, notifier });
}

async function handle(table: ReturnType<typeof compile>, call: Omit<Call, "id" | "body" | "session">): Promise<Response | null> {
  const { req, env, ctx, notifier } = call;
  const path = new URL(req.url).pathname;
  const matches = table.filter(({ pattern }) => pattern.test(path));
  if (!matches.length) return null;
  try {
    const route = matches.find(({ method }) => method === req.method);
    if (!route) return json({ error: "method_not_allowed" }, 405, { Allow: matches.map(({ method }) => method).join(", ") });
    const { method, access, run, pattern, maxBody } = route;
    const browser = access !== "client";
    if (browser && method === "POST" && req.headers.get("Origin") !== siteOrigin(env)) throw new Refused(403, "wrong_origin");
    const session = browser ? await loadSession(env, req) : null;
    if (access === "session" && !session) throw new Refused(401, "no_session");
    if (access === "public" && !session) await countVisitor(env, req);
    const body = method === "POST" && maxBody !== 0 ? await readJson(req, maxBody) : {};
    return await run({ ...call, id: pattern.exec(path)![1] ?? "", body, session });
  } catch (error) {
    if (error instanceof Refused) return json({ error: error.code, about: error.about }, error.status);
    // The error itself could contain request data, so only its type is logged.
    console.error("request failed:", error instanceof Error ? error.name : "unknown");
    return json({ error: "internal_error" }, 500);
  } finally {
    reportInvalid(env, ctx, notifier);
  }
}
