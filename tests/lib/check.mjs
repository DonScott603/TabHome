/** Prints one line per check and remembers whether any failed. */

let failures = 0;

export function check(label, ok, details = "") {
  if (!ok) failures++;
  console.log(ok ? "  ok  " : "  FAIL", label, details === "" ? "" : JSON.stringify(details));
}

/** For something that stopped a test part-way: the checks after it never ran. */
export function fail(error) {
  failures++;
  console.log("  ERROR", String(error?.stack ?? error).slice(0, 1200));
}

/** Ends the test. run.mjs reads the exit code. */
export function finish() {
  console.log(failures ? `${failures} FAILED` : "all passed");
  process.exit(failures ? 1 : 0);
}
