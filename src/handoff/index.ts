// The handoff module: notes for a repository, in which one agent leaves its progress for the next.
import type { Module } from "../api/index.ts";
import { bearer, json } from "../api/http.ts";
import type { RequestKind } from "../core/types.ts";
import { readFacts, withRepository } from "../git/repository.ts";
import { changeLimit, CHOICES, readHandoff, removeHandoff, saveHandoff } from "./store.ts";

// JSON needs up to two bytes for one in the text.
const MAX_BODY = 2 * 1024 * Math.max(...CHOICES.size) + 1024;

const kind: RequestKind = {
  type: "handoff",
  resolve: (input, env) => withRepository(env, input.repository, "read", undefined, async (repository) => {
    const { isPrivate } = await readFacts(repository, {});
    return [{ repository: repository.name, repositoryId: repository.id, private: isPrivate, branch: "", defaultBranch: false, head: null, permissions: ["handoff"] }];
  }),
  action: () => "handoff",
};

export const handoff: Module = {
  kinds: [kind],
  changes: [],
  routes: [
    ["GET", "/v1/handoff", "client", async ({ req, env }) => json(await readHandoff(env, bearer(req), new URL(req.url).searchParams))],
    ["POST", "/v1/handoff", "client", async ({ req, env, body }) => json(await saveHandoff(env, bearer(req), body)), { maxBody: MAX_BODY }],
    ["POST", "/api/handoff/remove", "session", async ({ env, body }) => {
      await removeHandoff(env, body);
      return json({ ok: true });
    }],
    ["POST", "/api/handoff/settings", "session", async ({ env, body }) => {
      await changeLimit(env, body);
      return json({ ok: true });
    }],
  ],
};
