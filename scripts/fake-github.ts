// A stand-in for GitHub's API with invented repositories, for local work and tests. It is strict where GitHub is:
// it checks the app's signature, what each token may do, and the history of a repository.
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { execFileSync } from "node:child_process";

type Commit = { parents: string[]; title: string };
type Repository = {
  id: number;
  name: string;
  private: boolean;
  archived: boolean;
  /** Whether the owner chose it for the app. */
  connected: boolean;
  defaultBranch: string;
  branches: Map<string, string>;
  tags: Map<string, string>;
  /** Includes commits that only exist in a fork. */
  commits: Map<string, Commit>;
};
type App = { id: number; client_id: string; slug: string; permissions: Record<string, string>; publicKey: KeyObject; pem: string };
type Token = { permissions: Record<string, string>; repositories: number[] | null };

const sha = (text: string) => createHash("sha1").update(text).digest("hex");
const answer = (status: number, body?: unknown) =>
  body === undefined ? new Response(null, { status }) : Response.json(body, { status, headers: { "x-ratelimit-remaining": "4999" } });

export function fakeGitHub() {
  const owner = { id: 4242, login: "lin" };
  const repositories: Repository[] = [];
  const codes = new Map<string, App>();
  const tokens = new Map<string, Token>();
  const tagObjects = new Map<string, { tag: string; object: string; message: string; tagger: object; content: string }>();
  const actions = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const signingKeys: string[] = [];
  const loginKeys: string[] = [];
  const calls: string[] = [];
  /** What the service sent to prove that it is the app. */
  const proofs: string[] = [];
  const state = {
    app: null as App | null,
    installation: { all: false, suspended: false, permissions: null as Record<string, string> | null, installed: true },
    /** Runs before each answer. A test can change something at a certain moment, or return an answer of its own. */
    before: null as ((call: string) => unknown) | null,
  };

  function addRepository(name: string, options: Partial<Repository> = {}): Repository {
    const repository: Repository = {
      id: 1000 + repositories.length, name: `${owner.login}/${name}`, private: true, archived: false, connected: true, defaultBranch: "main",
      branches: new Map(), tags: new Map(), commits: new Map(), ...options,
    };
    repositories.push(repository);
    return repository;
  }

  function addCommit(repository: Repository, title: string, parents: string[] = [], branch?: string): string {
    const id = sha(repository.name + title + parents.join());
    repository.commits.set(id, { parents, title });
    if (branch) repository.branches.set(branch, id);
    return id;
  }

  /** Takes over a branch of a real local repository, as a push would. */
  function receive(repository: Repository, folder: string, branch: string): void {
    const lines = execFileSync("git", ["-C", folder, "log", "--format=%H%x00%P%x00%s", branch], { encoding: "utf8" }).trim().split("\n");
    for (const line of lines) {
      const [id, parents, title] = line.split("\0");
      repository.commits.set(id!, { parents: parents ? parents.split(" ") : [], title: title! });
    }
    repository.branches.set(branch, lines[0]!.split("\0")[0]!);
  }

  const reaches = (repository: Repository, from: string, to: string) => {
    const seen = new Set<string>();
    const open = [from];
    for (let id = open.pop(); id; id = open.pop()) {
      if (id === to) return true;
      if (!seen.has(id)) open.push(...(repository.commits.get(id)?.parents ?? []));
      seen.add(id);
    }
    return false;
  };

  /** What GitHub does with the form on the connection page. Returns the one-time code. */
  function createApp(manifest: string): string {
    const { default_permissions: permissions, public: open } = JSON.parse(manifest) as { default_permissions: Record<string, string>; public: boolean };
    if (open) throw new Error("The app must be private");
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const id = 9000 + codes.size;
    const code = randomBytes(20).toString("hex");
    codes.set(code, {
      id, client_id: "Iv23li" + id, slug: "agentkeystay-" + id, permissions: { ...permissions, metadata: "read" }, publicKey,
      pem: privateKey.export({ type: "pkcs1", format: "pem" }) as string,
    });
    return code;
  }

  function speaksForApp(token: string): boolean {
    proofs.push(token);
    const [header, body, signature] = token.split(".");
    if (!state.app || !signature) return false;
    const { iss, iat, exp } = JSON.parse(Buffer.from(body!, "base64url").toString());
    const at = Date.now() / 1000;
    return iss === state.app.client_id && iat <= at && exp > at && exp - iat <= 600 &&
      verify("sha256", Buffer.from(`${header}.${body}`), createPublicKey(state.app.publicKey.export({ type: "spki", format: "pem" })), Buffer.from(signature, "base64url"));
  }

  const installation = () => ({
    id: 77, app_id: state.app!.id, account: owner, repository_selection: state.installation.all ? "all" : "selected", permissions: state.installation.permissions ?? state.app!.permissions,
    suspended_at: state.installation.suspended ? "2026-01-01T00:00:00Z" : null,
  });
  const describe = (one: Repository) => ({ id: one.id, name: one.name.split("/")[1], full_name: one.name, owner, private: one.private, archived: one.archived, disabled: false });

  function graphql(repository: Repository, { query, variables }: { query: string; variables: Record<string, string | null> }) {
    const target = (id: string | undefined) => (id ? { target: { oid: id, messageHeadline: repository.commits.get(id)!.title } } : null);
    const main = repository.branches.has(repository.defaultBranch) ? { name: repository.defaultBranch } : null;
    if (query.startsWith("query Facts(")) {
      const commit = repository.commits.get(variables.commit!);
      return {
        isPrivate: repository.private, isEmpty: repository.branches.size === 0, defaultBranchRef: main,
        branch: target(repository.branches.get(variables.branch!.replace("refs/heads/", ""))),
        tag: repository.tags.has(variables.tag!.replace("refs/tags/", "")) ? { name: variables.tag } : null,
        commit: commit ? { oid: variables.commit, messageHeadline: commit.title } : null,
      };
    }
    if (!query.startsWith("query Contains(")) throw new Error("Unknown query");
    const commit = variables.commit!;
    if (!repository.commits.has(commit)) return null;
    const compare = (head: string) => ({ status: head === commit ? "IDENTICAL" : reaches(repository, head, commit) ? "BEHIND" : reaches(repository, commit, head) ? "AHEAD" : "DIVERGED" });
    const all = [...repository.branches].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, head]) => ({ name, compare: compare(head) }));
    const start = Number(variables.after ?? 0);
    return {
      defaultBranchRef: main && { ...main, compare: compare(repository.branches.get(main.name)!) },
      refs: { pageInfo: { hasNextPage: all.length > start + 50, endCursor: String(start + 50) }, nodes: all.slice(start, start + 50) },
    };
  }

  /** What a workflow run gets from GitHub to show who it is. */
  function statement(repository: Repository, tag: string, over: Record<string, unknown> = {}, key = actions.privateKey, alg = "RS256"): string {
    const at = Math.floor(Date.now() / 1000);
    const ref = "refs/tags/" + tag;
    const commit = tagObjects.get(repository.tags.get(tag) ?? "")?.object ?? "0".repeat(40);
    const claims = {
      iss: "https://token.actions.githubusercontent.com", iat: at, nbf: at - 5, exp: at + 300, sub: `repo:${repository.name}:ref:${ref}`, repository: repository.name, repository_id: String(repository.id),
      repository_owner_id: String(owner.id), ref, ref_type: "tag", sha: commit, workflow_sha: commit, runner_environment: "github-hosted", run_id: "18273645501", event_name: "push", ...over,
    };
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const text = `${part({ alg, typ: "JWT", kid: "actions-1" })}.${part(claims)}`;
    return `${text}.${sign("sha256", Buffer.from(text), key).toString("base64url")}`;
  }

  async function handle(request: { method: string; url: string; headers: { get(name: string): string | null }; text(): Promise<string> }): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const call = `${request.method} ${path}`;
    calls.push(call);
    const own = await state.before?.(call);
    if (own instanceof Response) return own;
    if (url.hostname === "token.actions.githubusercontent.com")
      return path === "/.well-known/jwks" ? answer(200, { keys: [{ kid: "other", kty: "RSA" }, { ...actions.publicKey.export({ format: "jwk" }), kid: "actions-1", alg: "RS256", use: "sig" }, { ...actions.publicKey.export({ format: "jwk" }), n: "AQAB", kid: "older" }] }) : answer(404);
    const text = await request.text();
    const body = text ? JSON.parse(text) : {};
    if (call === "POST /dev/app") return answer(200, { code: createApp(text) });

    const [, code] = /^POST \/app-manifests\/(\w+)\/conversions$/.exec(call) ?? [];
    if (code) {
      const app = codes.get(code);
      if (!app) return answer(404, { message: "Not Found" });
      codes.delete(code);
      state.app = app;
      const { id, client_id, slug, permissions, pem } = app;
      return answer(201, { id, client_id, slug, permissions, pem, owner, client_secret: "not used", webhook_secret: "not used" });
    }

    const credential = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
    if (credential.startsWith("ey")) {
      if (!speaksForApp(credential)) return answer(401, { message: "Bad credentials" });
      if (call === "GET /app/installations") return answer(200, state.installation.installed ? [installation()] : []);
      const [, wanted] = /^GET \/repos\/([^/]+\/[^/]+)\/installation$/.exec(call) ?? [];
      if (wanted) {
        const found = repositories.find((one) => one.name.toLowerCase() === wanted.toLowerCase() && one.connected);
        return found && state.installation.installed ? answer(200, installation()) : answer(404, { message: "Not Found" });
      }
      if (call !== "POST /app/installations/77/access_tokens") return answer(404, { message: "Not Found" });
      const given = installation().permissions;
      const permissions = body.permissions as Record<string, string>;
      const enough = Object.entries(permissions).every(([name, level]) => given[name] === level || (given[name] === "write" && level === "read"));
      const chosen = (body.repositories as string[] | undefined)?.map((name) => repositories.find((one) => one.connected && one.name.toLowerCase() === `${owner.login}/${name}`.toLowerCase()));
      if (!enough || chosen?.includes(undefined) || state.installation.suspended) return answer(422, { message: "Unprocessable" });
      const token = "ghs_" + randomBytes(18).toString("hex");
      tokens.set(token, { permissions, repositories: chosen ? chosen.map((one) => one!.id) : null });
      return answer(201, {
        token, expires_at: new Date(Date.now() + 3600_000).toISOString().replace(/\.\d+Z/, "Z"),
        permissions: { ...permissions, metadata: "read" }, ...(chosen && { repositories: chosen.map((one) => describe(one!)) }),
      });
    }

    const token = tokens.get(credential);
    if (!token) return answer(401, { message: "Bad credentials" });
    if (call === "DELETE /installation/token") return tokens.delete(credential), answer(204);
    if (call === "GET /installation/repositories") {
      const connected = repositories.filter((one) => one.connected);
      const [size, page] = [Number(url.searchParams.get("per_page") ?? 30), Number(url.searchParams.get("page") ?? 1)];
      return answer(200, { total_count: connected.length, repositories: connected.slice((page - 1) * size, page * size).map(describe) });
    }
    if (call === `GET /users/${owner.login}/ssh_signing_keys`) return answer(200, signingKeys.map((key, id) => ({ id, key })));
    if (call === `GET /users/${owner.login}/keys`) return answer(200, loginKeys.map((key, id) => ({ id, key })));

    const reachable = (name: string) => repositories.find((one) => one.name === name && one.connected && token.repositories?.includes(one.id));
    if (call === "POST /graphql") {
      const repository = reachable(`${body.variables.owner}/${body.variables.name}`);
      const data = repository && token.permissions.contents && graphql(repository, body);
      return data ? answer(200, { data: { repository: data } }) : answer(200, { data: { repository: null }, errors: [{ message: "Something went wrong" }] });
    }
    const [, name, rest] = /^\/repos\/([^/]+\/[^/]+)\/git\/(.+)$/.exec(path) ?? [];
    const repository = name && reachable(name);
    if (!repository) return answer(404, { message: "Not Found" });
    if (request.method === "GET" && rest!.startsWith("ref/tags/")) {
      const tag = decodeURIComponent(rest!.slice(9));
      const object = repository.tags.get(tag);
      return object ? answer(200, { ref: "refs/tags/" + tag, object: { sha: object, type: "tag" } }) : answer(404, { message: "Not Found" });
    }
    if (request.method === "GET" && rest!.startsWith("tags/")) {
      const found = tagObjects.get(rest!.slice(5));
      if (!found) return answer(404, { message: "Not Found" });
      const [, payload, signature] = /^([^]*?\n)(-----BEGIN SSH SIGNATURE-----[^]*)$/.exec(found.content) ?? [];
      return answer(200, { tag: found.tag, object: { sha: found.object, type: "commit" }, verification: { verified: !!signature, signature: signature ?? null, payload: payload ?? null } });
    }
    if (token.permissions.contents !== "write") return answer(403, { message: "Resource not accessible by integration" });
    if (request.method === "POST" && rest === "tags") {
      const { tag, message, object, tagger } = body as { tag: string; message: string; object: string; tagger: { name: string; email: string; date: string } };
      const content = `object ${object}\ntype commit\ntag ${tag}\ntagger ${tagger.name} <${tagger.email}> ${Date.parse(tagger.date) / 1000} +0000\n\n${message}`;
      const id = sha(`tag ${Buffer.byteLength(content)}\0${content}`);
      tagObjects.set(id, { tag, object, message, tagger, content });
      return answer(201, { sha: id });
    }
    if (request.method === "POST" && rest === "refs") {
      const tag = (body.ref as string).replace("refs/tags/", "");
      if (repository.tags.has(tag)) return answer(422, { message: "Reference already exists" });
      if (!tagObjects.has(body.sha)) return answer(422, { message: "Object does not exist" });
      repository.tags.set(tag, body.sha);
      return answer(201, { ref: body.ref });
    }
    return answer(404, { message: "Not Found" });
  }

  return { owner, repositories, tokens, tagObjects, signingKeys, loginKeys, calls, proofs, state, addRepository, addCommit, receive, createApp, statement, handle };
}

export type FakeGitHub = ReturnType<typeof fakeGitHub>;
