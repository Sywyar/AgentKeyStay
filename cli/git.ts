import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { Problem, readOrigin } from "./service.ts";
import { loadServer } from "./store.ts";
import { text } from "./text.ts";

/** Runs git. Null when it fails, which often just means that a value is not set. */
export function git(args: string[], input?: string | Uint8Array): Buffer | null {
  // A folder in a repository can look like a repository without files, and its settings can start programs.
  const { status, stdout, error } = spawnSync("git", ["-c", "safe.bareRepository=explicit", ...args], { input, maxBuffer: 1 << 30, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  if (error) throw new Problem(text.git.notStarted);
  return status === 0 ? stdout : null;
}
export const gitText = (...args: string[]): string => git(args)?.toString().replace(/\r?\n$/, "") ?? "";

export const isRepository = () => git(["rev-parse", "--git-dir"]) !== null;

/** Goes on in this folder, which has to be in a repository. */
export function enter(folder: string, named: boolean): void {
  const found = statSync(folder, { throwIfNoEntry: false })?.isDirectory();
  if (found) process.chdir(folder);
  if (!found || !isRepository()) throw new Problem(named ? text.request.notRepository(folder) : text.request.noRepository);
}

/**
 * The service to use. Git's settings can come with a copied repository, so an address from there counts only if this
 * computer already knows the service.
 */
export function chosenService(option: string | undefined, setting = gitText("config", "agentkeystay.server")): string {
  const address = option ?? setting;
  if (!address) throw new Problem(text.noAddress);
  const url = readOrigin(address);
  if (option === undefined && !loadServer(url)) throw new Problem(text.service.unknown(url));
  return url;
}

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
  if (!found) throw new Problem(text.git.noBranch);
  return found.slice("refs/heads/".length);
}

/** The remote that the branch is pushed to. */
export const currentRemote = (branch: string) =>
  gitText("config", `branch.${branch}.pushRemote`) || gitText("config", "remote.pushDefault") || gitText("config", `branch.${branch}.remote`) || "origin";
export const pushAddress = (remote: string) => gitText("remote", "get-url", "--push", remote);

/** owner/name of the GitHub repository that the branch is pushed to. */
export function currentRepository(branch: string): string {
  const own = gitText("config", "agentkeystay.repository");
  if (own) return own;
  const remote = currentRemote(branch);
  const url = pushAddress(remote);
  const [, name] = /^(?:https:\/\/(?:[^/@]+@)?github\.com\/|(?:ssh:\/\/)?git@(?:ssh\.)?github\.com(?::\d+)?[:/])([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(url) ?? [];
  if (!name)
    throw new Problem(url ? text.git.notGitHub : text.git.noRemote(remote));
  return name;
}

/** The raw commit objects, in one run of git. */
export function readCommits(ids: string[]): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  const output = ids.length ? git(["cat-file", "--batch"], ids.join("\n") + "\n") : Buffer.alloc(0);
  for (let at = 0; output && at < output.length; ) {
    const end = output.indexOf(10, at);
    const [id, type, size] = output.toString("latin1", at, end).split(" ");
    if (type !== "commit") throw new Problem(text.git.unreadable);
    found.set(id!, output.subarray(end + 1, end + 1 + Number(size)));
    at = end + 1 + Number(size) + 1;
  }
  return found;
}
