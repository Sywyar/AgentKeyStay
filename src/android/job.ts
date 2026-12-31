// GitHub signs a statement for every workflow run that says where it runs and on which commit.
// https://docs.github.com/actions/reference/security/oidc
import { decode, now, utf8 } from "../core/encoding.ts";
import { Refused, siteOrigin } from "../core/index.ts";
import type { Env } from "../core/types.ts";
import { unavailable } from "../git/github.ts";

export type Job = { repository: string; repositoryId: number; tag: string; commit: string; run: string };

const ISSUER = "https://token.actions.githubusercontent.com";
const invalid = () => new Refused(401, "invalid_job");

function part(text: string): Record<string, unknown> {
  const bytes = decode(text);
  if (!bytes) throw invalid();
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
    if (typeof value === "object" && value !== null) return value as Record<string, unknown>;
  } catch {
    // The same answer for everything that is not such a statement.
  }
  throw invalid();
}

async function publicKey(id: unknown): Promise<CryptoKey> {
  let keys: (JsonWebKey & { kid?: string })[];
  try {
    // Always this address, never one from the statement itself.
    const response = await fetch(ISSUER + "/.well-known/jwks", { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { Accept: "application/json", "User-Agent": "AgentKeyStay" } });
    ({ keys } = await response.json<{ keys: typeof keys }>());
    if (response.status !== 200 || !Array.isArray(keys)) throw unavailable();
  } catch {
    throw unavailable();
  }
  const key = keys.find((one) => one.kid === id);
  if (!key || key.kty !== "RSA" || !key.n || !key.e) throw invalid();
  return crypto.subtle.importKey("jwk", { kty: "RSA", n: key.n, e: key.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
}

const isId = (value: unknown): value is string => typeof value === "string" && /^[1-9]\d{0,15}$/.test(value);

/** Checks the statement and returns who asks. It has to be for this service, and from a run for a tag. */
export async function verifyJob(env: Env, token: string | null): Promise<Job> {
  const [header = "", body = "", signature = "", ...rest] = (token ?? "").split(".");
  if (!token || token.length > 16_384 || rest.length) throw invalid();
  const { alg, kid, crit } = part(header);
  const { iss, aud, exp, nbf, repository, repository_id: repositoryId, ref, sha, workflow_sha: workflowSha, job_workflow_sha: jobSha, runner_environment: runner, run_id: run } = part(body);
  if (alg !== "RS256" || typeof kid !== "string" || crit !== undefined || iss !== ISSUER || aud !== siteOrigin(env)) throw invalid();
  if (!isId(repositoryId) || !isId(run) || typeof repository !== "string" || typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha)) throw invalid();
  const bytes = decode(signature);
  if (!bytes || !(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", await publicKey(kid), bytes, utf8(`${header}.${body}`)))) throw invalid();
  const at = now();
  if (typeof exp !== "number" || exp <= at || typeof nbf !== "number" || nbf > at + 60) throw invalid();
  // The workflow file has to come from the tagged commit as well, also one that it calls, and GitHub's own machines have to run it.
  if (typeof ref !== "string" || !ref.startsWith("refs/tags/") || workflowSha !== sha || (jobSha !== undefined && jobSha !== sha) || runner !== "github-hosted") throw new Refused(403, "tag_run_only");
  return { repository, repositoryId: Number(repositoryId), tag: ref.slice(10), commit: sha, run };
}
