import { concat, digest, encode, now, sha256 } from "../core/encoding.ts";
import { authenticateGrant, find, insert, isIn, read, recordSignature, recordUse, Refused, retry, subjectsOf, type Sealed } from "../core/index.ts";
import { LIMITS, type Env, type Grant, type Subject } from "../core/types.ts";
import { objectId, readCommit, tagObject, withSignature } from "./object.ts";
import { branchWith, close, openRepository, readFacts, rest, withRepository, type Access, type Repository } from "./repository.ts";
import { requireSigner, type Signer } from "./signer.ts";
import { signMessage } from "./ssh.ts";

/** A commit that was signed for a repository. Found by its content, and by its ID through the lookup value. */
type SignedCommit = { commit: string };

const lookupOf = (subject: Subject, commit: string) => `${subject.repositoryId}.${commit}`;
/** A signed tag does not say for which repository it was approved, and could be pushed to another one. */
const tagLookup = (repositoryId: number, object: string) => `${repositoryId}.tag.${object}`;

/** Whether this service has signed exactly this tag for this repository. */
export const hasSignedTag = async (env: Env, repositoryId: number, object: string): Promise<boolean> =>
  (await find(env, "signature", tagLookup(repositoryId, object))) !== null;

async function signBytes({ privateKey, publicKey }: Signer, bytes: Uint8Array): Promise<string> {
  const signature = await signMessage(privateKey, publicKey, bytes);
  if (!signature) throw new Refused(503, "not_configured");
  return signature;
}

const inRepository = <T>(env: Env, { repository, repositoryId }: Subject, work: (repository: Repository) => Promise<T>) =>
  withRepository(env, repository, "read", repositoryId, work);

const isEmpty = async (repository: Repository) => (await readFacts(repository, {})).isEmpty;

/** The new commit must continue the history of this repository. */
async function requireParents(env: Env, grant: Grant, subject: Subject, parents: string[]): Promise<void> {
  if (grant.type === "git.initial") {
    if (grant.signed > 0) throw new Refused(403, "grant_used");
    if (parents.length) throw new Refused(400, "unsupported_commit");
    // Someone may have pushed since the request.
    if (!(await inRepository(env, subject, isEmpty))) throw new Refused(409, "repository_not_empty");
    return;
  }
  if (!parents.length) throw new Refused(400, "unsupported_commit");
  const isSigned = await Promise.all(parents.map(async (parent) => parent === subject.head || (await find<SignedCommit>(env, "signature", lookupOf(subject, parent))) !== null));
  if (!isSigned.includes(false)) return;
  const known = await inRepository(env, subject, async (repository) => {
    for (const [i, parent] of parents.entries()) {
      if (isSigned[i]) continue;
      const { commit } = await readFacts(repository, { commit: parent });
      if (commit?.messageHeadline === undefined) return false;
      // What is merged in may come from a fork or from the repository that this one was forked from. GitHub
      // finds such commits here as well, but none of an unrelated repository.
      if (i === 0 && (await branchWith(repository, parent)) === null) return false;
    }
    return true;
  });
  if (!known) throw new Refused(409, "unknown_parent");
}

/** Signs one commit for the holder of a grant. The same commit gives the same answer again. */
export async function signCommit(env: Env, token: string | null, input: Record<string, unknown>, bytes: Uint8Array) {
  const signer = requireSigner(env);
  const content = encode(await sha256(concat(signer.publicKey, bytes)));
  return retry(async () => {
    const grant = await authenticateGrant(env, token);
    if (grant.value.type === "git.tag") throw new Refused(403, "not_permitted");
    const subject = subjectsOf(grant.value).find((one) => isIn(one, input.repository) && one.branch === input.branch);
    if (!subject) throw new Refused(403, "target_mismatch");
    if (!subject.permissions.includes("sign")) throw new Refused(403, "not_permitted");
    const { parents } = readCommit(bytes, signer.identity);
    const id = await digest(`${subject.repositoryId}.${content}`);
    const before = await read<SignedCommit>(env, "signature", id);
    if (!before) await requireParents(env, grant.value, subject, parents);

    const signature = await signBytes(signer, bytes);
    const commit = await objectId("commit", withSignature(bytes, signature));
    if (before) return { commit, signature };
    const value: SignedCommit = { commit };
    const options = { lookup: lookupOf(subject, commit), expiresAt: now() + LIMITS.logRetention };
    return (await recordSignature(env, grant, "commit.signed", { commit, repository: subject.repository, branch: subject.branch }, [insert(env, "signature", id, value, options)])) ? { commit, signature } : null;
  });
}

/** Hands out a GitHub token for one repository. GitHub cannot limit it to a branch. */
export async function issueToken(env: Env, token: string | null, input: Record<string, unknown>) {
  const access = input.access as Access;
  if (access !== "read" && access !== "push" && access !== "workflow") throw new Refused(400, "invalid_access");
  const grant = (await authenticateGrant(env, token)).value;
  const all = subjectsOf(grant);
  const subject = input.repository === undefined && all.length === 1 ? all[0] : all.find((one) => isIn(one, input.repository));
  if (!subject) throw new Refused(403, "target_mismatch");
  if (!subject.permissions.includes(access === "workflow" ? "workflow" : "push")) throw new Refused(403, "not_permitted");
  const repository = await openRepository(env, subject.repository, access, subject.repositoryId);
  try {
    // This grant is for the first commit only. Whatever comes after its push falls under the rules for branches.
    if (grant.type === "git.initial" && !(await isEmpty(repository))) throw new Refused(403, "grant_used");
    // The grant could have ended while GitHub was answering.
    await retry(async () => (await recordUse(env, await authenticateGrant(env, token), "token.issued", { access, repository: subject.repository, branch: subject.branch })) || null);
  } catch (error) {
    await close(repository);
    throw error;
  }
  return { token: repository.token, expiresAt: repository.expiresAt };
}

async function readTag(repository: Repository, tag: string): Promise<string | null> {
  const { status, data } = await rest(repository, "GET", "git/ref/tags/" + tag.split("/").map(encodeURIComponent).join("/"));
  if (status === 404) return null;
  if (status !== 200 || typeof data?.object?.sha !== "string") throw new Refused(502, "github_unavailable");
  return data.object.sha;
}

/** Counts the tag once. A repeated call gives the same object, because all of it comes from the grant. */
async function recordTag(env: Env, token: string | null, object: string): Promise<Sealed<Grant>> {
  return retry(async () => {
    const grant = await authenticateGrant(env, token);
    if (grant.value.signed > 0) return grant;
    const { repositoryId, head } = grant.value.subject;
    const lookup = tagLookup(repositoryId, object);
    return (await recordSignature(env, grant, "tag.signed", { object, commit: head! }, [insert(env, "signature", await digest(lookup), { tag: object }, { lookup })])) ? grant : null;
  });
}

/** Creates the approved tag on GitHub. The token that can write never leaves the Worker. */
export async function publishTag(env: Env, token: string | null) {
  const signer = requireSigner(env);
  const { type, subject, createdAt } = (await authenticateGrant(env, token)).value;
  const { tag, head: commit } = subject;
  if (type !== "git.tag" || !tag || !commit) throw new Refused(403, "not_permitted");
  const unsigned = tagObject(tag, commit, signer.identity, createdAt);
  const signature = await signBytes(signer, unsigned);
  const signed = concat(unsigned, new TextEncoder().encode(signature));
  const object = await objectId("tag", signed);
  // The client checks the whole object and adds it to its own repository.
  const done = { tag, object, commit, content: new TextDecoder().decode(signed) };

  return withRepository(env, subject.repository, "push", subject.repositoryId, async (repository) => {
    const existing = await readTag(repository, tag);
    if (existing === object) return done;
    if (existing) throw new Refused(409, "tag_exists");
    if (!(await branchWith(repository, commit))) throw new Refused(409, "commit_not_on_github");
    await recordTag(env, token, object);

    const { name, email } = signer.identity;
    const date = new Date(createdAt * 1000).toISOString().replace(".000Z", "Z");
    const made = await rest(repository, "POST", "git/tags", { tag, message: `${tag}\n${signature}`, object: commit, type: "commit", tagger: { name, email, date } });
    if (made.status !== 201 || made.data?.sha !== object) throw new Refused(502, "tag_not_created");
    const saved = await rest(repository, "POST", "git/refs", { ref: "refs/tags/" + tag, sha: object });
    // Someone else may have been faster. An existing tag is never moved or replaced.
    if ((await readTag(repository, tag)) === object) return done;
    throw saved.status === 201 ? new Refused(502, "tag_not_created") : new Refused(409, "tag_exists");
  });
}
