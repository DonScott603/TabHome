/**
 * Several browsers sharing one real bookmarks file on disk, as they do through OneDrive.
 *
 * A file picker and a permission prompt can't be operated from a test, so three things
 * are stood in for: the picker returns a file that was dropped on the page, the
 * permission answer comes from localStorage, and the disk write is done by the test.
 * Reading is the browser's own. file-writes.mjs covers the browser's own writing.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { launch, sleep } from "./browser.mjs";
import { WORK } from "./paths.mjs";
import { sampleText } from "./sample-data.mjs";

export * as schema from "../../newtab/schema.js";

const FOLDER = join(WORK, "shared");
mkdirSync(FOLDER, { recursive: true });

export const FILE = join(FOLDER, "tabhome-bookmarks.json");
export const WRONG_FILE = join(FOLDER, "package.json");
export const WRONG_TEXT = '{ "name": "something else" }';
writeFileSync(FILE, sampleText);
writeFileSync(WRONG_FILE, WRONG_TEXT);

export const readShared = () => JSON.parse(readFileSync(FILE, "utf8"));

/** Replaces a file in one step, as browsers do. Retries while another has it open. */
export function replaceFile(path, text) {
  writeFileSync(`${path}.tmp`, text);
  for (let attempt = 0; ; attempt++) {
    try {
      return renameSync(`${path}.tmp`, path);
    } catch (error) {
      if (attempt > 50) throw error;
    }
  }
}

let writes = 0;
export const writeCount = () => writes;

/** Runs in the page before its own scripts. Also adds the helpers the tests call there. */
function standIns() {
  if (!window.showOpenFilePicker) return;

  const permission = () => localStorage.testPerm ?? "granted";
  FileSystemHandle.prototype.queryPermission = async () => permission();
  FileSystemHandle.prototype.requestPermission = async () => {
    if (!navigator.userActivation.isActive) throw new Error("needs a gesture");
    if (localStorage.testAnswer) localStorage.testPerm = localStorage.testAnswer;
    return permission();
  };

  const waiting = new Map();
  let lastId = 0;
  window.diskDone = (id, error) => {
    const { resolve, reject } = waiting.get(id);
    if (error) reject(new DOMException(error, "InvalidStateError"));
    else resolve();
  };
  FileSystemFileHandle.prototype.createWritable = async function () {
    let text = "";
    return {
      write: async (value) => {
        text = value;
      },
      close: () =>
        new Promise((resolve, reject) => {
          const id = ++lastId;
          waiting.set(id, { resolve, reject });
          window.diskWrite(JSON.stringify({ id, name: this.name, text }));
        }),
    };
  };

  window.showOpenFilePicker = async () => {
    if (!window.dropped) throw new DOMException("The user aborted a request.", "AbortError");
    return [await window.dropped];
  };
  window.showSaveFilePicker = async () => window.dropped;

  const hasFile = (event) => event.dataTransfer.types.includes("Files");
  addEventListener("dragover", (event) => {
    if (hasFile(event)) event.preventDefault();
  });
  addEventListener("drop", (event) => {
    if (!hasFile(event)) return;
    event.preventDefault();
    window.dropped = event.dataTransfer.items[0].getAsFileSystemHandle();
  });

  window.wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  window.stored = async () => (await chrome.storage.local.get("data")).data;
  window.titles = () => [...document.querySelectorAll(".bookmark-title")].map((e) => e.textContent);
  window.bar = () => ({
    text: document.querySelector("#status").textContent,
    dot: document.querySelector("#status").dataset.dot,
    buttons: [...document.querySelectorAll(".status-bar button:not(#density)")]
      .filter((button) => button.checkVisibility())
      .map((button) => button.textContent),
  });
  /** Calls a schema.js function on the stored bookmarks, the way the panes do. */
  window.change = async (fn, ...args) => {
    const { mutate } = await import(chrome.runtime.getURL("newtab/sync.js"));
    const schema = await import(chrome.runtime.getURL("newtab/schema.js"));
    return mutate((data, now) => schema[fn](data, ...args, now));
  };
}

export async function start(name, options) {
  const browser = await launch(name, options);
  const pages = [];

  async function openTabHome() {
    const page = await browser.open(browser.newtab);
    pages.push(page);

    await page.send("Runtime.addBinding", { name: "diskWrite" });
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `(${standIns})()` });
    browser.listeners.push(({ method, sessionId, params }) => {
      if (method !== "Runtime.bindingCalled" || sessionId !== page.sessionId) return;
      const { id, name, text } = JSON.parse(params.payload);
      writes++;
      let error = "";
      try {
        replaceFile(join(FOLDER, name), text);
      } catch (e) {
        error = e.message;
      }
      const expression = `diskDone(${id}, ${JSON.stringify(error)})`;
      page.send("Runtime.evaluate", { expression });
    });

    page.reload = async () => {
      await page.send("Page.reload");
      await sleep(900);
    };
    await page.reload();

    /** Sets what the file picker will return; null means the user cancels it. */
    page.pick = async (path) => {
      await page.ev(() => {
        window.dropped = null;
      });
      if (!path) return;
      const data = { items: [], files: [path], dragOperationsMask: 1 };
      for (const type of ["dragEnter", "dragOver", "drop"]) {
        await page.send("Input.dispatchDragEvent", { type, x: 900, y: 500, data });
      }
      await sleep(150);
    };

    page.click = async (selector) => {
      const [x, y] = await page.ev((selector) => {
        const box = document.querySelector(selector).getBoundingClientRect();
        if (!box.width) throw new Error(`hidden: ${selector}`);
        return [box.x + box.width / 2, box.y + box.height / 2];
      }, selector);
      for (const [type, clickCount] of [
        ["mouseMoved", 0],
        ["mousePressed", 1],
        ["mouseReleased", 1],
      ]) {
        const button = clickCount ? "left" : "none";
        await page.send("Input.dispatchMouseEvent", { type, x, y, button, clickCount });
      }
      await sleep(500);
    };

    page.bar = () => page.ev(() => bar());
    page.stored = () => page.ev(() => stored());
    page.change = (...args) => page.ev((...args) => change(...args), ...args);

    /** Milliseconds until `fn` is true in the page, or false if that takes over `ms`. */
    page.until = (fn, ms) =>
      page.ev(
        `async (ms) => {
          const start = performance.now();
          while (performance.now() - start < ms) {
            if (await (${fn})()) return Math.round(performance.now() - start);
            await wait(20);
          }
          return false;
        }`,
        ms,
      );
    return page;
  }

  /** Leaves the page for another tab and comes back, the way a person would. */
  let elsewhere;
  async function comeBack(page) {
    elsewhere ??= (await browser.send("Target.createTarget", { url: "about:blank" })).targetId;
    await browser.send("Target.activateTarget", { targetId: elsewhere });
    await sleep(250);
    await browser.send("Target.activateTarget", { targetId: page.targetId });
  }

  return { name, browser, openTabHome, pages, comeBack };
}
