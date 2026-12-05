// Episodic memory: connection (split out of episodic.mjs, plan H2; episodic.mjs re-exports it).

import { open } from "../sqlite.mjs";

/* ------------------------------------------------------------------ */
/* Lifecycle                                                           */
/* ------------------------------------------------------------------ */

let _db = null;
let _dbPromise = null;

/**
 * Get-or-open the singleton database. Returns null if better-sqlite3 isn't
 * installed (callers handle gracefully — the markdown side of digest still works).
 *
 * Concurrency-safe: parallel callers (e.g. the MCP server handling several
 * tool calls at once) share the SAME in-flight open() promise. A previous
 * boolean-gate implementation returned null to the second caller while the
 * first open() was still awaiting — surfacing as spurious "(no learning)"
 * misses under concurrent load. A resolved null (driver missing) is cached so
 * we don't re-attempt every call; a rejected open() resets so a later call can
 * retry.
 *
 * @returns {Promise<import("../sqlite.mjs").Db | null>}
 */
export async function db() {
  if (_db) return _db;
  if (!_dbPromise) {
    _dbPromise = open()
      .then(handle => { _db = handle; return handle; })
      .catch(err => { _dbPromise = null; throw err; });
  }
  return _dbPromise;
}

/** Close the singleton (for tests). */
export function closeDb() {
  if (_db) { _db.close(); }
  _db = null;
  _dbPromise = null;
}
