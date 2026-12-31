// Questions to the person at the terminal.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { Problem } from "./service.ts";
import { text } from "./text.ts";

export type Terminal = {
  say(text: string): void;
  /** The answer without surrounding spaces, or the fallback when it is empty. */
  ask(question: string, fallback?: string): Promise<string>;
  /** Like ask, but nothing that is typed or pasted appears. */
  askHidden(question: string): Promise<string>;
  /** Like ask, but an answer can also come from elsewhere. Then the question ends by itself. */
  askUnless<T>(question: string, other: Promise<T>): Promise<string | T>;
  browse(url: string): void;
  pause(ms: number): Promise<void>;
  close(): void;
};

type Input = NodeJS.ReadableStream & { isTTY?: boolean };
type Output = NodeJS.WritableStream & { isTTY?: boolean };

export function openTerminal(input: Input = process.stdin, output: Output = process.stdout): Terminal {
  if (!input.isTTY || !output.isTTY)
    throw new Problem(text.needsTerminal);
  let hidden = false;
  const screen = new Writable({
    write(chunk, _encoding, done) {
      if (!hidden) output.write(chunk);
      done();
    },
  });
  // Without a history, the arrow keys cannot bring a hidden answer back.
  const lines = createInterface({ input, output: screen, terminal: true, historySize: 0 });
  const closed = new AbortController();
  lines.on("SIGINT", () => lines.close());
  lines.on("close", () => closed.abort());
  const pause = (ms: number) => new Promise<void>((resolve, reject) => {
    if (closed.signal.aborted) return reject(new Problem(text.cancelled));
    const finish = () => {
      clearTimeout(timer);
      closed.signal.removeEventListener("abort", finish);
      if (closed.signal.aborted) reject(new Problem(text.cancelled));
      else resolve();
    };
    const timer = setTimeout(finish, ms);
    closed.signal.addEventListener("abort", finish);
  });
  const answer = async (question: string, hide: boolean) => {
    try {
      const typed = lines.question(question, { signal: closed.signal });
      hidden = hide;
      return (await typed).trim();
    } catch {
      throw new Problem(text.cancelled);
    } finally {
      hidden = false;
      if (hide) output.write("\n");
    }
  };
  return {
    say: (line) => void output.write(line + "\n"),
    ask: async (question, fallback = "") => (await answer(`${question}${fallback && ` [${fallback}]`}: `, false)) || fallback,
    askHidden: (question) => answer(question + ": ", true),
    browse(url) {
      const [program, ...args] = { win32: ["rundll32", "url.dll,FileProtocolHandler"], darwin: ["open"] }[process.platform as string] ?? ["xdg-open"];
      // The address is on the screen as well, so it does not matter when no browser can be started.
      spawn(program!, [...args, url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
    },
    async askUnless(question, other) {
      const over = new AbortController();
      const typed = lines.question(question + ": ", { signal: AbortSignal.any([closed.signal, over.signal]) }).then((line) => line.trim());
      try {
        const first = await Promise.race([typed, other.then((found) => ({ found }))]);
        if (typeof first === "string") return first;
        output.write("\n");
        return first.found;
      } catch {
        throw new Problem(text.cancelled);
      } finally {
        typed.catch(() => {});
        over.abort();
      }
    },
    pause,
    close: () => lines.close(),
  };
}
