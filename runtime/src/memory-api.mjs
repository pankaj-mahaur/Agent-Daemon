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

/** True when this machine has a SQLite driver for the store (the API throws without one). */
export async function storeAvailable() {
  try { return Boolean(await memory().store.open()); } catch { return false; }
}

/** Store-wide counts, or { driver: false } without a SQLite driver (what ad's stats() returned). */
export async function memoryStats(opts = {}) {
  if (!(await storeAvailable())) return { driver: false };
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
