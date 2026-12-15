/**
 * The browser's own way of writing a file, with nothing stood in for except the picker.
 * A file in the browser's private storage takes the place of the one in OneDrive.
 */

import { BROWSERS, checkQuiet, launch, sleep } from "./lib/browser.mjs";
import { check, fail, finish } from "./lib/check.mjs";
import { sampleText } from "./lib/sample-data.mjs";

for (const name of BROWSERS) {
  console.log("==", name);
  const b = await launch(name);
  try {
    const p = await b.open(b.newtab);
    await p.ev(() => {
      window.f = async (n) =>
        (await navigator.storage.getDirectory()).getFileHandle(n, { create: true });
      window.text = async (n) => (await (await f(n)).getFile()).text();
      window.bar = () => document.querySelector("#status").textContent;
      window.showSaveFilePicker = async (o) => {
        window.asked = o;
        return f(o.suggestedName);
      };
      window.showOpenFilePicker = async () => [await f("other.json")];
      window.change = async (fn, ...a) => {
        const { mutate } = await import(chrome.runtime.getURL("newtab/sync.js")),
          s = await import(chrome.runtime.getURL("newtab/schema.js"));
        return mutate((d, now) => s[fn](d, ...a, now));
      };
    });
    const click = async (sel) => {
      const [x, y] = await p.ev((sel) => {
        const r = document.querySelector(sel).getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2];
      }, sel);
      for (const type of ["mousePressed", "mouseReleased"])
        await p.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      await sleep(700);
    };
    await p.ev(() => change("addItem", "space", { id: "local", name: "Local" }));
    await click("#new-file");
    const one = await p.ev(async () => ({
      t: JSON.parse(await text("tabhome-bookmarks.json")),
      bar: bar(),
      asked: asked.suggestedName,
      keys: Object.keys(await chrome.storage.local.get(null)).sort(),
    }));
    check(
      "New file: created from what this browser has",
      one.t.spaces.length === 1 &&
        one.t.spaces[0].name === "Local" &&
        one.asked === "tabhome-bookmarks.json" &&
        /synced/.test(one.bar),
      [one.bar, one.keys],
    );

    await p.ev(async () => {
      await change("addItem", "space", { id: "two", name: "Two" });
    });
    await sleep(2000);
    check(
      "a change is written about 1.5 s later",
      (await p.ev(async () => JSON.parse(await text("tabhome-bookmarks.json")).spaces.length)) ===
        2,
    );

    await p.ev(async (t) => {
      const w = await (await f("other.json")).createWritable();
      await w.write(t);
      await w.close();
      const { linkExistingFile } = await import(chrome.runtime.getURL("newtab/sync.js"));
      await linkExistingFile();
    }, sampleText);
    await sleep(300);
    const two = await p.ev(async () => ({
      t: JSON.parse(await text("other.json")),
      d: (await chrome.storage.local.get("data")).data,
      bar: bar(),
    }));
    check(
      "linking another library afterwards keeps both libraries, in page and file",
      two.t.spaces.length === 9 &&
        two.t.bookmarks.length === 288 &&
        two.d.spaces.length === 9 &&
        /^other.json · synced/.test(two.bar),
      two.bar,
    );

    const three = await p.ev(async () => {
      const real = FileSystemFileHandle.prototype.createWritable;
      FileSystemFileHandle.prototype.createWritable = async () => {
        throw new DOMException("The file is locked.", "NoModificationAllowedError");
      };
      const { push } = await import(chrome.runtime.getURL("newtab/sync.js"));
      await change("addItem", "space", { id: "three", name: "Three" });
      await push();
      await new Promise((r) => setTimeout(r, 200));
      const during = bar(),
        shown = document.querySelectorAll(".space-tab").length;
      FileSystemFileHandle.prototype.createWritable = real;
      await push();
      await new Promise((r) => setTimeout(r, 200));
      return { during, shown, after: bar(), n: JSON.parse(await text("other.json")).spaces.length };
    });
    check(
      "a failed write is reported, page keeps the change, the next try saves it",
      /locked/.test(three.during) &&
        three.shown === 10 &&
        /synced/.test(three.after) &&
        three.n === 10,
      three.during,
    );
    checkQuiet(name, [p]);
  } catch (e) {
    fail(e);
  }
  await b.close();
}

finish();
