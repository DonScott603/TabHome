/**
 * Starts a real browser with a throwaway profile and TabHome loaded, and drives it
 * through the DevTools protocol. Nothing here touches your own browser profiles.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { check } from "./check.mjs";
import { browserPath, EXTENSION, PROFILES, SCREENSHOTS } from "./paths.mjs";

export const BROWSERS = ["chrome", "edge", "brave"];
export const LABEL = { chrome: "Chrome", edge: "Edge", brave: "Brave" };

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A local website. Pages under /icon/ have a favicon; all others have none. */
export async function startSite() {
  const icon = readFileSync(join(EXTENSION, "icons", "icon16.png"));
  const server = createServer(({ url }, response) => {
    if (url.startsWith("/fav.png")) {
      response.writeHead(200, { "content-type": "image/png" });
      return response.end(icon);
    }
    if (url === "/favicon.ico") {
      response.writeHead(404);
      return response.end();
    }
    const link = url.startsWith("/icon") ? '<link rel="icon" href="/fav.png">' : "";
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`<!DOCTYPE html><title>Page ${url}</title>${link}<p>${url}`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

/**
 * @param {"chrome" | "edge" | "brave"} name
 * @param {{ fileAccess?: boolean }} [options] Brave has file access switched off, as it
 *   is when newly installed, unless `fileAccess` is true. No effect on the others.
 */
export async function launch(name, { fileAccess = true } = {}) {
  const profile = mkdtempSync(join(PROFILES, `${name}-`));
  const flags = [
    "--headless=new",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-sync",
    "--window-size=1440,900",
  ];
  if (name === "brave" && fileAccess) flags.push("--enable-features=FileSystemAccessAPI");
  if (name === "brave") {
    // Or it asks before closing a window with several tabs, and no one is there to answer.
    mkdirSync(join(profile, "Default"));
    const preferences = { brave: { enable_window_closing_confirm: false } };
    writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify(preferences));
  }

  const connect = name === "chrome" ? connectByPipe : connectByPort;
  const events = [];
  const listeners = [];
  const waiting = new Map();
  let lastId = 0;

  const { write, process: browser } = await connect(name, profile, flags, (text) => {
    const message = JSON.parse(text);
    if (!message.id) {
      events.push(message);
      for (const listener of listeners) listener(message);
      return;
    }
    const { resolve, reject, method } = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) reject(new Error(`${method}: ${message.error.message}`));
    else resolve(message.result);
  });

  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++lastId;
      waiting.set(id, { resolve, reject, method });
      write(JSON.stringify({ id, method, params, sessionId }));
    });

  if (name === "chrome") await send("Extensions.loadUnpacked", { path: EXTENSION });

  /**
   * Opens a tab. `record` also notes its console output and requests, which needs a
   * reload so that nothing from the start of the page is missed.
   */
  async function open(url, { record = true } = {}) {
    const { targetId } = await send("Target.createTarget", { url });
    await sleep(1500);
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const page = {
      targetId,
      sessionId,
      send: (method, params) => send(method, params, sessionId),
      ev: (fn, ...args) => evaluate(send, sessionId, fn, args),
      events: () => events.filter((event) => event.sessionId === sessionId),
      screenshot: async (file) => {
        const { data } = await send("Page.captureScreenshot", {}, sessionId);
        writeFileSync(join(SCREENSHOTS, `${file}.png`), Buffer.from(data, "base64"));
      },
    };
    if (record) {
      for (const domain of ["Page", "Runtime", "Log", "Network"])
        await page.send(`${domain}.enable`);
      await page.send("Page.reload");
      await sleep(1200);
    }
    return page;
  }

  async function close() {
    await send("Browser.close").catch(() => {});
    await sleep(500);
    browser.kill();
  }

  const newtab = name === "edge" ? "edge://newtab/" : "chrome://newtab/";
  return { name, send, open, close, listeners, newtab };
}

/**
 * Runs `fn` in a page, or a worker, and returns its result. `fn` is sent as text, so it
 * can use its arguments and the page's globals but nothing from the test around it.
 */
export async function evaluate(send, sessionId, fn, args = []) {
  const expression = `(${fn})(${args.map((arg) => JSON.stringify(arg)).join(",")})`;
  const { result, exceptionDetails } = await send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
  );
  if (exceptionDetails) {
    throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  }
  return result.value;
}

/** TabHome must never talk to the network, and nothing should end up in the console. */
export function checkQuiet(label, pages) {
  const events = pages.flatMap((page) => page.events());
  const outside = events
    .filter(({ method }) => method === "Network.requestWillBeSent")
    .map(({ params }) => params.request.url)
    .filter((url) => !/^(blob:)?chrome-extension:/.test(url));
  const noise = events
    .filter(({ method }) => /consoleAPICalled|exceptionThrown|entryAdded/.test(method))
    .map(({ params }) => JSON.stringify(params).slice(0, 300));
  check(`${label}: no outside requests`, !outside.length, outside.slice(0, 3));
  check(`${label}: clean console`, !noise.length, noise.slice(0, 2));
}

/** Chrome only lets a pipe, not a port, load an extension. */
async function connectByPipe(name, profile, flags, onMessage) {
  const browser = spawn(
    browserPath(name),
    [...flags, "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "about:blank"],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  const [, , , input, output] = browser.stdio;
  let buffer = "";
  output.setEncoding("utf8");
  output.on("data", (chunk) => {
    const messages = (buffer + chunk).split("\0");
    buffer = messages.pop();
    messages.forEach(onMessage);
  });
  return { process: browser, write: (text) => input.write(`${text}\0`) };
}

/** Edge and Brave still load an extension from the command line. */
async function connectByPort(name, profile, flags, onMessage) {
  const browser = spawn(
    browserPath(name),
    [
      ...flags,
      "--remote-debugging-port=0",
      `--load-extension=${EXTENSION}`,
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 40 && !existsSync(portFile); i++) await sleep(500);
  if (!existsSync(portFile)) throw new Error(`${name} didn't start`);
  await sleep(500);
  const [port, path] = readFileSync(portFile, "utf8").split("\n");
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path.trim()}`);
  socket.onmessage = ({ data }) => onMessage(data);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error(`Couldn't connect to ${name}`));
  });
  return { process: browser, write: (text) => socket.send(text) };
}
