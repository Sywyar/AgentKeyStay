import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Problem } from "./service.ts";

/** Runs git. Null when it fails, which often just means that a value is not set. */
export function git(args: string[], input?: string | Uint8Array): Buffer | null {
  const { status, stdout, error } = spawnSync("git", args, { input, maxBuffer: 1 << 30, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  if (error) throw new Problem("Git could not be started.");
  return status === 0 ? stdout : null;
}
export const gitText = (...args: string[]): string => git(args)?.toString().replace(/\r?\n$/, "") ?? "";

export const isRepository = () => git(["rev-parse", "--git-dir"]) !== null;

/** The branch that a new commit belongs to. During a rebase, HEAD is detached and Git notes the branch in a file. */
export function currentBranch(): string {
  const attached = gitText("symbolic-ref", "--quiet", "HEAD");
  const names = [attached];
  for (const state of ["rebase-merge", "rebase-apply"])
    try {
      names.push(readFileSync(gitText("rev-parse", "--git-path", state + "/head-name"), "utf8").trim());
    } catch {
      // No rebase of this kind.
    }
  const found = names.find((name) => name.startsWith("refs/heads/"));
  if (!found) throw new Problem("HEAD is not on a branch. Create one first, for example with git switch -c NAME.");
  return found.slice("refs/heads/".length);
}

/** owner/name of the GitHub repository that the branch is pushed to. */
export function currentRepository(branch: string): string {
  const own = gitText("config", "agentkeystay.repository");
  if (own) return own;
  const remote =
    gitText("config", `branch.${branch}.pushRemote`) || gitText("config", "remote.pushDefault") || gitText("config", `branch.${branch}.remote`) || "origin";
  const url = gitText("remote", "get-url", "--push", remote);
  const [, name] = /^(?:https:\/\/(?:[^/@]+@)?github\.com\/|(?:ssh:\/\/)?git@(?:ssh\.)?github\.com(?::\d+)?[:/])([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(url) ?? [];
  if (!name)
    throw new Problem(url
      ? "The remote is not a GitHub address. If it is an alias, run: git config agentkeystay.repository OWNER/NAME"
      : `There is no remote named ${remote}. Add the GitHub repository first.`);
  return name;
}

/** The raw commit objects, in one run of git. */
export function readCommits(ids: string[]): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  const output = ids.length ? git(["cat-file", "--batch"], ids.join("\n") + "\n") : Buffer.alloc(0);
  for (let at = 0; output && at < output.length; ) {
    const end = output.indexOf(10, at);
    const [id, type, size] = output.toString("latin1", at, end).split(" ");
    if (type !== "commit") throw new Problem("A merged commit could not be read.");
    found.set(id!, output.subarray(end + 1, end + 1 + Number(size)));
    at = end + 1 + Number(size) + 1;
  }
  return found;
}
