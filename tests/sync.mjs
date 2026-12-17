/**
 * Three browsers and one file: linking, staying in step, losing permission, and the file
 * going missing or being damaged. Ends with all three changing it at once.
 */

import { readFileSync, statSync, unlinkSync, existsSync } from "node:fs";

import { checkQuiet, LABEL, sleep } from "./lib/browser.mjs";
import { check, fail, finish } from "./lib/check.mjs";
import { sample, spaceNamed } from "./lib/sample-data.mjs";
import {
  FILE,
  readShared,
  replaceFile,
  schema as S,
  start,
  writeCount,
  WRONG_FILE,
  WRONG_TEXT,
} from "./lib/shared-file.mjs";

const workshop = spaceNamed("Workshop").id;
const gid = sample.groups.find((g) => g.spaceId === workshop).id;
const mark = (id) => ({ id, url: "https://example.com/" + id, title: id, groupId: gid });

const noFlag = await start("brave", { fileAccess: false });
const nf = await noFlag.openTabHome();
check(
  "Brave without the flag: says which flag, amber dot, offers nothing that can't work",
  JSON.stringify(
    await nf.ev(() => ({
      text: document.querySelector("#status").textContent,
      dot: document.querySelector("#status").dataset.dot,
      n: document.querySelectorAll(".status-bar button:not([hidden])").length,
      settings: document.querySelectorAll("#file-setting button:not([hidden])").length,
    })),
  ) ===
    JSON.stringify({
      text: "File access is disabled in this browser — enable brave://flags/#file-system-access-api and restart.",
      dot: "attention",
      n: 0,
      settings: 0,
    }),
);

await noFlag.browser.close();

const [C, E, B] = await Promise.all([start("chrome"), start("edge"), start("brave")]);
const all = [C, E, B];
for (const x of all) {
  // The keeper is never reloaded, which keeps the dropped file's read access alive.
  x.keeper = await x.openTabHome();
  x.p = await x.openTabHome();
}
// Capital letters are the browsers, small ones a TabHome page in each; v is Brave's.
const [c, e, v] = all.map((x) => x.p);
try {
  console.log("-- linking");
  const b0 = await c.bar();
  check(
    "unlinked: says so, amber dot, offers Link file and New file",
    b0.text === "Not linked to a file — bookmarks live in this browser only." &&
      b0.dot === "attention" &&
      b0.buttons.join() === "Link file,New file",
    b0,
  );

  await c.pick(null);
  await c.click("#link-file");
  check("cancelling the picker changes nothing", (await c.bar()).text === b0.text);

  await c.pick(WRONG_FILE);
  await c.click("#link-file");
  const w = await c.bar();
  check(
    "a file that isn't ours is refused and untouched",
    /^Couldn't link that file/.test(w.text) &&
      w.dot === "error" &&
      w.buttons.length === 2 &&
      readFileSync(WRONG_FILE, "utf8") === WRONG_TEXT &&
      !(await c.ev(async () => (await chrome.storage.local.get("fileLinked")).fileLinked)),
    w.text,
  );

  const c2 = C.keeper;
  for (const x of all) await x.keeper.pick(FILE);
  for (const x of all) {
    await x.p.ev((s) => chrome.storage.local.set({ activeSpaceId: s }), workshop);
    await x.p.pick(FILE);
    await x.p.click("#link-file");
    await sleep(400);
    await x.p.reload();
    const bar = await x.p.bar(),
      d = await x.p.stored();
    check(
      `${x.name}: linking shows all 288 bookmarks`,
      d.bookmarks.length === 288 &&
        d.groups.length === 31 &&
        d.spaces.length === 7 &&
        (await x.p.ev(() => titles().length)) === 96 &&
        new RegExp(`^tabhome-bookmarks\\.json · synced \\d\\d:\\d\\d · ${LABEL[x.name]}$`).test(
          bar.text,
        ) &&
        bar.dot === "ok" &&
        !bar.buttons.length,
      bar.text,
    );
  }
  check(
    "another open page in the same browser noticed the link",
    /synced/.test((await c2.bar()).text),
  );

  const [dc, de, dv] = await Promise.all(all.map((x) => x.p.stored()));
  check(
    "identical library in all three, matching the file it started from",
    S.sameData(dc, de) &&
      S.sameData(de, dv) &&
      S.sameData(dc, readShared()) &&
      S.sameData(S.merge(sample, dc, dc.updatedAt), dc),
  );

  console.log("-- quiet when nothing changed");
  const t0 = statSync(FILE).mtimeMs,
    w0 = writeCount();
  await c.ev(() => {
    window.dataChanges = 0;
    chrome.storage.onChanged.addListener((ch) => {
      if (ch.data) window.dataChanges++;
    });
  });
  for (let i = 0; i < 2; i++) await Promise.all([e.reload(), v.reload(), C.comeBack(c)]);
  await sleep(2600);
  check(
    "reloads and focus pulls write neither the file nor stored data",
    writeCount() === w0 &&
      statSync(FILE).mtimeMs === t0 &&
      (await c.ev(() => window.dataChanges)) === 0,
    { fileWritesWhileLinking: w0 },
  );

  console.log("-- the three-browser dance");
  await e.change("addItem", "bookmark", mark("from-edge"));
  let t = Date.now();
  while (!readShared().bookmarks.some((x) => x.id === "from-edge") && Date.now() - t < 5000)
    await sleep(20);
  check("Edge add reaches the file", Date.now() - t < 2500, { ms: Date.now() - t });
  check("Chrome hasn't seen it yet (stale)", !(await c.ev(() => titles())).includes("from-edge"));

  await C.comeBack(c);
  const seen = await c.until(() => titles().includes("from-edge"), 5000);
  check("coming back to Chrome shows it", seen !== false, { ms: seen });

  await B.comeBack(v);
  await v.until(() => titles().includes("from-edge"), 5000);
  await v.ev(() =>
    [...document.querySelectorAll(".bookmark-row")]
      .find((r) => r.querySelector(".bookmark-title").textContent === "from-edge")
      .querySelector('[aria-label="Delete"]')
      .click(),
  );
  await sleep(2200);
  check(
    "Brave delete reaches the file with a tombstone",
    !readShared().bookmarks.some((x) => x.id === "from-edge") &&
      readShared().tombstones.some((x) => x.id === "from-edge"),
  );

  for (let i = 0; i < 2; i++) {
    await Promise.all([C.comeBack(c), E.comeBack(e)]);
    await sleep(2500);
  }
  await Promise.all(all.map((x) => x.p.reload()));
  check(
    "gone from the other two, and stays gone",
    (await Promise.all(all.map((x) => x.p.stored()))).every(
      (d) => !d.bookmarks.some((x) => x.id === "from-edge"),
    ) && !readShared().bookmarks.some((x) => x.id === "from-edge"),
  );

  await e.change("addItem", "bookmark", mark("edge-2"));
  await sleep(2200);
  const stale = !(await c.stored()).bookmarks.some((x) => x.id === "edge-2");
  await c.change("addItem", "bookmark", mark("chrome-2"));
  await sleep(2200);
  check(
    "a save from a stale Chrome page keeps Edge's addition",
    stale && ["edge-2", "chrome-2"].every((id) => readShared().bookmarks.some((x) => x.id === id)),
  );

  const other = spaceNamed("Astronomy").id,
    og = sample.groups.find((g) => g.spaceId === other).id;
  await Promise.all([
    c.change("removeItem", "space", other),
    e.change("addItem", "bookmark", { ...mark("orphan"), groupId: og }),
  ]);
  await sleep(2500);
  for (const x of all) {
    await x.p.reload();
    await sleep(300);
  }
  const after = readShared(),
    gs = new Set(after.groups.map((g) => g.id));
  check(
    "space deleted in Chrome while Edge adds inside it: no orphans anywhere",
    after.spaces.length === 6 &&
      after.bookmarks.every((b) => gs.has(b.groupId)) &&
      (await Promise.all(all.map((x) => x.p.stored()))).every(
        (d) =>
          d.spaces.length === 6 &&
          d.bookmarks.every((b) => d.groups.some((g) => g.id === b.groupId)),
      ),
  );

  await c.change("addItem", "bookmark", mark("closed-early"));
  await c.reload();
  await sleep(400);
  check(
    "page gone before its push: the next page load pushes it",
    readShared().bookmarks.some((x) => x.id === "closed-early"),
  );

  console.log("-- permission");
  await c.ev(() => {
    localStorage.testPerm = "prompt";
    localStorage.testAnswer = "prompt";
  });
  await C.comeBack(c);
  await sleep(2600);
  const r1 = await c.bar();
  check(
    "permission lost while open: amber dot, Reconnect appears",
    r1.buttons.join() === "Reconnect file" &&
      r1.dot === "attention" &&
      /^tabhome-bookmarks.json is disconnected/.test(r1.text),
    r1.text,
  );

  await c.reload();
  check(
    "same after a reload, with no prompt at boot",
    (await c.bar()).buttons.join() === "Reconnect file",
  );

  await c.change("addItem", "bookmark", mark("offline"));
  await sleep(1900);
  check(
    "edits still work, and stay out of the file",
    (await c.ev(() => titles())).includes("offline") &&
      !readShared().bookmarks.some((x) => x.id === "offline"),
  );

  await c.click("#reconnect-file");
  check(
    "declining is reported, button stays",
    /didn't give permission/.test((await c.bar()).text) &&
      (await c.bar()).dot === "error" &&
      (await c.bar()).buttons.join() === "Reconnect file",
    (await c.bar()).text,
  );

  await c.ev(() => {
    localStorage.testAnswer = "granted";
  });
  await c.click("#reconnect-file");
  await c.reload();
  check(
    "reconnecting syncs what was saved meanwhile",
    readShared().bookmarks.some((x) => x.id === "offline") &&
      /synced/.test((await c.bar()).text) &&
      !(await c.bar()).buttons.length,
  );

  console.log("-- missing, damaged, empty");
  const good = readFileSync(FILE, "utf8");
  unlinkSync(FILE);
  await c.reload();
  const m1 = await c.bar();
  check(
    "file missing: reported, red dot, with a way out",
    /^Can't find tabhome-bookmarks.json/.test(m1.text) &&
      m1.dot === "error" &&
      m1.buttons.join() === "Link file,New file",
    m1.text,
  );

  await c.change("addItem", "bookmark", mark("no-file"));
  await sleep(1900);
  check(
    "page still works; a deleted file isn't brought back",
    (await c.ev(() => titles())).includes("no-file") && !existsSync(FILE),
  );

  replaceFile(FILE, good);
  await C.comeBack(c);
  await sleep(2600);
  check(
    "file back: syncs again by itself",
    readShared().bookmarks.some((x) => x.id === "no-file") && /synced/.test((await c.bar()).text),
  );

  const broken = readFileSync(FILE, "utf8").slice(0, 9000);
  replaceFile(FILE, broken);
  await c.reload();
  await c.change("addItem", "bookmark", mark("while-damaged"));
  await sleep(1900);
  const m2 = await c.bar();
  check(
    "damaged file: reported, left byte for byte, raw text kept, page works",
    /^Couldn't sync tabhome-bookmarks.json: it is damaged/.test(m2.text) &&
      m2.dot === "error" &&
      m2.buttons.length === 2 &&
      readFileSync(FILE, "utf8") === broken &&
      (await c.ev(async () => (await chrome.storage.local.get("lastError")).lastError)).endsWith(
        broken,
      ) &&
      (await c.ev(() => titles())).includes("while-damaged") &&
      (await c.ev(() => document.querySelector(".status-bar").getBoundingClientRect().height)) ===
        26,
    m2.text,
  );

  await c.screenshot("sync-damaged-file");
  replaceFile(FILE, "");
  await c.reload();
  await sleep(500);
  check(
    "empty file: refilled from this browser",
    readShared().bookmarks.some((x) => x.id === "while-damaged") &&
      readShared().spaces.length === 6 &&
      (await c.ev(async () => (await chrome.storage.local.get("lastError")).lastError)) === null,
  );

  for (const x of all) {
    await x.p.reload();
    await sleep(400);
  }

  console.log("-- all three at once");
  const hammer = (tag, ids) =>
    `async () => { const s = await import(chrome.runtime.getURL("newtab/sync.js")), m = await import(chrome.runtime.getURL("newtab/schema.js")); let errors = []; chrome.storage.onChanged.addListener((ch) => { if (ch.lastError?.newValue) errors.push(ch.lastError.newValue.split("\\n")[0]); }); for (let i = 0; i < 25; i++) { await s.mutate((d, now) => m.addItem(d, "bookmark", { id: "${tag}" + i, url: "https://e/${tag}" + i, title: "${tag}" + i, groupId: "${gid}" }, now)); if (i < 5) await s.mutate((d, now) => m.removeItem(d, "bookmark", ${JSON.stringify(ids)}[i], now)); await (i % 2 ? s.push() : s.pull()); await wait(Math.random() * 30); } return errors; }`;
  const victims = readShared()
      .bookmarks.filter((x) => x.groupId !== gid)
      .slice(0, 15)
      .map((x) => x.id),
    n0 = readShared().bookmarks.length;
  const errs = await Promise.all(
    all.map((x, i) => x.p.ev(hammer(x.name, victims.slice(i * 5, i * 5 + 5)))),
  );
  console.log(
    "      errors along the way:",
    JSON.stringify(Object.fromEntries(all.map((x, i) => [x.name, errs[i].length]))),
    [...new Set(errs.flat())].slice(0, 3),
  );
  await sleep(2000);
  for (let i = 0; i < 2; i++)
    for (const x of all) {
      await x.p.reload();
      await sleep(300);
    }
  const fin = readShared(),
    ds = await Promise.all(all.map((x) => x.p.stored()));
  check(
    "75 adds and 15 deletes from three browsers at once: none lost, none back, all equal",
    fin.bookmarks.length === n0 + 60 &&
      all.every((x) =>
        Array.from({ length: 25 }, (_, i) => x.name + i).every((id) =>
          fin.bookmarks.some((b) => b.id === id),
        ),
      ) &&
      victims.every((id) => !fin.bookmarks.some((b) => b.id === id)) &&
      ds.every((d) => S.sameData(d, fin)),
    { got: fin.bookmarks.length, want: n0 + 60 },
  );
  check(
    "no error left showing afterwards",
    (await Promise.all(all.map((x) => x.p.bar()))).every(
      (b) => /synced/.test(b.text) && b.dot === "ok",
    ),
  );

  await c.screenshot("sync-linked");

  for (const x of all) checkQuiet(x.name, x.pages);
} catch (e) {
  fail(e);
}
await Promise.all(all.map((x) => x.browser.close()));

finish();
