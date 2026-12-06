// The anchor pass (G2.2): capture anchors for learnings that name code, then re-check
// every anchor of this project against HEAD. Run by the detached job (anchor-job.mjs)
// after a session start, never from a hook's own path. A note whose code changed or
// went away is flagged (status changed / detached), never deleted.

import { projectClause } from "../projects.mjs";
import { codeRefs } from "./refs.mjs";
import { byName, familyOf, indexSymbols } from "./symbols.mjs";
import { catBatch, headOf, listTree } from "./git.mjs";
import { revalidate } from "./revalidate.mjs";
import { hasAnchorTables } from "./tables.mjs";

const SCAN_BATCH = 2000;
// A note that named a file before the file was committed is retried when HEAD moves:
// the newest RETRY_POOL unanchored notes of the last RETRY_DAYS, at most RETRY_MAX of
// them naming a path (the scan position alone would never come back to them).
const RETRY_POOL = 500;
const RETRY_MAX = 200;
const RETRY_DAYS = 30;
const CHECKED = ["valid", "relocated", "changed"];

/**
 * Anchor these learnings at HEAD. rows: [{id, text}] → number of anchors written.
 * Each named path that exists at HEAD gets one anchor per named symbol found in it,
 * or one file-level anchor when none is.
 */
export function captureAnchors(handle, run, head, rows, o = {}) {
  const now = o.now ?? new Date();
  const wants = [];
  const paths = new Set();
  for (const r of rows) {
    const refs = codeRefs(r.text);
    if (!refs.paths.length) continue;
    wants.push({ id: r.id, refs });
    for (const p of refs.paths) paths.add(p);
  }
  if (!wants.length) return 0;
  const blobs = catBatch(run, [...paths].map((p) => `${head}:${p}`)) ?? new Map();
  // A path written without its folders ("recall.mjs") resolves to the one tracked file
  // that ends with it; two candidates resolve to none.
  let tree = null;
  const resolved = new Map();
  for (const p of paths) {
    if (blobs.has(`${head}:${p}`)) {
      resolved.set(p, p);
      continue;
    }
    tree ??= listTree(run, head) ?? [];
    const hits = tree.filter((t) => t.endsWith(`/${p}`));
    if (hits.length === 1) resolved.set(p, hits[0]);
  }
  const extra = [...new Set(resolved.values())].filter((p) => !blobs.has(`${head}:${p}`));
  for (const [k, v] of catBatch(run, extra.map((p) => `${head}:${p}`)) ?? []) blobs.set(k, v);

  const at = now.toISOString();
  let written = 0;
  const insert = (learningId, file, s, oid) => {
    handle.run(
      `INSERT INTO learning_anchors (learning_id, path, symbol, body_hash, line_start, line_end, blob, commit_sha, status, validated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'valid', ?)`,
      [learningId, file, s?.name ?? null, s?.bodyHash ?? null, s?.lineStart ?? null, s?.lineEnd ?? null, oid, head, at]
    );
    written++;
  };
  const indexed = new Map();
  const perNote = new Map();
  for (const w of wants) {
    const before = written;
    for (const p of w.refs.paths) {
      const file = resolved.get(p);
      const b = file ? blobs.get(`${head}:${file}`) : null;
      if (!b) continue;
      if (!indexed.has(file)) indexed.set(file, familyOf(file) ? byName(indexSymbols(b.text, file)) : new Map());
      const names = indexed.get(file);
      let any = false;
      for (const name of w.refs.symbols) {
        const list = names.get(name);
        if (!list) continue;
        insert(w.id, file, list[0], b.oid); // a duplicate name anchors its first declaration
        any = true;
      }
      if (!any) insert(w.id, file, null, b.oid);
    }
    perNote.set(w.id, written - before);
  }
  if (o.perNote) for (const [k, v] of perNote) o.perNote.set(k, v);
  return written;
}

/**
 * One pass for one repository and project.
 * @param {object} handle  an open store
 * @param {{root: string, keys: string[], run: Function, now?: Date}} o
 * @returns {{head: string|null, captured: number, checked: number, counts: object, full: boolean, skipped?: string}}
 */
export function runAnchors(handle, { root, keys, run, now = new Date() }) {
  const out = { head: null, captured: 0, checked: 0, counts: {}, full: false };
  if (!handle || !keys?.length) return { ...out, skipped: "no project" };
  if (!hasAnchorTables(handle)) return { ...out, skipped: "no anchor tables" };
  const head = headOf(run);
  if (!head) return { ...out, skipped: "no HEAD" };
  out.head = head;
  const at = now.toISOString();
  const pc = projectClause("l", keys);
  const state = handle.get("SELECT head, scanned_to FROM anchor_heads WHERE repo = ?", [root]) ?? { head: null, scanned_to: 0 };

  // 1. Capture: learnings not scanned yet, and notes a review sent back to be re-anchored.
  const fresh = handle.all(`SELECT l.id, l.text FROM learnings l WHERE l.id > ? AND ${pc.sql} ORDER BY l.id LIMIT ${SCAN_BATCH}`, [state.scanned_to, ...pc.params]);
  const again = handle.all(`SELECT DISTINCT l.id, l.text FROM learning_anchors a JOIN learnings l ON l.id = a.learning_id WHERE a.status = 'pending' AND ${pc.sql}`, pc.params);
  const since = new Date(now.getTime() - RETRY_DAYS * 86_400_000).toISOString();
  const waiting =
    state.head && state.head !== head
      ? handle
          .all(
            `SELECT l.id, l.text FROM learnings l WHERE l.id <= ? AND julianday(l.created_at) >= julianday(?) AND ${pc.sql}
                AND NOT EXISTS (SELECT 1 FROM learning_anchors a WHERE a.learning_id = l.id) ORDER BY l.id DESC LIMIT ${RETRY_POOL}`,
            [state.scanned_to, since, ...pc.params]
          )
          .filter((r) => codeRefs(r.text).paths.length)
          .slice(0, RETRY_MAX)
      : [];
  const scannedTo = fresh.length ? fresh.at(-1).id : state.scanned_to;
  handle.transaction(() => {
    // A note sent back by review loses its old anchors only when the new capture wrote
    // some; otherwise they go back to detached (flagged, never silently dropped).
    const old = new Map(again.map((r) => [r.id, handle.all("SELECT id FROM learning_anchors WHERE learning_id = ?", [r.id]).map((x) => x.id)]));
    const perNote = new Map();
    out.captured = captureAnchors(handle, run, head, [...fresh, ...again, ...waiting], { now, perNote });
    for (const [id, ids] of old) {
      const drop = (perNote.get(id) ?? 0) > 0;
      for (const aid of ids) handle.run(drop ? "DELETE FROM learning_anchors WHERE id = ?" : "UPDATE learning_anchors SET status = 'detached' WHERE id = ?", [aid]);
    }
  });

  // 2. Re-check what was anchored at another commit.
  const anchors = handle.all(
    `SELECT a.id, a.path, a.symbol, a.body_hash, a.line_start, a.line_end, a.blob, a.commit_sha, a.status
       FROM learning_anchors a JOIN learnings l ON l.id = a.learning_id
      WHERE a.status IN (${CHECKED.map(() => "?").join(",")}) AND (a.commit_sha IS NULL OR a.commit_sha <> ?) AND ${pc.sql}`,
    [...CHECKED, head, ...pc.params]
  );
  if (anchors.length) {
    const { results, full } = revalidate(anchors, head, run);
    out.full = full;
    handle.transaction(() => {
      for (const r of results) {
        if (r.retry) continue;
        handle.run(
          "UPDATE learning_anchors SET status = ?, path = ?, symbol = ?, line_start = ?, line_end = ?, blob = ?, commit_sha = ?, validated_at = ? WHERE id = ?",
          [r.status, r.path, r.symbol, r.line_start ?? null, r.line_end ?? null, r.blob ?? null, head, at, r.id]
        );
        out.counts[r.status] = (out.counts[r.status] ?? 0) + 1;
      }
    });
    out.checked = results.length;
  }
  handle.run(
    `INSERT INTO anchor_heads (repo, head, scanned_to, checked_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(repo) DO UPDATE SET head = excluded.head, scanned_to = MAX(anchor_heads.scanned_to, excluded.scanned_to), checked_at = excluded.checked_at`,
    [root, head, scannedTo, at]
  );
  return out;
}
