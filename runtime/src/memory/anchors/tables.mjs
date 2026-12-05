// Schema v9 (after v7 session_extras and v8 session_snippets; FINAL-PLAN G2.2): code anchors of learnings, beside the learnings table so
// the episodic code is untouched and a learning can name several places in the code.
// Additive and idempotent (db-migrations): two new tables, one trigger, no change to an
// existing column. An older build ignores them.
//
//   learning_anchors  one row per (learning, path[, symbol]). path/symbol/body_hash decide
//                     the verdict; line_*, blob and commit_sha are hints (commit_sha is
//                     the diff base of the next check). status 'pending' waits for the
//                     next job run to capture its hash at HEAD.
//   anchor_heads      per repository root: the HEAD last checked and the highest
//                     learning id already scanned for code references.

export const ANCHOR_SCHEMA_VERSION = 9;
export const STATUSES = Object.freeze(["pending", "valid", "relocated", "changed", "detached"]);

export function migrateLearningAnchors(raw) {
  const done = () => raw.prepare("SELECT 1 FROM schema_version WHERE version = 9").get();
  if (done()) return;
  raw.transaction(() => {
    if (done()) return;
    raw.exec(`
      CREATE TABLE IF NOT EXISTS learning_anchors (
        id           INTEGER PRIMARY KEY,
        learning_id  INTEGER NOT NULL,
        path         TEXT NOT NULL,
        symbol       TEXT,
        body_hash    TEXT,
        line_start   INTEGER,
        line_end     INTEGER,
        blob         TEXT,
        commit_sha   TEXT,
        status       TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending','valid','relocated','changed','detached')),
        validated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_learning_anchors_learning ON learning_anchors(learning_id);
      CREATE INDEX IF NOT EXISTS idx_learning_anchors_path ON learning_anchors(path);
      CREATE TABLE IF NOT EXISTS anchor_heads (
        repo       TEXT PRIMARY KEY,
        head       TEXT,
        scanned_to INTEGER NOT NULL DEFAULT 0,
        checked_at TEXT
      );
      CREATE TRIGGER IF NOT EXISTS learning_anchors_follow_delete AFTER DELETE ON learnings
      BEGIN
        DELETE FROM learning_anchors WHERE learning_id = OLD.id;
      END;
      INSERT OR IGNORE INTO schema_version (version) VALUES (9);`);
  }).immediate();
}

/** Whether this store has the anchor tables (a store opened without migrating may not). */
export function hasAnchorTables(handle) {
  try {
    return Boolean(handle.get("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'learning_anchors'"));
  } catch {
    return false;
  }
}

// What recall and review show about a note's code anchors: one flag per note, the worse
// of its anchors' verdicts. Kept here (not a module of its own) so the plugin's server
// closure grows by one file.

export const FLAG_TEXT = Object.freeze({
  changed: "the code it names changed since",
  detached: "the code it names is gone",
});

/** ids → Map<id, "changed" | "detached"> (notes with no flag are left out). */
export function anchorFlags(handle, ids) {
  const out = new Map();
  if (!handle || !ids?.length || !hasAnchorTables(handle)) return out;
  try {
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      for (const r of handle.all(
        `SELECT learning_id AS id, status FROM learning_anchors WHERE status IN ('changed','detached') AND learning_id IN (${part.map(() => "?").join(",")})`,
        part
      )) {
        if (out.get(r.id) !== "detached") out.set(r.id, r.status);
      }
    }
  } catch {
    // unreadable: no flags this time
  }
  return out;
}

/** Ask the next anchor pass to anchor these notes again on the current code. */
export function reanchor(handle, ids) {
  if (!handle || !ids?.length || !hasAnchorTables(handle)) return 0;
  let n = 0;
  for (const id of ids) n += handle.run("UPDATE learning_anchors SET status = 'pending' WHERE learning_id = ? AND status IN ('changed','detached')", [id]).changes;
  return n;
}
