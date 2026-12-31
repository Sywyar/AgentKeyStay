// A small Worker around the API for tests. Bundled by site.ts, never deployed.
import { createApi } from "../../src/api/index.ts";
import { loadDashboard, loadPairing, loadRequest, loadSession, needsSetup } from "../../src/api/views.ts";
import { authenticateGrant, cleanup, recordSignature, Refused } from "../../src/core/index.ts";
import type { Env, Notice, Notifier, RequestKind, RequestType, Subject } from "../../src/core/types.ts";

const seen = { notices: [] as { notice: Notice; to: string[] }[], resolved: 0 };

const notifier: Notifier = {
  async send(notice, subscriptions) {
    seen.notices.push({ notice, to: subscriptions.map((s) => s.id) });
    if (subscriptions.some((s) => s.endpoint.includes("slow"))) await new Promise((done) => setTimeout(done, 1500));
    if (subscriptions.some((s) => s.endpoint.includes("throws"))) throw new Error("notifier failed");
    return subscriptions.map(({ id, endpoint }) => {
      const outcome = endpoint.includes("gone") ? "gone" : endpoint.includes("failed") ? "failed" : "sent";
      return { id, outcome, status: outcome === "sent" ? 201 : outcome === "gone" ? 410 : 500 };
    });
  },
};

const fake = (type: RequestType): RequestKind => ({
  type,
  async resolve(input): Promise<Subject[]> {
    seen.resolved++;
    const { permissions, tag } = input as Subject;
    return ((input.targets ?? [input]) as Subject[]).map(({ repository, branch }) => {
      if (repository === "lin/missing") throw new Refused(404, "repository_not_available");
      if (repository === "lin/broken") throw new Error("secret detail");
      return {
        repository, repositoryId: repository === "lin/other" ? 2 : 1, private: true, branch, defaultBranch: branch === "main",
        head: "a".repeat(40), permissions, ...(tag ? { tag } : {}),
      };
    });
  },
  action(subject) {
    if (type === "android.package") return "package";
    if (type !== "git.branch") return type === "git.tag" ? "tag" : "initial";
    if (subject.permissions.includes("workflow")) return "workflow";
    return subject.defaultBranch ? "default_branch" : "branch";
  },
});
const kinds = (["git.branch", "git.initial", "git.tag"] as const).map(fake);
// As if GitHub had confirmed the workflow run that asks.
const confirmed: RequestKind = { ...fake("android.package"), run: "7" };
const api = createApi({ kinds, changes: [], routes: [] }, { kinds: [confirmed], changes: [], routes: [] });

async function inspect(req: Request, env: Env, path: string): Promise<unknown> {
  const [, , what, id = ""] = path.split("/");
  if (what === "seen") return { ...seen, notices: seen.notices.splice(0) };
  if (what === "dashboard") return loadDashboard(env);
  if (what === "request") return loadRequest(env, id);
  if (what === "pairing") return loadPairing(env, id);
  if (what === "session") return loadSession(env, req);
  if (what === "needs-setup") return needsSetup(env);
  if (what === "cleanup") return (await cleanup(env), "done");
  if (what !== "sign") throw new Error("unknown test path");
  // Records the same state `id` times. Only the first may count.
  const grant = await authenticateGrant(env, req.headers.get("Authorization")?.slice(7) ?? null);
  const attempts = Array.from({ length: Number(id || 1) }, () => recordSignature(env, grant, "commit.signed", { commit: "b".repeat(40) }));
  return { grant: grant.value, recorded: await Promise.all(attempts) };
}

export default {
  async fetch(req, base, ctx) {
    const env: Env = { ...base, ...(JSON.parse(req.headers.get("x-test-env") ?? "{}") as Partial<Env>) };
    const path = new URL(req.url).pathname;
    if (!path.startsWith("/test/")) return (await api(req, env, ctx, notifier)) ?? new Response("page", { status: 404 });
    try {
      return Response.json({ value: await inspect(req, env, path) });
    } catch (error) {
      if (error instanceof Refused) return Response.json({ error: error.code }, { status: error.status });
      throw error;
    }
  },
} satisfies ExportedHandler<Env>;
