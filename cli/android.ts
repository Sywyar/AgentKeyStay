// Takes the key of an Android app out of the variables of the service. Until 0.1.2, this command put it there. Now the management page keeps the keys.
import { Problem } from "./service.ts";
import { agreed, answers, findService, renew, withAccess, type Release } from "./setup.ts";
import type { Terminal } from "./terminal.ts";
import { text } from "./text.ts";

const NAMES = ["ANDROID_APP", "ANDROID_REPOSITORY", "ANDROID_CERTIFICATE", "ANDROID_SIGNING_KEY"];

export async function android(rest: string[], { name, remove }: { name?: string; remove?: boolean }, terminal: Terminal, release: Release): Promise<void> {
  const t = text.android;
  if (!remove || rest.length) throw new Problem(t.usage);
  await withAccess(name, terminal, async (target) => {
    const service = await findService(target);
    if (!service) throw new Problem(text.setup.noService(target.name));
    terminal.say(text.setup.step(2, t.title(service.origin)));
    if (!NAMES.some((one) => service.bindings.includes(one))) throw new Problem(t.none);
    if (!(await agreed(terminal, t.remove))) throw new Problem(text.setup.unchanged);
    await renew(target, service, terminal, release, NAMES);
    terminal.say("  " + t.removed);
    terminal.say("  " + ((await answers(service.origin, terminal)) ? text.setup.addressReady : text.setup.addressLate));
    return t.done;
  });
}
