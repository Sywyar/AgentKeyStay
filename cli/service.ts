// Talks to the owner's service and puts its answers into words.
import { createHash, randomBytes } from "node:crypto";
import { text } from "./text.ts";

/** Something the person or agent at the terminal can act on. */
export class Problem extends Error {}

export class ServiceError extends Error {
  readonly code: string;
  constructor(code: string, about?: string) {
    super((about ? about + ": " : "") + (text.service.errors[code] ?? text.service.refused(code)));
    this.code = code;
  }
}

export function newToken() {
  const token = "aks_" + randomBytes(32).toString("base64url");
  return { token, tokenDigest: createHash("sha256").update(token).digest("base64url") };
}

/** The address of a service. Plain HTTP is only for a service on this computer. */
export function readOrigin(address: string): string {
  const url = URL.canParse(address) ? new URL(address) : null;
  if (!url || !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost")))
    throw new Problem(text.service.badAddress(address));
  return url.origin;
}

/**
 * The page where the owner decides. A false service could send the request on to the real one, for itself, and return
 * the real link and code. So the link has to belong to the service that was asked.
 */
export function pageFor(server: string, page: "r" | "p", { id, url }: { id?: unknown; url?: unknown }): string {
  const own = `${server}/${page}/${id}`;
  if (typeof id !== "string" || !/^[\w-]{22}$/.test(id) || typeof url !== "string" || !URL.canParse(url)) throw new Problem(text.service.noAnswer(server));
  if (url !== own) throw new Problem(text.service.otherAddress(server, new URL(url).origin));
  return own;
}

const TRIES = 3;

/** Every call gives the same answer when it is repeated, so a connection that hangs or breaks is tried again. */
export async function call(server: string, path: string, token: string | null, body?: object): Promise<any> {
  for (let left = TRIES - 1; ; left--)
    try {
      return await callOnce(server, path, token, body);
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      if (!left) throw new Problem(text.service.noAnswer(server));
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
}

async function callOnce(server: string, path: string, token: string | null, body?: object): Promise<any> {
  const form = body instanceof FormData;
  const response = await fetch(server + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: { ...(token && { Authorization: "Bearer " + token }), ...(body && !form && { "Content-Type": "application/json" }) },
    ...(body && { body: form ? body : JSON.stringify(body) }),
  });
  // Control characters could change what the terminal shows.
  const answer: any = JSON.parse(await response.text(), (_, value) => (typeof value === "string" ? value.replace(/[^\P{Cc}\n\t]/gu, "") : value));
  if (!response.ok) throw new ServiceError(typeof answer?.error === "string" ? answer.error : "internal_error", typeof answer?.about === "string" ? answer.about : undefined);
  return answer;
}

/** Asks every two seconds until the owner has decided. A network that is gone for a minute does not end the wait. */
export async function decision(server: string, path: string, token: string): Promise<string> {
  for (let lost = 0; ; )
    try {
      const { status } = await call(server, path, token);
      if (status !== "pending") return status;
      lost = 0;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    } catch (error) {
      if (error instanceof ServiceError || ++lost > 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
}
