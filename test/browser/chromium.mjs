// A minimal DevTools client. Tests that use it are skipped where Chromium is missing.
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const command = process.env.CHROMIUM ?? "chromium";
export const available = spawnSync(command, ["--version"], { timeout: 10000 }).status === 0;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function launch() {
  const profile = await mkdtemp(join(tmpdir(), "aks-browser-"));
  const child = spawn(command, ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const address = await new Promise((resolve, reject) => {
    let output = "";
    child.stderr.on("data", (chunk) => {
      output += chunk;
      const found = /ws:\/\/\S+/.exec(output);
      if (found) resolve(found[0]);
    });
    child.on("exit", () => reject(new Error("Chromium stopped")));
    setTimeout(() => reject(new Error("Chromium did not start")), 20000).unref();
  });
  const socket = new WebSocket(address);
  await new Promise((resolve) => (socket.onopen = resolve));
  let last = 0;
  const waiting = new Map();
  const listeners = new Set();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id) return listeners.forEach((listen) => listen(message));
    const { resolve, reject } = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      waiting.set(++last, { resolve, reject });
      socket.send(JSON.stringify({ id: last, method, params, sessionId }));
    });

  /** `separate` is another device: nothing is shared with the other pages. */
  async function page(url = "about:blank", separate = false) {
    const { browserContextId } = separate ? await send("Target.createBrowserContext") : {};
    const { targetId } = await send("Target.createTarget", { url, browserContextId });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const cdp = (method, params) => send(method, params, sessionId);
    const errors = [];
    listeners.add(({ sessionId: from, method, params }) => {
      if (from !== sessionId) return;
      if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
      if (method === "Log.entryAdded" && params.entry.level === "error") errors.push(params.entry.text);
    });
    await Promise.all(["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"].map((method) => cdp(method)));
    const run = async (expression) => {
      const { result, exceptionDetails } = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };
    const until = async (expression, ms = 8000) => {
      for (const end = Date.now() + ms; Date.now() < end; await pause(50)) {
        const value = await run(expression).catch(() => undefined); // The page may be loading.
        if (value) return value;
      }
      throw new Error(`Timed out: ${expression}\n${await run("document.body.innerText").catch(() => "")}`);
    };
    const open = async (url) => {
      await cdp("Page.navigate", { url: "about:blank" });
      await cdp("Page.navigate", { url });
      await until("location.href !== 'about:blank' && document.readyState === 'complete' && !!document.querySelector('main')");
    };
    // A real mouse click, so that hidden or covered buttons fail the test.
    const click = async (selector) => {
      const point = await until(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e || document.readyState !== "complete") return; e.scrollIntoView({ block: "center" });
        const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, top = document.elementFromPoint(x, y);
        return r.width && (e === top || e.contains(top)) && { x, y }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
    };
    const authenticator = async (options = {}) => {
      await cdp("WebAuthn.enable", { enableUI: false });
      const { authenticatorId } = await cdp("WebAuthn.addVirtualAuthenticator", {
        options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, ...options },
      });
      return {
        verified: (isUserVerified) => cdp("WebAuthn.setUserVerified", { authenticatorId, isUserVerified }),
        stored: async () => (await cdp("WebAuthn.getCredentials", { authenticatorId })).credentials,
      };
    };
    const closed = async () => !(await send("Target.getTargets")).targetInfos.some((one) => one.targetId === targetId);
    return { cdp, closed, run, until, open, click, authenticator, errors, text: () => run("document.querySelector('main').innerText") };
  }

  async function close() {
    socket.close();
    const gone = new Promise((resolve) => child.on("exit", resolve));
    child.kill();
    await gone;
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  return { page, close };
}
