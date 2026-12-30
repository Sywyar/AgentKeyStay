// Talks to the owner's service and puts its answers into words.
import { createHash, randomBytes } from "node:crypto";

/** Something the person or agent at the terminal can act on. */
export class Problem extends Error {}

export class ServiceError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(messages[code] ?? `The service refused this: ${code}.`);
    this.code = code;
  }
}

const messages: Record<string, string> = {
  commit_not_on_github: "This commit is not on a branch of the repository on GitHub. Push it first.",
  conflict: "Several commits were signed at the same moment. Run the command again.",
  github_not_connected: "The service is not connected to GitHub. Open its management page and connect it.",
  github_unavailable: "The service cannot reach GitHub right now. Try again in a moment.",
  grant_used: "This grant was for one first commit, which has already been signed.",
  identity_mismatch: "The author and committer must both be the owner of the key.",
  invalid_message: "The commit message is empty or contains control characters.",
  invalid_name: "This branch or tag name cannot be used.",
  not_configured: "The service is not fully set up. Run the setup command again.",
  refused_by_rule: "The owner's rules do not allow this for this repository.",
  repository_not_available: "The repository is not available. The owner has to give the GitHub App access to it.",
  repository_not_empty: "The repository on GitHub already has commits. Fetch them and build on them.",
  signing_off: "Signing is turned off in Cloudflare.",
  signing_paused: "The owner has paused signing. It can be resumed on the management page.",
  too_large: "The commit message is too long.",
  too_many_pending: "Too many requests are waiting for the owner. Try again later.",
  unknown_device: "This computer is not paired any more. Pair it again.",
  unknown_parent: "The parent commit is neither on GitHub nor signed by this service. Push the earlier commits first, or start from a commit that is on GitHub.",
  unsupported_commit: "Only plain commits with at most two parents can be signed.",
};

export function newToken() {
  const token = "aks_" + randomBytes(32).toString("base64url");
  return { token, tokenDigest: createHash("sha256").update(token).digest("base64url") };
}

/** The address of a service. Plain HTTP is only for a service on this computer. */
export function readOrigin(text: string): string {
  const url = URL.canParse(text) ? new URL(text) : null;
  if (!url || !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost")))
    throw new Problem(`Not the address of a service: ${text}`);
  return url.origin;
}

const TRIES = 3;

/** Every call gives the same answer when it is repeated, so a connection that hangs or breaks is tried again. */
export async function call(server: string, path: string, token: string | null, body?: object): Promise<any> {
  for (let left = TRIES - 1; ; left--)
    try {
      return await callOnce(server, path, token, body);
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      if (!left) throw new Problem(`No usable answer from ${server}. Check the network. Behind a proxy, set HTTPS_PROXY.`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
}

async function callOnce(server: string, path: string, token: string | null, body?: object): Promise<any> {
  const response = await fetch(server + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: { ...(token && { Authorization: "Bearer " + token }), ...(body && { "Content-Type": "application/json" }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  const answer: any = await response.json();
  if (!response.ok) throw new ServiceError(typeof answer?.error === "string" ? answer.error : "internal_error");
  return answer;
}

/** Asks every two seconds until the owner has decided. */
export async function decision(server: string, path: string, token: string): Promise<string> {
  for (;;) {
    const { status } = await call(server, path, token);
    if (status !== "pending") return status;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}
