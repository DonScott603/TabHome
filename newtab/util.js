/**
 * @file util.js: small shared helpers with no state of their own.
 *
 * Contract
 * - Timer helpers (debounce, coalesce), display formatting, UUIDs, and the favicon URL
 *   builder.
 * - Favicon URLs point only at the extension's built-in `_favicon/` endpoint. Never
 *   return a remote URL.
 * - Nothing here reads or writes storage, the file, or the DOM.
 *
 * Spec: docs/build-plan.md §1; favicon rule in CLAUDE.md.
 */

/**
 * Wraps `fn` so a burst of calls runs it once, `ms` after the first call. Unlike a
 * debounce, a steady stream of calls cannot keep postponing it.
 *
 * @param {() => void} fn
 * @param {number} ms
 * @returns {() => void}
 */
export function coalesce(fn, ms) {
  let timer = null;
  return () => {
    timer ??= setTimeout(() => {
      timer = null;
      fn();
    }, ms);
  };
}

/**
 * URL of the browser's locally cached icon for a page. The endpoint never fails: for a
 * page with no known icon it returns a generic globe.
 *
 * @param {string} pageUrl
 * @returns {string}
 */
export function faviconUrl(pageUrl) {
  return `${chrome.runtime.getURL("_favicon/")}?pageUrl=${encodeURIComponent(pageUrl)}&size=32`;
}

/**
 * Short label for where a URL points: the host for web pages, otherwise the scheme
 * ("chrome:", "file:").
 *
 * @param {string} url
 * @returns {string}
 */
export function displayHost(url) {
  try {
    const { protocol, host } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? host : protocol;
  } catch {
    return "";
  }
}
