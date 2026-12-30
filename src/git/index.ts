// The Git module: what agents can ask for, and what a grant can then be used for.
import type { Module } from "../api/index.ts";
import { bearer, json } from "../api/http.ts";
import { decode } from "../core/encoding.ts";
import { authenticateDevice, authenticateGrant, Refused } from "../core/index.ts";
import { connect, disconnect } from "./connection.ts";
import { MAX_COMMIT } from "./object.ts";
import { kinds } from "./requests.ts";
import { issueToken, publishTag, signCommit } from "./sign.ts";
import { requireSigner } from "./signer.ts";
import { keyLine } from "./ssh.ts";

export const git: Module = {
  kinds,
  changes: [connect],
  routes: [
    // The identity and public key that a client checks every signature against.
    ["GET", "/v1/signer", "client", async ({ req, env }) => {
      const token = bearer(req);
      await authenticateDevice(env, token ?? "").catch(() => authenticateGrant(env, token));
      const { identity, publicKey } = requireSigner(env);
      return json({ ...identity, publicKey: keyLine(publicKey) });
    }],
    ["POST", "/v1/sign", "client", async ({ req, env, body }) => {
      const commit = decode(body.commit);
      if (!commit) throw new Refused(400, "invalid_input");
      return json(await signCommit(env, bearer(req), body, commit));
    }, { maxBody: 2 * MAX_COMMIT }],
    ["POST", "/v1/token", "client", async ({ req, env, body }) => json(await issueToken(env, bearer(req), body))],
    ["POST", "/v1/tag", "client", async ({ req, env }) => json(await publishTag(env, bearer(req)))],
    ["POST", "/api/github/disconnect", "session", async ({ env }) => {
      await disconnect(env);
      return json({ ok: true });
    }],
  ],
};
