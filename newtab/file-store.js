/**
 * @file file-store.js: File System Access wrapper for the one bookmarks file.
 *
 * Contract
 * - Picks the file (open existing or create new), persists its handle through idb.js,
 *   queries and requests permission, reads, and writes.
 * - Picking and `requestPermission` must be called from a user gesture. At boot only
 *   `hasPermission` is used.
 * - Feature-detects `window.showOpenFilePicker`. Brave hides it behind a flag, so its
 *   absence is a state to report, not an error.
 * - An empty file reads as the empty schema. Any other contents that aren't TabHome data
 *   throw `UnreadableFileError` with the raw text, so that a damaged file, or the wrong
 *   file, is never merged and written over.
 * - A write is one `createWritable()`, `write`, `close` sequence, which replaces the file
 *   in one step. Callers must have read and merged first (see sync.js); this module does
 *   not merge.
 *
 * Spec: docs/build-plan.md §5.
 */

import * as idb from "./idb.js";
import { emptyData, isData } from "./schema.js";

const HANDLE_KEY = "bookmarksFile";
const READ_WRITE = { mode: "readwrite" };
const FILE_TYPES = [{ description: "TabHome bookmarks", accept: { "application/json": [".json"] } }];

export class UnreadableFileError extends Error {
  constructor(raw) {
    super("it is damaged or isn't a TabHome bookmarks file");
    this.raw = raw;
  }
}

export const isSupported = () => "showOpenFilePicker" in window;

/** Handle of the linked file, or undefined. */
export const loadHandle = () => idb.get(HANDLE_KEY);

export const saveHandle = (handle) => idb.set(HANDLE_KEY, handle);

/** Asks for an existing file. Resolves to null if the user cancels. */
export async function pickExistingFile() {
  const picked = await unlessCancelled(window.showOpenFilePicker({ types: FILE_TYPES }));
  if (!picked) return null;
  // Opening only grants reading. If this doesn't get permission to write as well, the
  // status bar finds it missing and offers to reconnect.
  await requestPermission(picked[0]).catch(() => false);
  return picked[0];
}

/** Asks where to create a file. Resolves to null if the user cancels. */
export function pickNewFile() {
  return unlessCancelled(
    window.showSaveFilePicker({ suggestedName: "tabhome-bookmarks.json", types: FILE_TYPES }),
  );
}

export async function hasPermission(handle) {
  return (await handle.queryPermission(READ_WRITE)) === "granted";
}

/** Shows the browser's permission prompt if needed. Needs a user gesture. */
export async function requestPermission(handle) {
  return (await handle.requestPermission(READ_WRITE)) === "granted";
}

export async function readFile(handle) {
  const raw = await readText(handle);
  if (!raw.trim()) return emptyData();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new UnreadableFileError(raw);
  }
  if (!isData(data)) throw new UnreadableFileError(raw);
  return data;
}

export async function writeFile(handle, data) {
  const writable = await handle.createWritable();
  await writable.write(`${JSON.stringify(data, null, 2)}\n`);
  await writable.close();
}

async function readText(handle) {
  const read = async () => (await handle.getFile()).text();
  try {
    return await read();
  } catch (error) {
    // Usually another browser replaced the file in the middle of the read.
    if (error.name === "NotReadableError") return read();
    throw error;
  }
}

async function unlessCancelled(picking) {
  try {
    return await picking;
  } catch (error) {
    if (error.name === "AbortError") return null;
    throw error;
  }
}
