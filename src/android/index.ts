// The Android module: signs the packages of one app, built by GitHub Actions from a tag that this service has signed.
import { ask, type Module } from "../api/index.ts";
import { bearer, json, readForm } from "../api/http.ts";
import { countVisitor } from "../api/limits.ts";
import { decode, encode, sha256, utf8, type Bytes } from "../core/encoding.ts";
import { authenticateGrant, recordSignature, Refused, retry } from "../core/index.ts";
import type { Env, RequestKind } from "../core/types.ts";
import { branchWith, readFacts, rest, withRepository, type Repository } from "../git/repository.ts";
import { hasSignedTag } from "../git/sign.ts";
import { requireSigner } from "../git/signer.ts";
import { verifyMessage } from "../git/ssh.ts";
import { check, CHUNK, openParts, signedData, type Parts } from "./apk.ts";
import { verifyJob, type Job } from "./job.ts";
import { readManifest } from "./manifest.ts";

const MAX_UPLOAD = 4 * CHUNK;
const LIFETIME = 900;
const MIN_SDK = 28; // Older versions of Android do not know this kind of signature.

type App = { id: string; repository: string; certificate: Bytes; key: CryptoKey };

/** The app that this service signs for. Null when there is none. */
export function androidApp({ ANDROID_APP: id, ANDROID_REPOSITORY: repository, ANDROID_CERTIFICATE, ANDROID_SIGNING_KEY: key }: Env): App | null {
  const certificate = decode(ANDROID_CERTIFICATE);
  return id && repository && certificate?.length && key ? { id, repository, certificate, key } : null;
}

/** The fingerprint of a certificate, written as keytool and the Play Console do. */
export const fingerprint = async (certificate: Bytes) =>
  Array.from(await sha256(certificate), (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(":");

function requireApp(env: Env): App {
  const app = androidApp(env);
  if (!app) throw new Refused(503, "android_not_configured");
  return app;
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

const kind = (app: App, job: Job, form: FormData): RequestKind => ({
  type: "android.package",
  run: job.run,
  async resolve(_input, env) {
    const { digest, id, version, build, minSdk } = await readPackage(form);
    check(id === app.id, "wrong_app");
    check(minSdk >= MIN_SDK, "package_min_sdk");
    check(isFor(job.tag, version), "wrong_version");
    return withRepository(env, app.repository, "read", job.repositoryId, async (repository) => {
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
  const app = requireApp(env);
  return retry(async () => {
    const grant = await authenticateGrant(env, token);
    const { subject: { app: approved, head }, signed } = grant.value;
    if (approved?.id !== app.id) throw new Refused(403, "not_permitted");
    const bytes = signedData(decode(approved.digest)!, app.certificate);
    const signature = encode(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", app.key, bytes)));
    const answer = { certificate: encode(app.certificate), signature };
    if (signed > 0) return answer;
    return (await recordSignature(env, grant, "package.signed", { commit: head!, build: approved.build, digest: approved.digest })) ? answer : null;
  });
}

export const android: Module = {
  kinds: [], // Its requests come with a file, so they have an address of their own.
  changes: [],
  routes: [
    ["POST", "/v1/packages", "client", async (call) => {
      const { req, env } = call;
      await countVisitor(env, req);
      const app = requireApp(env);
      const job = await verifyJob(env, bearer(req));
      if (job.repository.toLowerCase() !== app.repository.toLowerCase()) throw new Refused(403, "wrong_repository");
      const form = await readForm(req, MAX_UPLOAD);
      const input = { type: "android.package", tokenDigest: form.get("tokenDigest"), duration: LIFETIME, client: "GitHub Actions" };
      return ask(call, [kind(app, job, form)], input, null);
    }, { maxBody: 0 }],
    ["POST", "/v1/packages/sign", "client", async ({ req, env }) => json(await signPackage(env, bearer(req))), { maxBody: 0 }],
  ],
};
