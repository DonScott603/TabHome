/**
 * Saving a page from the toolbar button or the right-click menu while no TabHome page is
 * open, and where it ends up. Toolbar presses are real. The right-click menu can't be
 * opened from a test, so its click event is sent by hand.
 */

import { BROWSERS, checkQuiet, evaluate, launch, sleep, startSite } from "./lib/browser.mjs";
import { check, fail, finish } from "./lib/check.mjs";
import { sampleText, spaceNamed } from "./lib/sample-data.mjs";

const base = await startSite();

for (const name of BROWSERS) {
  console.log("==", name);
  const b = await launch(name);
  try {
    const tabhome = async () => {
      const p = await b.open(b.newtab);
      await p.send("Page.addScriptToEvaluateOnNewDocument", { source: `(${helpers})()` });
      await p.ev(helpers);
      return p;
    };
    let p = await tabhome();
    const id = await p.ev(() => chrome.runtime.id);
    await p.ev(async (t) => {
      const w = await (await f()).createWritable();
      await w.write(t);
      await w.close();
      window.showOpenFilePicker = async () => [await f()];
      const { linkExistingFile } = await import(chrome.runtime.getURL("newtab/sync.js"));
      await linkExistingFile();
      await chrome.storage.local.set({
        activeSpaceId: JSON.parse(t).spaces.find((s) => s.name === "Workshop").id,
      });
    }, sampleText);
    await sleep(400);
    await b.open(base + "/icon/article", { record: false });
    await b.open(base + "/plain/second", { record: false });
    const worker = async () => {
      for (let i = 0; i < 20; i++) {
        const { targetInfos } = await b.send("Target.getTargets");
        const t = targetInfos.find((x) => x.type === "service_worker" && x.url.includes(id));
        if (t) {
          const { sessionId } = await b.send("Target.attachToTarget", {
            targetId: t.targetId,
            flatten: true,
          });
          return {
            targetId: t.targetId,
            ev: (fn, ...a) =>
              Promise.race([
                evaluate(b.send, sessionId, fn, a),
                sleep(6000).then(() => {
                  throw new Error("worker gave no answer");
                }),
              ]),
          };
        }
        await sleep(200);
      }
      return null;
    };
    const tabId = (u) =>
      p.ev(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, u);
    const article = await tabId(base + "/icon/article");
    const closeTabHome = async () => {
      await b.send("Target.closeTarget", { targetId: p.targetId });
      await sleep(500);
      const { targetInfos } = await b.send("Target.getTargets");
      return targetInfos.filter(
        (t) => t.type === "page" && (t.url.includes(id) || /newtab/.test(t.url)),
      ).length;
    };
    check("no TabHome page is open", (await closeTabHome()) === 0);

    const press = async (url) => {
      const { targetInfos } = await b.send("Target.getTargets", { filter: [{ type: "tab" }] });
      const t = targetInfos.find((x) => x.url === url);
      await b.send("Target.activateTarget", {
        targetId: (await b.send("Target.getTargets")).targetInfos.find(
          (x) => x.type === "page" && x.url === url,
        ).targetId,
      });
      await sleep(400);
      await b.send("Extensions.triggerAction", { id, targetId: t.targetId });
      await sleep(600);
    }; // a real toolbar press
    await press(base + "/icon/article");
    let w = await worker();
    const s1 = await w.ev(
      async (t) => ({
        ...(await chrome.storage.local.get(["savedPages"])),
        n: (await chrome.storage.local.get("data")).data.bookmarks.length,
        badge: await chrome.action.getBadgeText({ tabId: t }),
        color: (await chrome.action.getBadgeBackgroundColor({ tabId: t })).slice(0, 3).join(),
        title: await chrome.action.getTitle({ tabId: t }),
      }),
      article,
    );
    check(
      "toolbar button: page waits in storage, bookmarks untouched, button shows a blue tick",
      s1.savedPages.length === 1 &&
        s1.savedPages[0].url === base + "/icon/article" &&
        s1.savedPages[0].title === "Page /icon/article" &&
        s1.n === 288 &&
        s1.badge === "✓" &&
        s1.color === "37,99,217",
      s1,
    );

    await sleep(2600);
    check(
      "the tick goes away",
      (await w.ev((t) => chrome.action.getBadgeText({ tabId: t }), article)) === "",
    );

    const menu = await w.ev(async () => {
      const e = await new Promise((r) =>
        chrome.contextMenus.update("save", {}, () =>
          r(chrome.runtime.lastError?.message ?? "exists"),
        ),
      );
      return e;
    });
    check("right-click item exists", menu === "exists", menu);

    await w.ev(async (u) => {
      const t = (await chrome.tabs.query({})).find((x) => x.url === u);
      chrome.contextMenus.onClicked.dispatch({ menuItemId: "save", pageUrl: t.url }, t);
      chrome.contextMenus.onClicked.dispatch(
        { menuItemId: "save", pageUrl: t.url, linkUrl: "https://www.example.com/linked?x=1#part" },
        t,
      );
      chrome.action.onClicked.dispatch({ id: t.id, url: "chrome://newtab/", title: "TabHome" });
    }, base + "/plain/second");
    await sleep(500);
    check(
      "right-click saves the page, or the link if on one; TabHome itself is ignored",
      JSON.stringify(
        await w.ev(async () =>
          (await chrome.storage.local.get("savedPages")).savedPages.map((x) => [x.url, x.title]),
        ),
      ) ===
        JSON.stringify([
          [base + "/icon/article", "Page /icon/article"],
          [base + "/plain/second", "Page /plain/second"],
          ["https://www.example.com/linked?x=1#part", "example.com/linked?x=1#part"],
        ]),
    );

    await b.open(base + "/plain/third", { record: false });
    await b.send("Target.closeTarget", { targetId: w.targetId }).catch(() => {});
    let gone = false;
    for (let n = 0; n < 45 && !gone; n++) {
      gone = !(await b.send("Target.getTargets")).targetInfos.some(
        (t) => t.type === "service_worker" && t.url.includes(id),
      );
      if (!gone) await sleep(1000);
    }
    await press(base + "/plain/third");
    w = await worker();
    check(
      "works after the browser has stopped the worker",
      (await w.ev(async () => (await chrome.storage.local.get("savedPages")).savedPages.length)) ===
        4 && gone,
      { workerWasStopped: gone },
    );

    p = await tabhome();
    await sleep(400);
    const want = [
      "Page /icon/article",
      "Page /plain/second",
      "example.com/linked?x=1#part",
      "Page /plain/third",
    ];
    const got = await p.ev(async () => ({
      box: box(),
      left: (await chrome.storage.local.get("savedPages")).savedPages ?? null,
    }));
    check(
      "opening a new tab shows them in an Inbox in the current space, once each",
      JSON.stringify(got.box) === JSON.stringify(want) && got.left === null,
      got,
    );

    await sleep(1900);
    const d = await p.ev(() => disk());
    const inbox = d.groups.find((g) => g.name === "Inbox");
    check(
      "and they reach the file",
      d.bookmarks.length === 292 &&
        d.bookmarks.filter((x) => x.groupId === inbox.id).length === 4 &&
        inbox.spaceId === spaceNamed("Workshop").id,
    );

    await p.screenshot(`save-button-${name}`);
    await b.open(base + "/plain/fourth", { record: false });
    await press(base + "/plain/fourth");
    await press(base + "/plain/fourth");
    await sleep(900);
    check(
      "saving twice while TabHome is open: shows up by itself, once",
      (await p.ev(() => box())).length === 5,
      await p.ev(() => box()),
    );

    // Another browser deleted the Inbox and this one doesn't know yet.
    await sleep(1800);
    await p.ev(async () => {
      const s = await import(chrome.runtime.getURL("newtab/schema.js"));
      const d = await disk();
      const now = new Date().toISOString();
      const after = s.merge(
        s.removeItem(d, "group", d.groups.find((g) => g.name === "Inbox").id, now),
        d,
        now,
      );
      const w = await (await f()).createWritable();
      await w.write(JSON.stringify(after));
      await w.close();
      await chrome.storage.local.set({
        savedPages: [{ url: "https://example.org/late", title: "late" }],
      });
      // This tab is in the background, where timers only fire once a second. The write
      // that follows a save (after 1.5 s) can come as late as 2.6 s.
      await wait(4000);
    });
    const e = await p.ev(async () => ({ box: box(), d: await disk() }));
    check(
      "Inbox deleted in another browser meanwhile: the page is kept, in a new Inbox",
      JSON.stringify(e.box) === '["late"]' &&
        e.d.bookmarks.some((x) => x.title === "late") &&
        e.d.groups.filter((g) => g.name === "Inbox").length === 1,
      e.box,
    );

    await p.ev(async () => {
      (await navigator.storage.getDirectory()).removeEntry("tabhome-bookmarks.json");
      await chrome.storage.local.set({
        savedPages: [{ url: "https://example.org/no-file", title: "no file" }],
      });
      await wait(600);
    });
    check(
      "file missing: still filed and shown",
      (await p.ev(() => box())).includes("no file") &&
        /Can't find/.test(await p.ev(() => document.querySelector("#status").textContent)),
    );
    checkQuiet(name, [p]);
    const ext = await b.open(b.newtab.replace("newtab/", "extensions/"), { record: false });
    await ext.ev(
      () =>
        new Promise((r) =>
          chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, r),
        ),
    );
    for (let i = 0; i < 2; i++) {
      await ext.ev(
        (id) => new Promise((r) => chrome.developerPrivate.reload(id, { failQuietly: true }, r)),
        id,
      );
      await sleep(1200);
    }
    const info = await ext.ev(
      (id) =>
        new Promise((r) =>
          chrome.developerPrivate.getExtensionInfo(id, (i) =>
            r({
              state: i.state,
              errors: [...i.manifestErrors, ...i.runtimeErrors].map((x) => x.message),
              perms: i.permissions.simplePermissions.map((x) => x.message),
            }),
          ),
        ),
      id,
    );
    check(
      "two reloads later: enabled, no errors or warnings on the card",
      info.state === "ENABLED" && !info.errors.length,
      info,
    );
  } catch (e) {
    fail(e);
  }
  await b.close();
}
/** Helpers added to every TabHome page. The file is one in the browser's private storage. */
function helpers() {
  window.f = async () =>
    (await navigator.storage.getDirectory()).getFileHandle("tabhome-bookmarks.json", {
      create: true,
    });
  window.disk = async () => JSON.parse(await (await (await f()).getFile()).text());
  window.wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  /** Titles in the Inbox folder on screen, or undefined if there is none. */
  window.box = () => {
    const e = [...document.querySelectorAll(".folder")].find(
      (x) => x.querySelector(".folder-name").textContent === "Inbox",
    );
    return e && [...e.querySelectorAll(".bookmark-title")].map((t) => t.textContent);
  };
}

finish();
