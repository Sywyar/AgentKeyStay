// Requests to the Cloudflare API with the access that the owner has approved.
import { Problem } from "./service.ts";
import { text } from "./text.ts";

export class CloudflareError extends Problem {
  readonly status: number;
  constructor(status: number, errors: { code?: number; message?: string }[]) {
    const [first] = errors;
    super(status === 401 || status === 403
      ? text.cloudflare.refused
      : `Cloudflare: ${first?.message ?? text.cloudflare.unknown} (${first?.code ?? status})`);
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
    if (!left) throw new Problem(text.cloudflare.noAnswer);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
};
