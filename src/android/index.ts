// The Android module: signs the packages of the apps it has keys for, built by GitHub Actions from a tag that this service has signed.
import { ask, type Module } from "../api/index.ts";
import { bearer, json, readForm } from "../api/http.ts";
import { countVisitor } from "../api/limits.ts";
import { decode, encode, utf8 } from "../core/encoding.ts";
import { authenticateGrant, recordSignature, Refused, retry } from "../core/index.ts";
import type { Env, RequestKind } from "../core/types.ts";
import { branchWith, readFacts, rest, withRepository, type Repository } from "../git/repository.ts";
import { hasSignedTag } from "../git/sign.ts";
import { requireSigner } from "../git/signer.ts";
import { verifyMessage } from "../git/ssh.ts";
import { check, CHUNK, openParts, signedData, type Parts } from "./apk.ts";
import { appChanges, isFrom, loadApps, sealKey, type App } from "./apps.ts";
import { verifyJob, type Job } from "./job.ts";
import { readManifest } from "./manifest.ts";

const MAX_UPLOAD = 4 * CHUNK;
const LIFETIME = 900;
const MIN_SDK = 28; // Older versions of Android do not know this kind of signature.

async function requireApps(env: Env): Promise<App[]> {
  const apps = await loadApps(env);
  if (!apps.length) throw new Refused(503, "android_not_configured");
  return apps;
}

async function readParts(form: FormData): Promise<Parts> {
  const bytes = async (name: string) => {
    const file = form.get(name) as unknown;
    check(file instanceof Blob);
    return new Uint8Array(await file.arrayBuffer());
  };
  const [digests, chunks, directory, end] = await Promise.all([bytes("digests"), bytes("chunks"), bytes("directory"), bytes("end")]);
  return { digests, chunks, directory, end, first: Number(form.get("first")) };
}

async function readPackage(form: FormData) {
  try {
    const { digest, manifest } = await openParts(await readParts(form));
    return { digest, ...readManifest(manifest) };
  } catch (error) {
    // A position outside of the file, for example.
    throw error instanceof Refused ? error : new Refused(400, "invalid_package");
  }
}

/** The tag must be the one that this service has signed for this repository, and for exactly the commit that was built. */
async function requireSignedTag(env: Env, repository: Repository, { tag, commit }: Job): Promise<void> {
  const refused = () => new Refused(409, "tag_not_signed");
  const found = await rest(repository, "GET", "git/ref/tags/" + tag.split("/").map(encodeURIComponent).join("/"));
  const object = found.data?.object?.sha;
  if (found.status !== 200 || typeof object !== "string" || !(await hasSignedTag(env, repository.id, object))) throw refused();
  const { status, data } = await rest(repository, "GET", "git/tags/" + object);
  const { payload, signature } = data?.verification ?? {};
  // Only what the signature covers counts, whatever else GitHub says about the tag.
  if (status !== 200 || typeof payload !== "string" || typeof signature !== "string" || !payload.startsWith(`object ${commit}\ntype commit\ntag ${tag}\ntagger `)) throw refused();
  if (!(await verifyMessage(requireSigner(env).publicKey, utf8(payload), signature))) throw refused();
}

/** "v1.2.0" and "android-v1.2.0" are for version 1.2.0 only. The version starts at the first number after a separator or "v". */
const isFor = (tag: string, version: string) => version === tag || version === tag.replace(/^(?:.*?[-_/])?v?(?=\d)/i, "");

/** The apps are those of the repository that the run belongs to, so no other repository can have a package of them signed. */
const kind = (apps: App[], job: Job, form: FormData): RequestKind => ({
  type: "android.package",
  run: job.run,
  async resolve(_input, env) {
    const { digest, id, version, build, minSdk } = await readPackage(form);
    const app = apps.find((one) => one.id === id);
    check(app, "wrong_app");
    check(minSdk >= MIN_SDK, "package_min_sdk");
    check(isFor(job.tag, version), "wrong_version");
    await app.key(); // The owner is not asked for something that then fails.
    return withRepository(env, job.repository, "read", job.repositoryId, async (repository) => {
      const [facts] = await Promise.all([readFacts(repository, { commit: job.commit }), requireSignedTag(env, repository, job)]);
      const branch = facts.commit?.messageHeadline === undefined ? null : await branchWith(repository, job.commit);
      if (!branch) throw new Refused(409, "commit_not_on_github");
      return [{
        repository: repository.name,
        repositoryId: repository.id,
        private: facts.isPrivate,
        branch,
        defaultBranch: facts.defaultBranchRef?.name === branch,
        head: job.commit,
        headTitle: facts.commit!.messageHeadline,
        permissions: ["package"],
        tag: job.tag,
        app: { id, version, build, digest: encode(digest) },
      }];
    });
  },
  action: () => "package",
});

/** Signs the package that was approved. It is known by its digest, so a repeated call gives the same signature. */
async function signPackage(env: Env, token: string | null) {
  const apps = await requireApps(env);
  let answer: { certificate: string; signature: string } | undefined;
  return retry(async () => {
    const grant = await authenticateGrant(env, token);
    const { subject, signed } = grant.value;
    const { app: approved, head } = subject;
    const app = apps.find((one) => one.id === approved?.id && isFrom(one, subject));
    if (!approved || !app) throw new Refused(403, "not_permitted");
    // By far the most work in this request, and the result would be the same on another attempt.
    answer ??= {
      certificate: encode(app.certificate),
      signature: encode(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await app.key(), signedData(decode(approved.digest)!, app.certificate)))),
    };
    if (signed > 0) return answer;
    return (await recordSignature(env, grant, "package.signed", { commit: head!, build: approved.build, digest: approved.digest })) ? answer : null;
  });
}

export const android: Module = {
  kinds: [], // Its requests come with a file, so they have an address of their own.
  changes: appChanges,
  routes: [
    ["POST", "/v1/packages", "client", async (call) => {
      const { req, env } = call;
      await countVisitor(env, req);
      const all = await requireApps(env);
      const job = await verifyJob(env, bearer(req));
      const apps = all.filter((app) => isFrom(app, job));
      if (!apps.length) throw new Refused(403, "wrong_repository");
      const form = await readForm(req, MAX_UPLOAD);
      const input = { type: "android.package", tokenDigest: form.get("tokenDigest"), duration: LIFETIME, client: "GitHub Actions" };
      return ask(call, [kind(apps, job, form)], input, null);
    }, { maxBody: 0 }],
    ["POST", "/v1/packages/sign", "client", async ({ req, env }) => json(await signPackage(env, bearer(req))), { maxBody: 0 }],
    ["POST", "/api/android/seal", "session", async ({ env, body }) => json(await sealKey(env, body))],
  ],
};
