// A signed tag. The service creates it on GitHub, and the same object is added to this repository.
import { objectId } from "../src/git/object.ts";
import { parseKeyLine, verifyMessage } from "../src/git/ssh.ts";
import { currentRepository, git, gitText, isRepository } from "./git.ts";
import { call, Problem } from "./service.ts";
import { endGrant, findServer, withGrant, type Target } from "./sign.ts";
import { text } from "./text.ts";

export async function tag(names: string[], options: { commit?: string; reason?: string }): Promise<void> {
  if (!isRepository()) throw new Problem(text.request.noRepository);
  const [name] = names;
  if (!name || names.length > 1) throw new Problem(text.tag.oneName);
  const server = findServer();
  const revision = options.commit ?? "HEAD";
  const commit = gitText("rev-parse", "--verify", "--quiet", revision + "^{commit}");
  if (!commit) throw new Problem(text.tag.noCommit(revision));
  const ref = "refs/tags/" + name;
  if (gitText("rev-parse", "--verify", "--quiet", ref)) throw new Problem(text.tag.exists(name));
  const repository = currentRepository(gitText("branch", "--show-current"));

  const target: Target = { server, repository, type: "git.tag", tag: name, commit };
  const { object, content } = await withGrant(target, ["tag"], options.reason ?? "", ({ token }) => call(server.url, "/v1/tag", token, {}));
  // Trust nothing: it has to be this key's signature for exactly this tag.
  const [, payload = "", signature = ""] = /^([^]*?\n)(-----BEGIN SSH SIGNATURE-----\n[^]*)$/.exec(String(content)) ?? [];
  const bytes = Buffer.from(payload + signature);
  const right = payload.startsWith(`object ${commit}\ntype commit\ntag ${name}\ntagger ${server.name} <${server.email}> `) && (await objectId("tag", bytes)) === object &&
    (await verifyMessage(parseKeyLine(server.publicKey)!, Buffer.from(payload), signature));
  if (!right) throw new Problem(text.tag.wrong(name));
  const written = git(["hash-object", "-t", "tag", "-w", "--stdin"], bytes)?.toString().trim() === object && git(["update-ref", ref, object, ""]);
  if (!written) throw new Problem(text.tag.onlyOnGitHub(name));
  await endGrant(target);
  console.log(text.tag.done(name, commit.slice(0, 7), repository));
}
