import { now } from "../core/encoding.ts";
import { Refused } from "../core/errors.ts";
import { siteOrigin } from "../core/passkeys.ts";
import type { NewSession } from "../core/sessions.ts";
import type { Env } from "../core/types.ts";

const MAX_BODY = 16 * 1024;

export const json = (body: object, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });

/** Reads a small JSON object. An empty body counts as {}. */
export async function readJson(req: Request, maxBody = MAX_BODY): Promise<Record<string, unknown>> {
  if (!/^application\/json\s*(;|$)/i.test(req.headers.get("Content-Type") ?? "")) throw new Refused(415, "json_required");
  let size = 0;
  let text = "";
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  try {
    for await (const chunk of req.body ?? []) {
      size += (chunk as Uint8Array).length;
      if (size > maxBody) throw new Refused(413, "too_large");
      text += decoder.decode(chunk as Uint8Array, { stream: true });
    }
    text += decoder.decode();
    const value: unknown = text ? JSON.parse(text) : {};
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof Refused) throw error;
  }
  throw new Refused(400, "invalid_json");
}

/** Reads a small form with files. The length has to be known first, because the form is held in memory. */
export async function readForm(req: Request, maxBody: number): Promise<FormData> {
  if (!/^multipart\/form-data\s*;/i.test(req.headers.get("Content-Type") ?? "")) throw new Refused(415, "form_required");
  const length = req.headers.get("Content-Length");
  if (!length) throw new Refused(411, "length_required");
  if (!(Number(length) <= maxBody)) throw new Refused(413, "too_large");
  return req.formData().catch(() => {
    throw new Refused(400, "invalid_form");
  });
}

/** The token of an Authorization header, null without one. */
export function bearer(req: Request): string | null {
  const header = req.headers.get("Authorization");
  return header === null ? null : (/^Bearer ([\w.-]+)$/i.exec(header)?.[1] ?? "");
}

const secure = (env: Env) => siteOrigin(env).startsWith("https:");
const cookieName = (env: Env) => (secure(env) ? "__Host-aks" : "aks");

export function sessionToken(env: Env, req: Request): string | null {
  const prefix = cookieName(env) + "=";
  const found = (req.headers.get("Cookie") ?? "").split(/;\s*/).find((part) => part.startsWith(prefix));
  return found?.slice(prefix.length) || null;
}

export function sessionCookie(env: Env, session: NewSession | null): Record<string, string> {
  const age = session ? session.expiresAt - now() : 0;
  const flags = `Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict` + (secure(env) ? "; Secure" : "");
  return { "Set-Cookie": `${cookieName(env)}=${session?.token ?? ""}; ${flags}` };
}
