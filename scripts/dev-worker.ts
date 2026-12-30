// The real service with invented GitHub answers, for local work and browser tests.
import { createApp } from "../src/app.ts";
import type { Permission, RequestKind, RequestType } from "../src/core/types.ts";

const kind = (type: RequestType): RequestKind => ({
  type,
  async resolve(input) {
    const branch = String(input.branch);
    return {
      repository: String(input.repository),
      repositoryId: [...String(input.repository)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 1e9, 7),
      private: true,
      branch,
      defaultBranch: branch === "main",
      head: type === "git.initial" ? null : "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
      ...(type !== "git.initial" && { headTitle: "Sample commit from the development server" }),
      ...(type === "git.tag" && { tag: String(input.tag) }),
      permissions: type === "git.tag" ? ["tag"] : (input.permissions as Permission[]),
    };
  },
  action(subject, paired) {
    if (type === "git.tag") return "tag";
    if (type === "git.initial") return "initial";
    if (subject.permissions.includes("workflow")) return "workflow";
    if (!paired) return "temporary";
    return subject.defaultBranch ? "default_branch" : "branch";
  },
});

export default createApp([kind("git.branch"), kind("git.initial"), kind("git.tag")]);
