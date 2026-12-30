// Questions to the person at the terminal.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { Problem } from "./service.ts";

export type Terminal = {
  say(text: string): void;
  /** The answer without surrounding spaces, or the fallback when it is empty. */
  ask(question: string, fallback?: string): Promise<string>;
  /** Like ask, but nothing that is typed or pasted appears. */
  askHidden(question: string): Promise<string>;
  browse(url: string): void;
  pause(ms: number): Promise<void>;
  close(): void;
};

type Input = NodeJS.ReadableStream & { isTTY?: boolean };
type Output = NodeJS.WritableStream & { isTTY?: boolean };

export function openTerminal(input: Input = process.stdin, output: Output = process.stdout): Terminal {
  if (!input.isTTY || !output.isTTY)
    throw new Problem("Run this command yourself in a terminal. It handles access to your Cloudflare account, which no agent should see.");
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
  const answer = async (question: string, hide: boolean) => {
    try {
      const typed = lines.question(question, { signal: closed.signal });
      hidden = hide;
      return (await typed).trim();
    } catch {
      throw new Problem("Cancelled.");
    } finally {
      hidden = false;
      if (hide) output.write("\n");
    }
  };
  return {
    say: (text) => void output.write(text + "\n"),
    ask: async (question, fallback = "") => (await answer(`${question}${fallback && ` [${fallback}]`}: `, false)) || fallback,
    askHidden: (question) => answer(question + ": ", true),
    browse(url) {
      const [program, ...args] = { win32: ["rundll32", "url.dll,FileProtocolHandler"], darwin: ["open"] }[process.platform as string] ?? ["xdg-open"];
      // The address is on the screen as well, so it does not matter when no browser can be started.
      spawn(program!, [...args, url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
    },
    pause: (ms) => new Promise((resolve, reject) => {
      if (closed.signal.aborted) return reject(new Problem("Cancelled."));
      const stop = () => (clearTimeout(timer), reject(new Problem("Cancelled.")));
      const timer = setTimeout(() => (closed.signal.removeEventListener("abort", stop), resolve()), ms);
      closed.signal.addEventListener("abort", stop, { once: true });
    }),
    close: () => lines.close(),
  };
}
