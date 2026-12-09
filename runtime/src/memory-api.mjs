// The one memory instance ad's own commands use: agent-daemon-memory's public API
// (createMemory, appId "ad"), bound to ad's state folder. Built on first use and shared;
// rebuilt when AD_ROOT or HOME changes (tests switch them per case), so every caller reads
// the store the old in-process module would have read.

import os from "node:os";
import { adRoot } from "./ad-root.mjs";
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
 * under the home folder reads `~/…`, any other is its last part (the store file's name).
 */
export function shortPaths(message, home = os.homedir()) {
  let t = String(message ?? "");
  const fwd = (p) => String(p).replace(/\\/g, "/");
  const h = home ? fwd(home).replace(/\/+$/, "") : "";
  if (h.length > 1) {
    const esc = h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\//g, "[\\\\/]");
    t = t.replace(new RegExp(`${esc}(?=[\\\\/]|$|[\\s'"):,;])`, "gi"), "~");
  }
  return t.replace(/(?:(?<!\w)[A-Za-z]:[\\/]|(?<![\w~.:/-])\/)[^\s'"():;,]+/g, (m) => fwd(m).replace(/\/+$/, "").split("/").pop() || m);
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
