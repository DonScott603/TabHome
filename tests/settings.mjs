/**
 * The settings panel: opening and closing it, the view, and linking, changing and
 * reconnecting the file. Mostly by keyboard, because that is the harder way through it.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { BROWSERS, checkQuiet, sleep } from "./lib/browser.mjs";
import { check, fail, finish } from "./lib/check.mjs";
import { sample, spaceNamed } from "./lib/sample-data.mjs";
import { FILE, readShared, start, WRONG_FILE, WRONG_TEXT } from "./lib/shared-file.mjs";

const KEYS = { Tab: 9, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowRight: 39, ArrowDown: 40, "/": 191 };
const NOW = "2026-01-01T00:00:00.000Z";
const groupId = sample.groups.find((g) => g.spaceId === spaceNamed("Workshop").id).id;

for (const name of BROWSERS) {
  console.log("==", name);
  const x = await start(name);
  try {
    // The keeper is never reloaded, which keeps the dropped files' read access alive.
    const keeper = await x.openTabHome();
    const p = await x.openTabHome();

    const key = async (k) => {
      const common = { key: k, code: k === "/" ? "Slash" : k, windowsVirtualKeyCode: KEYS[k] };
      const text = k === "Enter" ? "\r" : k.length === 1 ? k : undefined;
      await p.send("Input.dispatchKeyEvent", { type: "keyDown", ...common, text });
      await p.send("Input.dispatchKeyEvent", { type: "keyUp", ...common });
      await sleep(150);
    };
    const look = () =>
      p.ev(() => {
        const panel = document.querySelector("#settings");
        const at = document.activeElement;
        return {
          open: panel.matches(":popover-open"),
          at: at.id || at.value || at.textContent,
          ring: at.matches(":focus-visible") && getComputedStyle(at).outlineStyle === "solid",
          compact: document.body.classList.contains("compact"),
          file: panel.querySelector(".linked-file").textContent,
          buttons: [...panel.querySelectorAll("button")].filter((b) => b.checkVisibility()).map((b) => b.textContent),
        };
      });

    console.log("-- opening, and the view");
    await p.ev(() => document.querySelector("#new-space").focus());
    await key("Tab");
    const gear = await look();
    await key("Enter");
    const opened = await look();
    check(
      "Tab reaches the gear, Enter opens the panel on the chosen view",
      gear.at === "open-settings" && gear.ring && opened.open && opened.at === "roomy" && opened.ring,
      [gear, opened],
    );
    check(
      "no file linked: says so and offers Link file",
      /^Not linked to a file/.test(opened.file) && opened.buttons.join() === "Link file",
      opened,
    );

    await key("ArrowRight");
    const compact = await look();
    check(
      "an arrow key changes the view, and the panel stays open",
      compact.open &&
        compact.compact &&
        compact.at === "compact" &&
        (await p.ev(async () => (await chrome.storage.local.get("compact")).compact)) === true,
      compact,
    );
    await key("ArrowLeft");
    check("and back", !(await look()).compact);

    await key("Escape");
    const shut = await look();
    check("Escape closes it, back on the gear", !shut.open && shut.at === "open-settings" && shut.ring, shut);

    await key("/");
    await p.send("Input.insertText", { text: "paint" });
    await p.click("#open-settings");
    const byMouse = await look();
    await key("Escape");
    check(
      "opened by mouse: no focus ring; Escape closes it and leaves the search alone",
      byMouse.open && !byMouse.ring && !(await look()).open && (await p.ev(() => document.querySelector("#filter").value)) === "paint",
      byMouse,
    );
    await key("Escape");

    await p.click("#open-settings");
    const once = (await look()).open;
    await p.click("#open-settings");
    const twice = (await look()).open;
    await p.click("#open-settings");
    await p.click("#status");
    check("a second click on the gear closes it, and so does one elsewhere", once && !twice && !(await look()).open);

    console.log("-- the linked file");
    const openAt = async (selector) => {
      await p.ev((selector) => {
        if (!document.querySelector("#settings").matches(":popover-open")) document.querySelector("#open-settings").click();
        document.querySelector(selector).focus();
      }, selector);
    };
    const press = async () => {
      await key("Enter");
      await sleep(700);
    };

    for (const page of [p, keeper]) await page.pick(FILE);
    await openAt("#settings input:checked");
    await key("Tab");
    await press();
    const linked = await look();
    check(
      "Link file, by keyboard: names the file, and the focus stays",
      /^tabhome-bookmarks\.json · synced/.test(linked.file) &&
        linked.buttons.join() === "Change file,Reconnect file" &&
        linked.open &&
        linked.at === "Change file" &&
        (await p.stored()).bookmarks.length >= 288,
      linked,
    );

    await p.pick(null);
    await openAt(".change-file");
    await press();
    check("cancelling the picker keeps the file", (await look()).file === linked.file);

    await p.pick(WRONG_FILE);
    await openAt(".change-file");
    await press();
    const wrong = await p.bar();
    check(
      "a file that isn't ours is refused, and the old one stays linked",
      /^Couldn't link that file/.test(wrong.text) &&
        (await look()).file === linked.file &&
        readFileSync(WRONG_FILE, "utf8") === WRONG_TEXT,
      wrong.text,
    );

    await p.ev(() => {
      localStorage.testPerm = "prompt";
      localStorage.testAnswer = "granted";
    });
    const bookmark = { id: `away-${name}`, url: "https://example.com/away", title: "away", groupId };
    await p.change("addItem", "bookmark", bookmark);
    await sleep(2000);
    const lost = await look();
    await openAt(".reconnect-file");
    await press();
    const back = await look();
    check(
      "permission lost: says so; Reconnect file asks again and syncs",
      /is disconnected/.test(lost.file) &&
        /synced/.test(back.file) &&
        readShared().bookmarks.some((b) => b.id === bookmark.id),
      [lost.file, back.file],
    );

    const otherName = `other-${name}.json`;
    const other = join(dirname(FILE), otherName);
    const space = { id: `space-${name}`, name: "From the other file", order: 0, createdAt: NOW, updatedAt: NOW };
    const contents = { ...sample, spaces: [space], groups: [], bookmarks: [], tombstones: [] };
    writeFileSync(other, JSON.stringify(contents));
    const before = readFileSync(FILE, "utf8");
    for (const page of [p, keeper]) await page.pick(other);
    await openAt(".change-file");
    await press();
    const changed = await look();
    const inOther = JSON.parse(readFileSync(other, "utf8"));
    check(
      "Change file: names the new file, which now holds both libraries; the old one is untouched",
      changed.file.startsWith(`${otherName} · synced`) &&
        inOther.spaces.some((s) => s.id === space.id) &&
        inOther.bookmarks.length === (await p.stored()).bookmarks.length &&
        inOther.bookmarks.length >= 288 &&
        readFileSync(FILE, "utf8") === before,
      [changed.file, inOther.spaces.length, inOther.bookmarks.length],
    );
    await openAt(".change-file");
    await p.screenshot(`settings-${name}`);
    await p.reload();
    check("still linked to it after a reload", (await p.bar()).text.startsWith(`${otherName} · synced`));

    checkQuiet(name, x.pages);
  } catch (error) {
    fail(error);
  }
  await x.browser.close();
}

finish();
