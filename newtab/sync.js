/**
 * @file sync.js: owns the stored bookmarks data and reconciles it with the linked file.
 *
 * Contract
 * - `mutate()` is the only way the UI changes `data`. Every write to `data`, including
 *   the ones `pull()` makes, happens under one lock shared by all of this browser's
 *   TabHome pages, so two open pages can't overwrite each other's changes.
 * - The file is touched through two operations only:
 *   - `pull()`: read file, merge with storage, write storage; if the merge differs from
 *     what the file held, follow with the steps of `push()`.
 *   - `push()`: read the file again, merge with storage, write the file, then bring
 *     storage in line with it. The re-read right before writing is what stops one browser
 *     clobbering another. Never skip it.
 *   Neither writes when there is nothing to change.
 * - Each pull ends by filing the pages saved with the toolbar button (saved-pages.js).
 *   That has to come after reading the file, and happens even if the file can't be read.
 * - Triggers: pull on page load and on returning to the page (debounced about 2 s); push
 *   after a local mutation (debounced about 1.5 s).
 * - Operations are serialized across this browser's pages, so a pull and a push never
 *   interleave. Other browsers can't share that lock. If two write at the same instant
 *   the later one wins, and the loser's changes, still in its own storage, go back into
 *   the file on its next pull.
 * - Failures are recorded in `lastError` and never thrown at the UI, which keeps working
 *   from storage. With no linked file, both operations do nothing.
 * - No DOM. Merge rules live in schema.js; file access lives in file-store.js.
 *
 * Spec: docs/build-plan.md §4.
 */

import * as fileStore from "./file-store.js";
import { addToInbox, takePages } from "./saved-pages.js";
import { combine, emptyData, merge, sameData } from "./schema.js";
import { debounce } from "./util.js";

const DATA_LOCK = "tabhome-data";
const FILE_LOCK = "tabhome-file"; // when both are needed, this one is taken first

const PULL_DELAY_MS = 2000;
const PUSH_DELAY_MS = 1500;

const timestamp = () => new Date().toISOString();

/* Stored data */

/** The stored spaces, folders and bookmarks; empty until something is saved. */
export async function loadData() {
  const { data } = await chrome.storage.local.get("data");
  return data ?? emptyData();
}

/**
 * Applies one change to the stored data, and has it pushed to the file shortly after.
 *
 * @param {(data: object, now: string) => object} change returns the new data; throwing
 *   leaves storage untouched
 */
export async function mutate(change) {
  await navigator.locks.request(DATA_LOCK, async () => {
    const now = timestamp();
    const data = change(await loadData(), now);
    await chrome.storage.local.set({ data: { ...data, updatedAt: now } });
  });
  pushSoon();
}

/* File sync */

export async function pull() {
  await withLinkedFile(async (file) => {
    const inFile = await fileStore.readFile(file);
    const stored = await takeIntoStorage(inFile);
    if (!sameData(merge(inFile, stored, timestamp()), inFile)) await updateFile(file);
  });
  await takePages(async (pages) => {
    const { activeSpaceId } = await chrome.storage.local.get("activeSpaceId");
    await mutate((data, now) => addToInbox(data, pages, activeSpaceId, now));
  });
}

export function push() {
  return withLinkedFile(updateFile);
}

export const pullSoon = debounce(pull, PULL_DELAY_MS);
const pushSoon = debounce(push, PUSH_DELAY_MS);

/** Storage becomes what the file holds, plus whatever is newer here. */
function takeIntoStorage(inFile) {
  return navigator.locks.request(DATA_LOCK, async () => {
    const stored = await loadData();
    const combined = combine(inFile, stored, timestamp());
    if (!sameData(combined, stored)) await chrome.storage.local.set({ data: combined });
    return combined;
  });
}

async function updateFile(file) {
  const inFile = await fileStore.readFile(file);
  const merged = merge(inFile, await loadData(), timestamp());
  if (!sameData(merged, inFile)) {
    await fileStore.writeFile(file, merged);
    await chrome.storage.local.set({ lastWriteAt: timestamp() });
  }
  await takeIntoStorage(merged);
}

/** Runs one operation on the linked file, if there is one, and records how it went. */
function withLinkedFile(operation) {
  return navigator.locks.request(FILE_LOCK, async () => {
    let file;
    try {
      file = await linkedFile();
      if (!file) return;
      if (!(await fileStore.hasPermission(file))) throw new Error("it needs permission");
      await operation(file);
      await chrome.storage.local.set({ lastSyncAt: timestamp(), lastError: null });
    } catch (error) {
      await chrome.storage.local.set({ lastError: describe(error, file?.name ?? "the file") });
    }
  });
}

async function linkedFile() {
  return fileStore.isSupported() ? fileStore.loadHandle() : undefined;
}

/** First line for the status bar. A damaged file's contents follow, for inspection. */
function describe(error, name) {
  if (error.name === "NotFoundError") return `Can't find ${name}: it was moved, renamed or deleted`;
  const summary = `Couldn't sync ${name}: ${error.message.replace(/\.$/, "")}`;
  return error instanceof fileStore.UnreadableFileError ? `${summary}\n\n${error.raw}` : summary;
}

/* Linking. These need a user gesture, and throw if they fail. */

export async function linkExistingFile() {
  await link(await fileStore.pickExistingFile());
}

export async function linkNewFile() {
  await link(await fileStore.pickNewFile());
}

async function link(file) {
  if (!file) return;
  await fileStore.readFile(file); // refuses a file that isn't ours before it can be written to
  await fileStore.saveHandle(file);
  await chrome.storage.local.set({ fileLinked: true, lastError: null });
  await pull();
}

export async function reconnectFile() {
  if (!(await fileStore.requestPermission(await fileStore.loadHandle()))) {
    throw new Error("the browser didn't give permission");
  }
  await pull();
}

/**
 * What the status bar needs to know. Permission is asked of the browser each time rather
 * than remembered, because it can be given or taken away outside this page.
 *
 * @returns {Promise<{
 *   state: "unsupported" | "unlinked" | "disconnected" | "failed" | "linked",
 *   fileName?: string, lastSyncAt?: string, lastError?: string,
 * }>}
 */
export async function syncStatus() {
  if (!fileStore.isSupported()) return { state: "unsupported" };
  const file = await fileStore.loadHandle();
  if (!file) return { state: "unlinked" };
  const fileName = file.name;
  if (!(await fileStore.hasPermission(file))) return { state: "disconnected", fileName };
  const { lastSyncAt, lastError } = await chrome.storage.local.get(["lastSyncAt", "lastError"]);
  return { state: lastError ? "failed" : "linked", fileName, lastSyncAt, lastError };
}
