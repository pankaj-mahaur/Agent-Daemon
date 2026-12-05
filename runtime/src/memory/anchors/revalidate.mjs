// Re-validation of code anchors after HEAD moves (G2.2, spike S-ANCHOR): one rename-aware
// `git diff` per diff base (in practice one), then one `git cat-file --batch` for every
// changed file; an anchor on an untouched path keeps its verdict with no read. A base
// the object store lacks (shallow clone, rewritten history) falls back to a scan of the
// tree at HEAD. Pure apart from the git runner: the job (job.mjs) does the writes.
//
// Verdicts: valid (same path, same body; lines may shift) | relocated (same body at a new
// path or under a new name) | changed (symbol found, body differs) | detached (gone).

import path from "node:path";
import { byName, familyOf, indexSymbols } from "./symbols.mjs";
import { catBatch, diffTrees, hasCommit, listTree } from "./git.mjs";

const MAX_FILE = 1024 * 1024; // a bigger "code" file is generated or vendored: not indexed

/**
 * @param {object[]} anchors  rows: {id, path, symbol, body_hash, line_start, blob, commit_sha, status}
 * @param {string} to  HEAD
 * @param {(args: string[], input?: string) => Buffer|null} run
 * @returns {{results: object[], full: boolean, read: number}} results: one per anchor,
 *   {id, status, path, symbol, line_start, line_end, blob}
 */
export function revalidate(anchors, to, run) {
  const groups = new Map();
  for (const a of anchors) {
    const k = a.commit_sha ?? "";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(a);
  }
  const diffs = new Map(); // base → diff
  let full = false;
  let tree = null;
  for (const base of groups.keys()) {
    if (base === to) continue;
    const known = Boolean(base) && hasCommit(run, base);
    const d = known ? diffTrees(run, base, to) : null;
    if (d) {
      diffs.set(base, d);
      continue;
    }
    if (known) continue; // git failed (timeout, buffer): retry next run, never a full read
    // Fallback: every anchored path counts as touched; every code file at HEAD is a candidate.
    full = true;
    tree ??= listTree(run, to) ?? [];
    const present = new Set(tree);
    const fd = { renamed: new Map(), modified: new Set(), deleted: new Set(), added: new Set(tree.filter((p) => familyOf(p))) };
    for (const a of groups.get(base)) (present.has(a.path) ? fd.modified : fd.deleted).add(a.path);
    diffs.set(base, fd);
  }

  // One read for every changed file of every diff.
  const wanted = new Set();
  // Only code files and the anchored paths themselves: a changed binary asset is never read.
  const anchored = new Set(anchors.map((a) => a.path));
  for (const d of diffs.values()) {
    for (const p of [...d.modified, ...d.added]) if (familyOf(p) || anchored.has(p)) wanted.add(p);
    for (const [from, p] of d.renamed) if (anchored.has(from)) wanted.add(p);
  }
  const blobs = catBatch(run, [...wanted].map((p) => `${to}:${p}`));
  // A failed read says nothing about the code: every anchor keeps its verdict and base.
  if (blobs === null) return { results: anchors.map((a) => ({ id: a.id, retry: true })), full, read: 0 };
  const files = new Map(); // path → {oid, symbols, names}
  for (const p of wanted) {
    const b = blobs.get(`${to}:${p}`);
    if (!b) continue;
    const symbols = b.text.length > MAX_FILE ? [] : indexSymbols(b.text, p);
    files.set(p, { oid: b.oid, symbols, names: byName(symbols) });
  }

  const results = [];
  for (const [base, list] of groups) {
    const d = diffs.get(base);
    // Candidates for moves: the symbols of this diff's changed files.
    let pool = null;
    for (const a of list) {
      const keep = { id: a.id, status: a.status, path: a.path, symbol: a.symbol, line_start: a.line_start, line_end: a.line_end, blob: a.blob };
      if (!d && base !== to) {
        results.push({ id: a.id, retry: true }); // this group's diff failed
        continue;
      }
      if (!d || (!d.modified.has(a.path) && !d.renamed.has(a.path) && !d.deleted.has(a.path))) {
        results.push(keep); // untouched: the verdict stands
        continue;
      }
      const p = d.renamed.get(a.path) ?? a.path;
      const here = d.deleted.has(a.path) ? null : files.get(p) ?? null;
      if (!a.symbol) {
        if (!here) results.push({ ...keep, status: "detached" });
        else results.push({ ...keep, path: p, blob: here.oid, status: here.oid === a.blob ? (p === a.path ? "valid" : "relocated") : "changed" });
        continue;
      }
      pool ??= poolOf(d, files);
      results.push({ ...keep, ...verdict(a, p, here, pool) });
    }
  }
  return { results, full, read: files.size };
}

function poolOf(d, files) {
  const out = [];
  for (const p of new Set([...d.modified, ...d.added])) {
    const f = files.get(p);
    if (f) for (const s of f.symbols) out.push({ path: p, s, oid: f.oid });
  }
  return out;
}

const dirOf = (p) => path.posix.dirname(p);

/** The best of several candidates: same directory as the anchor first, then the first. */
function pick(cands, a) {
  return cands.find((c) => dirOf(c.path) === dirOf(a.path)) ?? cands[0];
}

/** Nearest to the anchor's old first line (duplicate names in one file). */
function nearest(list, a) {
  const at = a.line_start ?? 0;
  return [...list].sort((x, y) => Math.abs(x.lineStart - at) - Math.abs(y.lineStart - at))[0];
}

function verdict(a, p, here, pool) {
  const at = (file, s, status, blob) => ({ status, path: file, symbol: s.name, line_start: s.lineStart, line_end: s.lineEnd, blob });
  const local = here?.names.get(a.symbol) ?? [];
  // 1. Same name, same body, in its own file (following a file rename).
  const same = local.filter((s) => s.bodyHash === a.body_hash);
  if (same.length) return at(p, nearest(same, a), p === a.path ? "valid" : "relocated", here.oid);
  // 2. Same name, same body, in another changed file: moved.
  const moved = pool.filter((c) => c.path !== p && c.s.name === a.symbol && c.s.bodyHash === a.body_hash);
  if (moved.length) {
    const c = pick(moved, a);
    return at(c.path, c.s, "relocated", c.oid);
  }
  // 3. Same name in its own file, body differs: edited.
  if (local.length) return at(p, nearest(local, a), "changed", here.oid);
  // 4. Same body under another name: renamed (or renamed and moved). Only an unambiguous
  //    body counts: two different symbols with one body say nothing about which it became.
  const body = pool.filter((c) => c.s.bodyHash === a.body_hash);
  if (body.length === 1) return at(body[0].path, body[0].s, "relocated", body[0].oid);
  // 5. Same name elsewhere, body differs: moved and edited.
  const named = pool.filter((c) => c.s.name === a.symbol);
  if (named.length) {
    const c = pick(named, a);
    return at(c.path, c.s, "changed", c.oid);
  }
  return { status: "detached", path: a.path, symbol: a.symbol, line_start: a.line_start, line_end: a.line_end, blob: a.blob };
}
