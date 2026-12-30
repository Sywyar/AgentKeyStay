// What GitHub says about one repository, read with a token that reaches only this repository.
import { Refused } from "../core/index.ts";
import type { Env } from "../core/types.ts";
import { loadApp } from "./connection.ts";
import { github, unavailable, type Reply } from "./github.ts";

export type Access = "read" | "push" | "workflow";

const permissions: Record<Access, Record<string, string>> = {
  read: { contents: "read" },
  push: { contents: "write" },
  workflow: { contents: "write", workflows: "write" },
};

export type Repository = {
  id: number;
  /** owner/name as GitHub spells it. */
  name: string;
  /** Whether the owner gave the app access to workflow files. */
  workflows: boolean;
  token: string;
  expiresAt: number;
};

// The same answer for a missing, foreign, archived or unconnected repository: a stranger may be asking.
const notAvailable = () => new Refused(404, "repository_not_available");

const isName = (name: unknown): name is string => typeof name === "string" && /^[A-Za-z0-9-]{1,39}\/(?!\.{1,2}$)[\w.-]{1,100}$/.test(name);

/** Finds the app on the owner's account through one of the repositories. It is the same for all of them. */
export async function openInstallation(env: Env, name: unknown) {
  if (!isName(name)) throw notAvailable();
  const { app, token: jwt } = await loadApp(env);
  const { status, data: installation } = await github(jwt, "GET", `/repos/${name}/installation`);
  if (status === 401) throw new Refused(503, "github_not_connected");
  if (status !== 200 || installation?.account?.id !== app.owner.id || installation.app_id !== app.appId || installation.suspended_at) throw notAvailable();
  return { app, jwt, id: Number(installation.id), workflows: installation.permissions?.workflows === "write" };
}
export type Installation = Awaited<ReturnType<typeof openInstallation>>;

/** Gets a token for exactly one repository of the owner. Give it back with `close`. */
export async function openRepository(env: Env, name: unknown, access: Access, id?: number, shared?: Promise<Installation>): Promise<Repository> {
  const { app, jwt, id: installation, workflows } = await (shared ?? openInstallation(env, name));
  if (!isName(name)) throw notAvailable();
  if (access === "workflow" && !workflows) throw new Refused(403, "workflow_not_enabled");

  const issued = await github(jwt, "POST", `/app/installations/${installation}/access_tokens`, {
    repositories: [name.split("/")[1]],
    permissions: permissions[access],
  });
  // The owner has not accepted the permission yet, or the repository was removed a moment ago.
  if (issued.status === 403 || issued.status === 422) throw notAvailable();
  if (issued.status !== 201 || typeof issued.data?.token !== "string") throw unavailable();
  const { token, expires_at: expires, repositories, permissions: given } = issued.data;
  const [found, ...others] = (repositories ?? []) as any[];
  const right =
    found && others.length === 0 &&
    found.owner?.id === app.owner.id &&
    String(found.full_name).toLowerCase() === name.toLowerCase() &&
    (id === undefined || found.id === id) &&
    !found.archived && !found.disabled &&
    Object.entries(permissions[access]).every(([key, level]) => given?.[key] === level) &&
    Object.keys(given).every((key) => key in permissions[access] || key === "metadata");
  const repository: Repository = { id: found?.id, name: found?.full_name, workflows, token, expiresAt: Math.floor(Date.parse(expires) / 1000) };
  if (right && Number.isSafeInteger(found.id) && repository.expiresAt > 0) return repository;
  await close(repository);
  throw notAvailable();
}

/** Ends the token early. It expires within an hour in any case, so a failure here does not matter. */
export async function close({ token }: Pick<Repository, "token">): Promise<void> {
  await github(token, "DELETE", "/installation/token").catch(() => null);
}

export async function withRepository<T>(env: Env, name: unknown, access: Access, id: number | undefined, work: (repository: Repository) => Promise<T>, shared?: Promise<Installation>): Promise<T> {
  const repository = await openRepository(env, name, access, id, shared);
  try {
    return await work(repository);
  } finally {
    await close(repository);
  }
}

export const rest = ({ name, token }: Repository, method: "GET" | "POST", path: string, body?: object): Promise<Reply> =>
  github(token, method, `/repos/${name}/${path}`, body);

async function query(repository: Repository, text: string, variables: Record<string, string | null>): Promise<any> {
  const [owner, name] = repository.name.split("/");
  const { status, data } = await github(repository.token, "POST", "/graphql", { query: text, variables: { owner, name, ...variables } });
  if (status !== 200 || !data?.data?.repository) throw unavailable();
  return data.data.repository;
}

const FACTS = `query Facts($owner: String!, $name: String!, $branch: String!, $tag: String!, $commit: GitObjectID!) {
  repository(owner: $owner, name: $name) {
    isPrivate isEmpty
    defaultBranchRef { name }
    branch: ref(qualifiedName: $branch) { target { oid ... on Commit { messageHeadline } } }
    tag: ref(qualifiedName: $tag) { name }
    commit: object(oid: $commit) { oid ... on Commit { messageHeadline } }
  }
}`;

type Commit = { oid: string; messageHeadline: string };
export type Facts = {
  isPrivate: boolean;
  isEmpty: boolean;
  defaultBranchRef: { name: string } | null;
  branch: { target: Commit } | null;
  tag: { name: string } | null;
  /** Null when GitHub does not know the commit. It may belong to a fork, see `branchWith`. */
  commit: Commit | null;
};

export const NO_COMMIT = "0".repeat(40);

/** Reads everything a request needs in one call. Names that do not matter can be left out. */
export const readFacts = (repository: Repository, about: { branch?: string; tag?: string; commit?: string }): Promise<Facts> =>
  query(repository, FACTS, { branch: "refs/heads/" + (about.branch ?? "-"), tag: "refs/tags/" + (about.tag ?? "-"), commit: about.commit ?? NO_COMMIT });

const CONTAINS = `query Contains($owner: String!, $name: String!, $commit: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name compare(headRef: $commit) { status } }
    refs(refPrefix: "refs/heads/", first: 50, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { name compare(headRef: $commit) { status } }
    }
  }
}`;

/**
 * A branch whose history contains the commit, the default branch if possible. Null when there is none.
 * GitHub also returns commits that exist only in a fork, so finding the commit is not enough.
 * GitHub answers with an error when it does not know the commit: ask `readFacts` first.
 */
export async function branchWith(repository: Repository, commit: string): Promise<string | null> {
  let after: string | null = null;
  for (let page = 0; page < 20; page++) {
    const { defaultBranchRef, refs }: any = await query(repository, CONTAINS, { commit, after });
    const found = [defaultBranchRef, ...refs.nodes].find((ref) => ref?.compare?.status === "BEHIND" || ref?.compare?.status === "IDENTICAL");
    if (found) return found.name;
    if (!refs.pageInfo.hasNextPage) return null;
    after = refs.pageInfo.endCursor;
  }
  return null;
}
