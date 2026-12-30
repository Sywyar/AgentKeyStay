// The three things an agent can ask for. Everything the owner sees is read from GitHub here.
import { Refused } from "../core/index.ts";
import type { Permission, RequestKind, Subject } from "../core/types.ts";
import { readName, readOid } from "./object.ts";
import { branchWith, readFacts, withRepository, type Facts, type Repository } from "./repository.ts";

function readPermissions(value: unknown, choices: Permission[]): Permission[] {
  const asked = value === undefined ? ["sign"] : value;
  if (!Array.isArray(asked) || !asked.length || new Set(asked).size !== asked.length || !asked.every((one) => choices.includes(one)))
    throw new Refused(400, "invalid_permissions");
  if (asked.includes("workflow") && !asked.includes("push")) throw new Refused(400, "invalid_permissions");
  return choices.filter((one) => asked.includes(one));
}

const common = (repository: Repository, facts: Facts) => ({
  repository: repository.name,
  repositoryId: repository.id,
  private: facts.isPrivate,
});

const branch: RequestKind = {
  type: "git.branch",
  async resolve(input, env): Promise<Subject> {
    const name = readName(input.branch);
    const permissions = readPermissions(input.permissions, ["sign", "push", "workflow"]);
    return withRepository(env, input.repository, "read", undefined, async (repository) => {
      if (permissions.includes("workflow") && !repository.workflows) throw new Refused(403, "workflow_not_enabled");
      const facts = await readFacts(repository, { branch: name });
      const head = facts.branch?.target;
      return {
        ...common(repository, facts),
        branch: name,
        // Whatever is pushed first to an empty repository becomes the default branch.
        defaultBranch: facts.isEmpty || facts.defaultBranchRef?.name === name,
        head: head?.oid ?? null,
        ...(head && { headTitle: head.messageHeadline }),
        permissions,
      };
    });
  },
  action(subject) {
    if (subject.permissions.includes("workflow")) return "workflow";
    return subject.defaultBranch ? "default_branch" : "branch";
  },
};

const initial: RequestKind = {
  type: "git.initial",
  async resolve(input, env): Promise<Subject> {
    const name = readName(input.branch);
    const permissions = readPermissions(input.permissions, ["sign", "push"]);
    if (!permissions.includes("sign")) throw new Refused(400, "invalid_permissions");
    return withRepository(env, input.repository, "read", undefined, async (repository) => {
      const facts = await readFacts(repository, {});
      if (!facts.isEmpty) throw new Refused(409, "repository_not_empty");
      return { ...common(repository, facts), branch: name, defaultBranch: true, head: null, permissions };
    });
  },
  action: () => "initial",
};

const tag: RequestKind = {
  type: "git.tag",
  async resolve(input, env): Promise<Subject> {
    const name = readName(input.tag);
    const commit = readOid(input.commit);
    return withRepository(env, input.repository, "read", undefined, async (repository) => {
      const facts = await readFacts(repository, { tag: name, commit });
      if (facts.tag) throw new Refused(409, "tag_exists");
      const on = facts.commit?.messageHeadline === undefined ? null : await branchWith(repository, commit);
      if (!on) throw new Refused(409, "commit_not_on_github");
      return {
        ...common(repository, facts),
        branch: on,
        defaultBranch: facts.defaultBranchRef?.name === on,
        head: commit,
        headTitle: facts.commit!.messageHeadline,
        permissions: ["tag"],
        tag: name,
      };
    });
  },
  action: () => "tag",
};

export const kinds: RequestKind[] = [branch, initial, tag];
