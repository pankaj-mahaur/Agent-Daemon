// The one memory instance ad's own commands use: agent-daemon-memory's public API
// (createMemory, appId "ad"), bound to ad's state folder. Built on first use and shared;
// rebuilt when AD_ROOT or HOME changes (tests switch them per case), so every caller reads
// the store the old in-process module would have read.

import os from "node:os";
import { adRoot, trustedHome } from "./ad-root.mjs";
import { PRODUCT } from "./product.mjs";

// The package name comes from product.mjs (one place names the product); "/api" is an exports-map entry.
const { createMemory } = await import(`${PRODUCT.package}/api`);

let current = null;
let currentKey = null;

/** The shared memory for ad's root (lazily created). */
export function memory() {
  const root = adRoot();
  const home = os.homedir();
  const key = `${root}\0${home}`;
  if (!current || currentKey !== key) {
    try { current?.store.close(); } catch { /* already closed */ }
    current = createMemory({ appId: "ad", root, home, env: process.env });
    currentKey = key;
  }
  return current;
}

/**
 * Why the store is or isn't there: { open: true }, { open: false, driver: false } (no SQLite
 * driver; the API's open() answers false) or { open: false, driver: true, error } (a driver, but
 * opening threw: a corrupt, locked or newer-than-this-package store file).
 */
export async function storeState() {
  try {
    return (await memory().store.open()) ? { open: true } : { open: false, driver: false };
  } catch (e) {
    return { open: false, driver: true, error: e?.message || String(e) };
  }
}

/** True when the store opened (false for no driver and for an open that threw; see storeState). */
export async function storeAvailable() {
  return (await storeState()).open;
}

/**
 * An error message with its absolute paths shortened for a screen or a pasted report: a path
 * under the home folder reads `~/…`, one under ad's root elsewhere `<ad root>/…`, any other is
 * its last part (the store file's name). The known folders are replaced first, as written (so a
 * folder name with a space, `Program Files`, goes whole), then a database file's path with
 * spaces in it, then any other absolute path word.
 */
export function shortPaths(message, home = os.homedir()) {
  let t = String(message ?? "");
  const fwd = (p) => String(p).replace(/\\/g, "/");
  const pattern = (p) => fwd(p).replace(/\/+$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\//g, "[\\\\/]");
  const known = [];
  const add = (dir, token) => {
    const f = dir ? fwd(dir).replace(/\/+$/, "") : "";
    if (f.length > 1 && !known.some((k) => k.f === f)) known.push({ f, token });
  };
  let root = null;
  try {
    root = adRoot();
  } catch {
    // no root to name
  }
  const homes = [home, trustedHome()];
  for (const h of homes) add(h, "~");
  if (root && !homes.some((h) => h && fwd(root).toLowerCase().startsWith(`${fwd(h).replace(/\/+$/, "").toLowerCase()}/`))) add(root, "<ad root>");
  // (The longest first: a root under another known folder reads against the nearer one.)
  for (const { f, token } of known.sort((a, b) => b.f.length - a.f.length)) t = t.replace(new RegExp(`${pattern(f)}(?=[\\\\/]|$|[\\s'"):,;])`, "gi"), token);
  const DB = String.raw`[^\n'"():;,]*?\.(?:db|sqlite3?|wal|shm|journal)\b`;
  const base = (m) => fwd(m).replace(/\/+$/, "").split("/").pop() || m;
  t = t.replace(new RegExp(String.raw`(?<![\w~.:/<-])/(?:[^/\n'"():;,]+/)*${DB}`, "gi"), base);
  t = t.replace(new RegExp(String.raw`(?<!\w)[A-Za-z]:[\\/](?:[^\\/\n'"():;,]+[\\/])*${DB}`, "gi"), base);
  return t.replace(/(?:(?<!\w)[A-Za-z]:[\\/]|(?<![\w~.:/<>-])\/)[^\s'"():;,]+/g, base);
}

/**
 * The one-line reason there is no store, for a command to print: `noDriverText` when there is no
 * SQLite driver, else the open's own message and where to look. Null when the store is there.
 */
export async function storeProblem(noDriverText = "better-sqlite3 not installed — no episodic store") {
  const s = await storeState();
  if (s.open) return null;
  if (!s.driver) return `agent-daemon: ${noDriverText}`;
  return `agent-daemon: the memory store didn't open (${shortPaths(s.error)}); run ad doctor`;
}

/** Store-wide counts; { driver: false } without a SQLite driver, { driver: false, error } when the open threw. */
export async function memoryStats(opts = {}) {
  const st = await storeState();
  if (!st.open) return st.driver ? { driver: false, error: st.error } : { driver: false };
  const { project, ...rest } = await memory().stats(opts);
  return opts.cwd ? { ...rest, project } : rest;
}

/** fn(memory) when the store is there, else `fallback` (ad's old readers returned empty without a driver). */
export async function withStore(fn, fallback) {
  if (!(await storeAvailable())) return fallback;
  return fn(memory());
}

/** Close the shared store (tests and long-lived commands that release the file). */
export function closeMemory() {
  try { current?.store.close(); } catch { /* already closed */ }
  current = null;
  currentKey = null;
}
