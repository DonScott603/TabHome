/**
 * @file util.js: small shared helpers.
 *
 * Contract
 * - Timer helpers (debounce, coalesce), display formatting, UUIDs, and the favicon URL
 *   builder.
 * - Favicon URLs point only at the extension's built-in `_favicon/` endpoint. Never
 *   return a remote URL.
 * - Generic DOM helpers shared by the two panes. Markup for a pane stays in that pane.
 * - Nothing here reads or writes storage or the file.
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
 * Wraps `fn` so a burst of calls runs it once, `ms` after the last call.
 *
 * @param {() => void} fn
 * @param {number} ms
 * @returns {() => void}
 */
export function debounce(fn, ms) {
  let timer;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(fn, ms);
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

/** Letter shown in place of an icon for a page that has none. */
export function faviconLetter(url, title) {
  return (displayHost(url).replace(/^www\./, "") || title || "?")[0].toUpperCase();
}

const icons = new Map(); // page URL -> promise of a blob URL, or null when there is no icon
let globe;

/**
 * Looks up a page's icon in the browser's local cache. Resolves to an image URL, or null
 * if the browser has none. Since the endpoint answers with a globe in that case, the
 * answer is compared with the one for an address that cannot exist. The only address
 * fetched is the extension's own `_favicon/` endpoint.
 *
 * @param {string} pageUrl
 * @returns {Promise<string | null>}
 */
function cachedFavicon(pageUrl) {
  if (!icons.has(pageUrl)) icons.set(pageUrl, lookUpFavicon(pageUrl));
  return icons.get(pageUrl);
}

async function lookUpFavicon(pageUrl) {
  globe ??= readFavicon("https://tabhome.invalid/");
  const [icon, none] = await Promise.all([readFavicon(pageUrl), globe]);
  const missing = icon.length === none.length && icon.every((byte, i) => byte === none[i]);
  return missing ? null : URL.createObjectURL(new Blob([icon], { type: "image/png" }));
}

async function readFavicon(pageUrl) {
  const response = await fetch(faviconUrl(pageUrl));
  return new Uint8Array(await response.arrayBuffer());
}

/** The words typed into the filter box. */
export function toWords(query) {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** Whether every word appears somewhere in a page's title or address, or in `extra`. */
export function matches(words, { title, url }, extra = "") {
  const text = `${title} ${url.replace(/^https?:\/\/(www\.)?/i, "")} ${extra}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

export function browserName() {
  if (navigator.brave) return "Brave";
  return navigator.userAgent.includes("Edg/") ? "Edge" : "Chrome";
}

/** How long ago a time was, as short as it goes: "now", "2m", "1h", "3d". */
export function timeAgo(time) {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** "1 tab", "14 tabs". */
export function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

const DARK_INK = "#1f2328";
const WHITE = "#ffffff";

/**
 * Text color for a background given as `#rrggbb`: dark, unless white stands out more. Any
 * other way of writing a color gets dark.
 */
export function inkOn(background) {
  if (!/^#[\da-f]{6}$/i.test(background)) return DARK_INK;
  return contrast(background, DARK_INK) >= contrast(background, WHITE) ? DARK_INK : WHITE;
}

/** WCAG contrast ratio of two `#rrggbb` colors. */
function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

function luminance(color) {
  const [r, g, b] = color.match(/[\da-f]{2}/gi).map((hex) => {
    const value = parseInt(hex, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/* DOM helpers. Views are kept in maps by id and reused between renders, so a re-render
   never swaps an element out from under a click, keyboard focus, or an open editor. */

export function element(tag, className = "", text = "") {
  const el = document.createElement(tag);
  el.className = className;
  if (text) el.textContent = text;
  return el;
}

export function button(className, text, label = "") {
  const el = element("button", className, text);
  el.type = "button";
  if (label) {
    el.ariaLabel = label;
    el.title = label;
  }
  return el;
}

/** Shows a letter, then swaps in the real icon if this browser has one cached. */
export async function showFavicon(slot, { url, title }) {
  slot.dataset.url = url;
  slot.replaceChildren(faviconLetter(url, title));
  const src = await cachedFavicon(url).catch(() => null); // no icon: the letter stays
  if (!src || slot.dataset.url !== url) return;
  const img = element("img");
  img.alt = "";
  img.src = src;
  slot.replaceChildren(img);
}

export function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

export function getOrCreate(views, id, create) {
  if (!views.has(id)) views.set(id, create(id));
  return views.get(id);
}

export function dropStale(views, items) {
  const live = new Set(items.map((item) => item.id));
  for (const id of views.keys()) if (!live.has(id)) views.delete(id);
}

/** Makes `children` the parent's children, moving only the ones out of place. */
export function setChildren(parent, children) {
  const wanted = new Set(children);
  for (const child of [...parent.children]) if (!wanted.has(child)) child.remove();
  children.forEach((child, i) => {
    if (parent.children[i] !== child) parent.insertBefore(child, parent.children[i] ?? null);
  });
}
