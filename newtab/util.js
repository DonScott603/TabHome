/**
 * @file util.js: small shared helpers with no state of their own.
 *
 * Contract
 * - Debounce, time and count formatting, UUIDs, and the favicon URL builder.
 * - Favicon URLs point only at the extension's built-in `_favicon/` endpoint. Never
 *   return a remote URL.
 * - Nothing here reads or writes storage, the file, or the DOM.
 *
 * Spec: docs/build-plan.md §1; favicon rule in CLAUDE.md.
 */
