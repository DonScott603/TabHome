/** Where things are on this machine. */

import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The extension under test: the folder this one is in. */
export const EXTENSION = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

/** Throwaway browser profiles for this run. run.mjs creates the folder and deletes it. */
export const PROFILES = process.env.TABHOME_TEST_PROFILES;
if (!PROFILES) throw new Error("Start tests through run.mjs, e.g. node tests/run.mjs sync");

/**
 * Holds the bookmarks file the three browsers share, and the screenshots. It can't be
 * in the system's temp folder: browsers refuse to remember files under AppData.
 */
export const WORK = join(EXTENSION, "tests", ".tmp");
export const SCREENSHOTS = join(WORK, "screenshots");
mkdirSync(SCREENSHOTS, { recursive: true });

const INSTALLED_AS = {
  chrome: "Google/Chrome/Application/chrome.exe",
  edge: "Microsoft/Edge/Application/msedge.exe",
  brave: "BraveSoftware/Brave-Browser/Application/brave.exe",
};

export function browserPath(name) {
  const { ProgramFiles, "ProgramFiles(x86)": ProgramFilesX86, LOCALAPPDATA } = process.env;
  const path = [ProgramFiles, ProgramFilesX86, LOCALAPPDATA]
    .filter(Boolean)
    .map((folder) => join(folder, INSTALLED_AS[name]))
    .find(existsSync);
  if (!path) throw new Error(`Can't find ${name}. Is it installed?`);
  return path;
}
