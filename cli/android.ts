// Moves the signing key of an Android app from its keystore into the service. The key is only ever in memory.
import { spawnSync } from "node:child_process";
import { createPrivateKey, X509Certificate, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gitText } from "./git.ts";
import { Problem } from "./service.ts";
import { agreed, answers, choose, findService, renew, withAccess, type Release } from "./setup.ts";
import type { Terminal } from "./terminal.ts";
import { text } from "./text.ts";

type Key = { name: string; key: KeyObject; certificate: X509Certificate };

/** Git for Windows brings OpenSSL along, but does not put it on the path. */
function programs(): string[] {
  try {
    const git = gitText("--exec-path");
    return ["openssl", join(git, "../../bin/openssl.exe"), join(git, "../../../usr/bin/openssl.exe")];
  } catch {
    return ["openssl"];
  }
}

function openssl(args: string[], input: string): { ok: boolean; out: string } {
  for (const program of programs()) {
    const { error, status, stdout } = spawnSync(program, args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    if (!error) return { ok: status === 0, out: stdout };
  }
  throw new Problem(text.android.noProgram);
}

/** Every key that has a certificate, whatever their order. */
export function keysIn(pem: string): Key[] {
  const blocks = (kind: string) => pem.match(new RegExp(`-----BEGIN ${kind}-----[^]+?-----END ${kind}-----`, "g")) ?? [];
  const certificates = blocks("CERTIFICATE").map((one) => new X509Certificate(one));
  return blocks("(?:RSA |EC )?PRIVATE KEY").flatMap((one) => {
    const key = createPrivateKey(one);
    const certificate = certificates.find((each) => each.checkPrivateKey(key));
    return certificate ? [{ name: certificate.subject.replaceAll("\n", ", "), key, certificate }] : [];
  });
}

export function readKeystore(path: string, password: string): Key[] {
  // The password goes through a pipe: other programs could see it among the arguments.
  const open = (...more: string[]) => openssl(["pkcs12", "-in", path, "-nodes", "-passin", "stdin", ...more], password + "\n");
  let { ok, out } = open();
  // Older files use ciphers that OpenSSL no longer reads without being asked to.
  if (!ok) ({ ok, out } = open("-legacy"));
  if (!ok) throw new Problem(text.android.notOpened);
  return keysIn(out);
}

async function askFor(terminal: Terminal, question: string, form: RegExp, problem: string): Promise<string> {
  for (;;) {
    const answer = await terminal.ask(question);
    if (form.test(answer)) return answer;
    terminal.say("  " + problem);
  }
}

export async function android([path, ...rest]: string[], options: { name?: string }, terminal: Terminal, release: Release): Promise<void> {
  const t = text.android;
  if (!path || rest.length) throw new Problem(t.usage);
  try {
    readFileSync(path);
  } catch {
    throw new Problem(t.notFound(path));
  }
  const keys = readKeystore(path, await terminal.askHidden(t.password));
  if (!keys.length) throw new Problem(t.noKey);
  const { key, certificate, name } = await choose(terminal, t.which, keys);
  if (key.asymmetricKeyType !== "rsa" || key.asymmetricKeyDetails!.modulusLength! < 2048) throw new Problem(t.onlyRsa);
  const app = await askFor(terminal, t.app, /^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/, t.badApp);
  const repository = await askFor(terminal, t.repository, /^[A-Za-z0-9-]{1,39}\/[\w.-]{1,100}$/, t.badRepository);
  terminal.say(t.summary(app, repository, name, certificate.fingerprint256));

  await withAccess(options.name, terminal, async (target) => {
    const service = await findService(target);
    if (!service) throw new Problem(text.setup.noService(target.name));
    terminal.say(text.setup.step(2, t.title(service.origin)));
    const has = service.bindings.includes("ANDROID_SIGNING_KEY");
    if (!(await agreed(terminal, has ? t.replace : t.add))) throw new Problem(text.setup.unchanged);
    const plain = { ANDROID_APP: app, ANDROID_REPOSITORY: repository, ANDROID_CERTIFICATE: certificate.raw.toString("base64url") };
    await renew(target, service, terminal, release, [
      ...Object.entries(plain).map(([name, text]) => ({ type: "plain_text", name, text })),
      {
        type: "secret_key", name: "ANDROID_SIGNING_KEY", format: "pkcs8", algorithm: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" }, usages: ["sign"],
        key_base64: key.export({ type: "pkcs8", format: "der" }).toString("base64"),
      },
    ]);
    terminal.say("  " + t.ready);
    terminal.say("  " + ((await answers(service.origin, terminal)) ? text.setup.addressReady : text.setup.addressLate));
    return t.done(service.origin, app);
  });
}
