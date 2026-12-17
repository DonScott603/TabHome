/**
 * Runs the browser tests: `node tests/run.mjs`, or `node tests/run.mjs sync tabs` for
 * just those. Exits with 1 if anything failed. See README.md.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const TESTS = [
  "data",
  "tabs",
  "recently-closed",
  "bookmarks",
  "file-writes",
  "sync",
  "filter-drag-import",
  "settings",
  "layout",
  "contrast",
  "save-button",
];
const LONGEST = 10 * 60 * 1000;

const here = import.meta.dirname;
const asked = process.argv.slice(2);
const unknown = asked.filter((name) => !TESTS.includes(name));
if (unknown.length) {
  console.error(`No test called ${unknown.join(", ")}. There are: ${TESTS.join(", ")}`);
  process.exit(1);
}

const profiles = mkdtempSync(join(tmpdir(), "tabhome-tests-"));
const env = { ...process.env, TABHOME_TEST_PROFILES: profiles };
// Node 20 has this switched off; later versions don't need it.
const flags = globalThis.WebSocket ? [] : ["--experimental-websocket", "--no-warnings"];

/** Stops whatever is still running on this run's throwaway profiles, and nothing else. */
function stopBrowsers() {
  const script = `
    Get-CimInstance Win32_Process |
      Where-Object { $_.Name -in 'chrome.exe', 'msedge.exe', 'brave.exe' -and
        $_.CommandLine -like '*${basename(profiles)}*' } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  spawnSync("powershell", ["-NoProfile", "-Command", script], { stdio: "ignore" });
}

function cleanUp() {
  stopBrowsers();
  rmSync(join(here, ".tmp", "shared"), { recursive: true, force: true });
  try {
    rmSync(profiles, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (error) {
    console.error(`Couldn't delete the test profiles in ${profiles}: ${error.message}`);
  }
}

// Ctrl+C reaches the running test as well, so this only has to wait for it and tidy up.
let interrupted = false;
process.on("SIGINT", () => {
  interrupted = true;
});

const results = [];
for (const name of asked.length ? asked : TESTS) {
  console.log(`\n=== ${name}`);
  const started = Date.now();
  const { status, signal } = spawnSync(process.execPath, [...flags, join(here, `${name}.mjs`)], {
    stdio: "inherit",
    env,
    timeout: LONGEST,
  });
  stopBrowsers();
  const seconds = Math.round((Date.now() - started) / 1000);
  results.push({ name, ok: status === 0, seconds, note: signal ? ` (stopped: ${signal})` : "" });
  if (interrupted || signal === "SIGINT") break;
}
cleanUp();

console.log("\n=== summary");
for (const { name, ok, seconds, note } of results) {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${name.padEnd(20)} ${seconds} s${note}`);
}
if (existsSync(join(here, ".tmp", "screenshots"))) {
  console.log(`Screenshots are in ${join(here, ".tmp", "screenshots")}`);
}
process.exit(results.every(({ ok }) => ok) ? 0 : 1);
