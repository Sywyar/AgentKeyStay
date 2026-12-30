// Requests to the Cloudflare API with a token that is only kept in memory.
import { Problem } from "./service.ts";

const permissions = [
  { key: "workers_scripts", type: "edit" },
  { key: "d1", type: "edit" },
  { key: "account_settings", type: "read" },
  { key: "zone", type: "read" },
];
export const TOKENS_PAGE = "https://dash.cloudflare.com/profile/api-tokens";
/** Opens Cloudflare's form for a new token with these permissions filled in. */
export const NEW_TOKEN_PAGE = `${TOKENS_PAGE}?${new URLSearchParams({ permissionGroupKeys: JSON.stringify(permissions), accountId: "*", zoneId: "all", name: "AgentKeyStay setup" })}`.replaceAll("+", "%20");

export class CloudflareError extends Problem {
  readonly status: number;
  constructor(status: number, errors: { code?: number; message?: string }[]) {
    const [first] = errors;
    super(status === 401 || status === 403 || first?.code === 6003 // The last one means that it has the wrong form.
      ? "Cloudflare refused the token. Create it with the link above, and do not remove any of the permissions."
      : `Cloudflare: ${first?.message ?? "unknown error"} (${first?.code ?? status})`);
    this.status = status;
  }
}

export type Cloudflare = <T>(method: "GET" | "POST" | "PUT", path: string, body?: object) => Promise<T>;

export const cloudflare = (token: string): Cloudflare => async (method, path, body) => {
  const form = body instanceof FormData;
  // A POST may have worked although its answer got lost, so only the others are repeated.
  for (let left = method === "POST" ? 0 : 2; ; left--) {
    let status = 0;
    let answer: { success?: boolean; result?: unknown; errors?: { code?: number; message?: string }[] } = {};
    try {
      const response = await fetch("https://api.cloudflare.com/client/v4" + path, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(form ? 60_000 : 20_000),
        headers: { Authorization: "Bearer " + token, ...(body && !form && { "Content-Type": "application/json" }) },
        ...(body && { body: form ? body : JSON.stringify(body) }),
      });
      status = response.status;
      answer = (await response.json()) as typeof answer;
    } catch {
      // No answer, or none from the API.
    }
    if (answer.success) return answer.result as never;
    const temporary = !answer.errors || status === 429 || status >= 500;
    if (!temporary) throw new CloudflareError(status, answer.errors!);
    if (!left) throw new Problem("No usable answer from Cloudflare. Run the same command again in a moment. It continues where it stopped.");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
};
