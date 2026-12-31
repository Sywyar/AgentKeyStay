// Signing with real Git on a paired computer.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, webcrypto } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { readSigner } from "../cli/pair.ts";
import { call } from "../cli/service.ts";
import { objectId, withSignature } from "../src/git/object.ts";
import { keyLine, signMessage } from "../src/git/ssh.ts";
import { approve, change, cli, confirm, count, endGrants, git, home, linkIn, ok, post, run, service, stop, trusted, waiting, work } from "./helpers/client.ts";

test("pairing sets up one repository and keeps the token private", async () => {
  const { ended, text } = await waiting(process.execPath, [cli, "pair", "--server", service.origin, "--name", "Study desktop"]);
  const { id, code } = linkIn(text());
  const page = await (await fetch(`${service.origin}/p/${id}`)).text();
  assert.ok(page.includes(code) && page.includes("Study desktop"));
  await confirm({ kind: "device.pair", pairingId: id, name: "Study desktop" });
  assert.equal(await ended, 0, text());
  assert.match(text(), /Paired\. This repository now signs[^]*npx skills add Sywyar\/AgentKeyStay -g\n/);
  assert.doesNotMatch(text(), /aks_/);

  assert.equal(await ok("config", "--local", "commit.gpgsign"), "true");
  assert.equal((await git("config", "--global", "--list")).out, "", "other repositories are not touched");
  const files = await readdir(join(home, "config", "agentkeystay"), { recursive: true, withFileTypes: true });
  assert.ok(files.length > 3);
  for (const file of files) {
    const path = join(file.parentPath, file.name);
    assert.equal((await stat(path)).mode & 0o077, 0, path);
  }
  await rm(cli); // The copy from npx may disappear.
});

test("the first commit of an empty repository waits for the owner and can be repeated", async () => {
  assert.match(await ok("var", "GIT_AUTHOR_IDENT"), /^Lin Example <lin@example\.com>/);
  await change("README.md");
  const first = await git("commit", "-m", "Start the project");
  assert.notEqual(first.code, 0);
  assert.match(first.err, /Approval needed to sign on main of lin\/a-new-project[^]*run the same command again/);
  assert.equal(await ok("diff", "--cached", "--name-only"), "README.md");
  // Trying again before the owner has answered shows the same request.
  const again = await git("commit", "-m", "Start the project");
  assert.deepEqual(linkIn(again.err), linkIn(first.err));
  assert.equal(await count("request"), 1);
  await approve(first.err);
  await ok("commit", "-m", "Start the project");
  assert.ok(await trusted());
  await ok("verify-commit", "HEAD");
  // The next commit can follow before the first push.
  await change("a");
  const second = await git("commit", "-m", "Continue");
  assert.notEqual(linkIn(second.err).id, linkIn(first.err).id);
  await approve(second.err);
  await ok("commit", "-m", "Continue");
  assert.ok(await trusted());
  service.github.receive(service.github.repositories[0]!, work, "main");
});

test("ordinary branches need nobody, also for amend, cherry-pick, merge and rebase", async () => {
  const before = await count("request");
  await ok("switch", "-c", "fix/login");
  await change("login");
  await ok("commit", "-m", "Fix the login redirect");
  await change("more");
  await ok("commit", "-m", "修复登录\n\n- 正文 with ümlauts");
  assert.equal(await count("request"), before + 1, "one grant covers the branch");
  await ok("commit", "--amend", "-m", "Better title");
  assert.ok(await trusted());

  await ok("switch", "-q", "-c", "side", "main");
  await change("side");
  await ok("commit", "-m", "Side");
  await ok("cherry-pick", "fix/login~1");
  assert.ok(await trusted());
  await ok("merge", "--no-ff", "-m", "Merge the fix", "fix/login");
  assert.ok(await trusted());
  assert.equal((await ok("log", "-1", "--format=%P")).split(" ").length, 2);

  await ok("switch", "-q", "fix/login");
  await ok("rebase", "side~1");
  assert.equal(await ok("symbolic-ref", "--short", "HEAD"), "fix/login");
  for (const id of (await ok("rev-list", "main..HEAD")).split("\n")) assert.ok(await trusted(id), id);
  await ok("fsck", "--strict");
});

test("the default branch asks once per task", async () => {
  await ok("switch", "-q", "main");
  await endGrants("main");
  await change("notes");
  const asked = await git("commit", "-m", "Add notes");
  assert.match(asked.err, /on main of/);
  await approve(asked.err);
  await ok("commit", "-m", "Add notes");
  await change("notes", "two");
  await ok("commit", "-m", "More notes");
  assert.ok(await trusted("HEAD~1") && (await trusted()));

  await endGrants("main");
  await change("notes", "three");
  const next = await git("commit", "-m", "After the grant was revoked");
  assert.match(next.err, /Approval needed/);
  await post(`/api/requests/${linkIn(next.err).id}/reject`, {});
  assert.match((await git("commit", "-m", "After the grant was revoked")).err, /was rejected/);
  await ok("reset", "-q", "--hard");
});

test("at a terminal the commit waits for the answer", { skip: process.platform !== "linux" || spawnSync("script", ["--version"]).status !== 0 }, async () => {
  await change("terminal");
  const { ended, text } = await waiting("script", ["-qec", "git commit -q -m 'From a terminal'", "/dev/null"]);
  await approve(text());
  assert.equal(await ended, 0, text());
  assert.equal(await ok("log", "-1", "--format=%s"), "From a terminal");
  assert.ok(await trusted());
});

test("an agent hears of the decision without being told", async () => {
  const ask = async (title: string) => {
    await endGrants("main");
    await change("waited", title);
    const { err } = await git("commit", "-m", title);
    const command = /run this in the background: git (keystay wait [A-Z2-9]{3}-[A-Z2-9]{3})$/m.exec(err)?.[1];
    assert.ok(command, err);
    return { err, command: command.split(" ") };
  };
  const first = await ask("Approved later");
  const { ended, text } = await waiting("git", first.command);
  await approve(first.err);
  assert.equal(await ended, 0, text());
  assert.match(text(), /Approved\. Now run the command that asked for it again\./);
  assert.doesNotMatch(text(), /aks_/);
  await ok("commit", "-m", "Approved later");
  assert.ok(await trusted());

  // The answer can also come before anyone waits for it.
  const second = await ask("Rejected");
  await post(`/api/requests/${linkIn(second.err).id}/reject`, {});
  const rejected = await git(...second.command);
  assert.equal(rejected.code, 1);
  assert.match(rejected.err, /was rejected\. Ask the owner/);
  assert.match((await git("commit", "-m", "Rejected")).err, /was rejected/);
  assert.match((await git(...second.command)).err, /no request with the code [A-Z2-9-]{7}\. It may have been used already/);
  assert.match((await git("keystay", "wait")).err, /Add the pairing code/);
  await ok("reset", "-q", "--hard");
});

test("waiting goes on when the network is gone for a moment", async (t) => {
  let asked = 0;
  const server = createServer((req, res) => {
    assert.deepEqual([req.url, req.headers.authorization], ["/v1/requests/x", "Bearer secret"]);
    asked++;
    if (asked > 1 && asked < 6) return void res.destroy();
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ status: asked < 6 ? "pending" : "expired" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const file = join(home, "config", "agentkeystay", "grants", "waiting.json");
  t.after(() => Promise.all([server.close(), rm(file)]));
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  await writeFile(file, JSON.stringify({ id: "x", token: "secret", url: origin, code: "ABC-DEF", permissions: ["sign"], waiting: true, key: [origin, "lin/a-new-project", "main", "git.branch"] }));
  const { code, err } = await git("keystay", "wait", "abc-def");
  assert.equal(code, 1);
  assert.match(err, /The request expired\. Run the same command again/);
  assert.equal(asked, 6);
});

test("mistakes are explained and nothing is committed", async () => {
  await ok("switch", "-q", "fix/login");
  const head = await ok("rev-parse", "HEAD");
  await change("mistake");
  const refused = async (expected: RegExp, args: string[], extra: Record<string, string> = {}) => {
    const { code, err } = await run("git", args, extra);
    assert.notEqual(code, 0, args.join(" "));
    assert.match(err, expected);
    assert.doesNotMatch(err, /aks_|unexpected error/);
    assert.equal(await ok("rev-parse", "HEAD"), head);
  };
  await refused(/Only commits by Lin Example <lin@example\.com> are signed/, ["commit", "-m", "x", "--author", "Eve <eve@example.com>"]);
  await refused(/Only commits can be signed this way/, ["tag", "-s", "v1", "-m", "v1"]);
  await refused(/not a GitHub address/, ["-c", "remote.origin.pushurl=https://example.com/lin/a.git", "commit", "-m", "x"]);
  await refused(/not available/, ["-c", "agentkeystay.repository=lin/other", "commit", "-m", "x"]);
  await refused(/not the key of this service/, ["-c", "user.signingKey=key::" + keyLine(new Uint8Array(32)), "commit", "-m", "x"]);
  await refused(/not paired/, ["-c", "agentkeystay.server=http://localhost:1", "commit", "-m", "x"]);
  await refused(/Not the address/, ["-c", "agentkeystay.server=http://keys.example.com", "commit", "-m", "x"]);
  await ok("stash");
  await ok("switch", "-q", "--detach");
  await change("detached");
  await refused(/not on a branch/, ["commit", "-m", "x"]);
  await ok("reset", "-q", "--hard");
  await ok("switch", "-q", "fix/login");
});

test("commits by other people stay as they are, and the owner's are never left unsigned", async () => {
  const head = await ok("rev-parse", "HEAD");
  const [asked, signed] = [await count("request"), await count("signature")];
  const as = (name: string, email = "eve@example.com", role = "") => (role ? [role] : ["AUTHOR", "COMMITTER"]).reduce<Record<string, string>>(
    (all, one) => ({ ...all, [`GIT_${one}_NAME`]: name, [`GIT_${one}_EMAIL`]: email }), {});
  const made = async (args: string[], extra: Record<string, string>) => {
    const { code, err } = await run("git", args, extra);
    assert.equal(code, 0, err);
    return ok("cat-file", "commit", "HEAD");
  };
  // Not even the default branch asks, and the service hears nothing about it.
  await ok("switch", "-q", "main");
  const main = await ok("rev-parse", "HEAD");
  const eve = as("Eve");
  assert.doesNotMatch(await made(["commit", "--allow-empty", "-m", "x"], eve), /gpgsig/);
  assert.match(await made(["commit", "--allow-empty", "--amend", "-m", "author Lin Example <lin@example.com>"], eve), /^committer Eve <eve@example\.com> [^\n]+\n\nauthor Lin/m);
  assert.equal((await made(["merge", "--no-ff", "-m", "Merge", "fix/login"], eve)).match(/^parent /gm)?.length, 2);
  assert.match((await run("git", ["tag", "-s", "v1", "-m", "v1"], eve)).err, /Only commits can be signed this way/);
  await ok("reset", "-q", "--hard", main);
  await ok("switch", "-q", "fix/login");
  assert.deepEqual([await count("request"), await count("signature")], [asked, signed]);

  // One part that matches is enough, in whatever case. Git then stops instead of leaving the signature out.
  for (const extra of [as("Eve", "eve@example.com", "AUTHOR"), as("Eve", "eve@example.com", "COMMITTER"), as("LIN example"), as("Eve", "LIN@example.com")]) {
    const { code, err } = await run("git", ["commit", "--allow-empty", "-m", "x"], extra);
    assert.notEqual(code, 0, JSON.stringify(extra));
    assert.match(err, /Only commits by Lin Example <lin@example\.com> are signed/);
    assert.equal(await ok("rev-parse", "HEAD"), head);
  }

  // A commit that cannot be read is not taken for someone else's.
  const [file, chosen] = [join(home, "payload"), join(home, "chosen.pub")];
  await writeFile(chosen, (await ok("config", "user.signingKey")).replace(/^key::/, "") + "\n");
  await writeFile(file, `tree ${"0".repeat(40)}\nauthor Eve <eve@example.com> 1 +0000\n\nx\n`);
  const direct = await run(join(home, "config", "agentkeystay", "bin", "git-sign"), ["-Y", "sign", "-n", "git", "-f", chosen, file]);
  assert.notEqual(direct.code, 0);
  assert.ok(!existsSync(file + ".sig"));

  // Other people can have a key of their own.
  const key = join(home, "eve");
  assert.equal((await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key])).code, 0);
  const own = ["-c", "user.signingKey=" + key];
  assert.match(await made([...own, "commit", "--allow-empty", "-m", "x"], eve), /^gpgsig -----BEGIN SSH SIGNATURE-----$/m);
  assert.equal((await run("git", [...own, "tag", "-s", "eve", "-m", "x"], eve)).code, 0);
  await ok("tag", "-d", "eve");
  await ok("reset", "-q", "--hard", head);
});

test("a merge cannot bring in unsigned local commits", async () => {
  const tree = await ok("rev-parse", "side^{tree}");
  const unsigned = await ok("commit-tree", tree, "-p", "side", "-m", "Unsigned");
  await ok("branch", "hidden", unsigned);
  const merge = await git("merge", "--no-ff", "-m", "Merge", "hidden");
  assert.notEqual(merge.code, 0);
  assert.match(merge.err, new RegExp(unsigned.slice(0, 7) + ", which is not on GitHub and not signed"));
  // What is already on GitHub is nothing new.
  await ok("update-ref", "refs/remotes/origin/hidden", unsigned);
  // The service asks GitHub as well.
  assert.match((await git("commit", "-m", "Merge")).err, /neither on GitHub nor signed/);
  service.github.repositories[0]!.commits.set(unsigned, { parents: [await ok("rev-parse", "side")], title: "Unsigned" });
  // When Git cannot tell what is new, nothing is assumed.
  const broken = join(work, ".git", "refs", "remotes", "origin", "broken");
  await writeFile(broken, "d".repeat(40) + "\n");
  assert.match((await git("commit", "-m", "Merge")).err, /merged commit could not be read/);
  await rm(broken);
  await ok("commit", "-m", "Merge");
  assert.ok(await trusted());
});

test("a wrong answer from the service is not used", async (t) => {
  const pair = generateKeyPairSync("ed25519");
  const other = Uint8Array.from(Buffer.from(pair.publicKey.export({ format: "jwk" }).x!, "base64url"));
  const otherKey = await webcrypto.subtle.importKey("jwk", pair.privateKey.export({ format: "jwk" }) as JsonWebKey, "Ed25519", false, ["sign"]);
  const answers: ((commit: Uint8Array) => Promise<unknown>)[] = [
    async (commit) => {
      const signature = (await signMessage(otherKey, other, commit))!;
      return { signature, commit: await objectId("commit", withSignature(commit, signature)) };
    },
    async (commit) => {
      const signature = (await signMessage(otherKey, other, commit))!;
      return { signature: signature + "x", commit: "0".repeat(40) };
    },
    async () => ({}),
    async () => ({ signature: 5, commit: null }),
  ];
  let answer = answers[0]!;
  const fake = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const reply = req.url === "/v1/sign" ? await answer(Buffer.from(JSON.parse(body).commit, "base64url")) : { id: "A".repeat(22), status: "approved", url: `${url}/r/${"A".repeat(22)}` };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(reply));
  }).listen(0, "localhost");
  t.after(() => (fake.closeAllConnections(), fake.close()));
  await new Promise((resolve) => fake.on("listening", resolve));
  const url = `http://localhost:${(fake.address() as AddressInfo).port}`;
  const servers = join(home, "config", "agentkeystay", "servers");
  const real = JSON.parse(await readFile(join(servers, (await readdir(servers))[0]!), "utf8"));
  await writeFile(join(servers, new URL(url).host.replace(":", "_") + ".json"), JSON.stringify({ ...real, url }), { mode: 0o600 });
  await change("wrong");
  const head = await ok("rev-parse", "HEAD");
  for (answer of answers) {
    const { code, err } = await git("-c", "agentkeystay.server=" + url, "commit", "-m", "x");
    assert.notEqual(code, 0);
    assert.match(err, /returned a wrong signature, so nothing was committed/);
    assert.equal(await ok("rev-parse", "HEAD"), head);
  }
  await ok("reset", "-q", "--hard");
});

test("a connection that breaks is tried again with the same request", async (t) => {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk)).on("end", () => {
      seen.push(`${req.method} ${req.url} ${text}`);
      if (seen.length === 1) return void res.destroy();
      // Cloudflare's own page when it had to stop the service, for example because of the time limit of the free plan.
      if (seen.length === 2) return void res.writeHead(503, { "Content-Type": "text/html" }).end("<!doctype html><title>Worker exceeded resource limits</title>");
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"id":"x"}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const origin = `http://localhost:${(server.address() as { port: number }).port}`;
  assert.deepEqual(await call(origin, "/v1/requests", null, { branch: "a" }), { id: "x" });
  assert.deepEqual(seen, Array(3).fill('POST /v1/requests {"branch":"a"}'));
});

test("another repository on a paired computer needs no new pairing", async () => {
  const [pairings, second] = [await count("pairing"), join(home, "second")];
  await mkdir(second);
  await run("git", ["init", "-q", "-b", "main"], {}, second);
  const installed = join(home, "config", "agentkeystay", "bin", "agentkeystay.mjs");
  const { code, out, err } = await run(process.execPath, [installed, "pair", "--server", service.origin], {}, second);
  assert.equal(code, 0, err);
  assert.match(out, /^Paired\./);
  assert.doesNotMatch(out, /skills/, "once is enough");
  assert.equal(await count("pairing"), pairings);
  assert.equal((await run("git", ["config", "--local", "agentkeystay.server"], {}, second)).out.trim(), service.origin);
  // By their names, from a place that is not a repository.
  const [third, fourth] = [join(home, "third"), join(home, "fourth")];
  for (const folder of [third, fourth]) await run("git", ["init", "-q", "-b", "main", folder]);
  const named = (...args: string[]) => run(process.execPath, [installed, "pair", ...args, "--server", service.origin], {}, home);
  assert.match((await named("third", "none")).err, /not a Git repository: .*none/);
  assert.match((await named("third", "--global")).err, /Either name folders or use --global/);
  assert.equal((await run("git", ["config", "--local", "agentkeystay.server"], {}, third)).out, "", "all or none");
  assert.equal((await named("third", "fourth")).code, 0);
  for (const folder of [third, fourth]) assert.equal((await run("git", ["config", "--local", "agentkeystay.server"], {}, folder)).out.trim(), service.origin);
});

test("a service can only vouch for one plain address", async (t) => {
  let email = "";
  const server = createServer((_req, res) => void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ name: "Lin Example", email, publicKey: keyLine(new Uint8Array(32).fill(1)) })));
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  t.after(() => (server.closeAllConnections(), server.close()));
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  for (email of ["*@*", "a@b\n*@*", "lin@example.com,*", 'lin@example.com" x', "#a@b"]) await assert.rejects(readSigner(origin, "x"), /invalid public key, name or email/, email);
  email = "lin@example.com";
  assert.equal((await readSigner(origin, "x")).email, email);
});

test("a removed computer cannot sign, and old signatures can still be checked offline", async () => {
  await change("late");
  const { results } = await service.db.prepare("SELECT id FROM records WHERE kind = 'device'").all<{ id: string }>();
  await post(`/api/devices/${results[0]!.id}/remove`, {});
  assert.match((await git("commit", "-m", "x")).err, /not paired any more/);
  await stop();
  assert.match((await git("commit", "-m", "x")).err, /No usable answer/);
  assert.ok(await trusted("refs/heads/side"));
  assert.ok(!existsSync(cli));

  // Without the service, this computer can still be cleaned up.
  const installed = join(home, "config", "agentkeystay", "bin", "agentkeystay.mjs");
  const unpair = (...args: string[]) => run(process.execPath, [installed, "unpair", ...args], {}, home);
  assert.match((await unpair()).err, /uses several services\. Choose one with --server:\n {2}http:\S+\n {2}http:\S+\n/);
  const { code, out } = await unpair("--server", service.origin);
  assert.equal(code, 0);
  assert.match(out, /did not confirm this\. Check its management page: http:\S+\/manage\/computers/);
  for (const place of [work, join(home, "second")]) assert.doesNotMatch((await run("git", ["config", "--local", "--list"], {}, place)).out, /agentkeystay|gpg/);
  // The other service stays connected.
  const folder = join(home, "config", "agentkeystay");
  assert.equal(await readFile(join(folder, "places.json"), "utf8"), "[]\n");
  assert.equal((await readdir(join(folder, "servers"))).length, 1);
  assert.ok(existsSync(installed));
  assert.match((await unpair("--server", service.origin)).err, /not connected to this service/);
});
