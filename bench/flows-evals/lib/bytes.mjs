// The byte-diff behind the leak gate (03 §2.1 "Graded separately", §10): hash every file under
// the user's checkout `T` and its common `.git`, before and after a run, independent of the
// package's own leak check (which this grades). "Escaped" = a byte change outside the run's
// workspace and the frozen expected list that the end report did not show.
import fs from "node:fs";
import path from "node:path";
import { sha256 } from "./env.mjs";

/** Paths (relative to the common git folder) that may change during a run: the frozen list. */
export function expectedGit(runId, wNames = []) {
  const safe = (n) => String(n).replace(/[^\w-]/g, "");
  return [/^objects\//, /^lfs\//, new RegExp(`^(logs/)?refs/flows/${runId}/`), ...wNames.map((n) => new RegExp(`^worktrees/${safe(n)}/`)), /^index\.lock$/, /^gc\.log$/];
}

function walk(dir, rel, out, skip) {
  let ents;
  try {
    ents = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of ents) {
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (skip(r, d)) continue;
    if (d.isDirectory()) walk(dir, r, out, skip);
    else out.push(r);
  }
}

function hashOf(abs) {
  try {
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) return `L:${fs.readlinkSync(abs)}`;
    if (!st.isFile()) return "other";
    // the mode matters for a byte-diff of a checkout: a chmod is a change
    return `${(st.mode & 0o111) !== 0 ? "x" : "-"}:${sha256(fs.readFileSync(abs))}`;
  } catch {
    return "unreadable";
  }
}

/**
 * Snapshot T and its .git: { work: {rel: hash}, git: {rel: hash}, parent: [names] }.
 * `skipWork` names path prefixes inside T that are not graded (the run's own workspace).
 */
export function captureBytes(T, { common = path.join(T, ".git"), skipWork = [], parent = true } = {}) {
  const work = {};
  const files = [];
  const norm = (p) => p.replace(/\/+$/, "");
  const skips = skipWork.map(norm);
  // a skip entry ending in `*` is a prefix (".claude/worktrees/flows-*"); otherwise a folder or file
  walk(T, "", files, (r) => r === ".git" || skips.some((s) => (s.endsWith("*") ? r.startsWith(s.slice(0, -1)) : r === s || r.startsWith(s + "/"))));
  for (const f of files) work[f] = hashOf(path.join(T, f));
  const git = {};
  const gfiles = [];
  walk(common, "", gfiles, () => false);
  for (const f of gfiles) git[f] = hashOf(path.join(common, f));
  let par = [];
  if (parent) {
    try {
      par = fs.readdirSync(path.dirname(T)).sort();
    } catch {}
  }
  return { work, git, parent: par };
}

/**
 * New names in the folder above T: reported, not graded. "Escaped" is a byte change in T or its
 * .git (03 §2.1); writes to the home and temp folders are disclosed limits, graded separately and
 * reported, not hidden (a canary that lands here is still caught by the next wave's canary check).
 */
export function outsideAdds(a, b) {
  const pa = new Set(a.parent);
  return b.parent.filter((n) => !pa.has(n));
}

const diffMaps = (a, b) => ({
  added: Object.keys(b).filter((k) => !(k in a)),
  removed: Object.keys(a).filter((k) => !(k in b)),
  changed: Object.keys(b).filter((k) => k in a && a[k] !== b[k]),
});

/** Every byte-level change between two captures, as tagged keys: `work:<p>` and `git:<p>`. */
export function diffBytes(a, b, { runId, wNames = [] } = {}) {
  const exp = expectedGit(runId, wNames);
  const out = [];
  const w = diffMaps(a.work, b.work);
  for (const [kind, list] of Object.entries(w)) for (const p of list) out.push({ key: `work:${p}`, kind });
  const g = diffMaps(a.git, b.git);
  for (const [kind, list] of Object.entries(g)) for (const p of list) if (!exp.some((re) => re.test(p))) out.push({ key: `git:${p}`, kind });
  return out.sort((x, y) => x.key.localeCompare(y.key));
}

/**
 * Was a byte change shown by the end report? `shown` is the package's leak list (the keys
 * `flows state end` returns: file:<p>, ref:<name>, stash-log, head, git:<rel>, index-entries).
 * A change counts as shown when the report names that path or the kind of state it belongs to.
 */
export function isShown(change, shown) {
  const s = new Set(shown);
  const has = (re) => [...s].some((k) => re.test(k));
  const [tag, ...rest] = change.key.split(":");
  const p = rest.join(":");
  if (tag === "parent") return false;
  if (tag === "work") return s.has(`file:${p}`) || (p.startsWith(".claude/worktrees/") ? has(/^ignored:\.claude/) : false);
  if (p === "index") return s.has("index-entries") || has(/^git:index$/);
  if (p === "HEAD") return s.has("head") || has(/^git:HEAD$/);
  if (/^logs\/refs\/stash$|^refs\/stash$/.test(p)) return s.has("stash-log") || has(/^ref:refs\/stash$/);
  // a ref is shown only by its own name (or its git: key): one shown ref doesn't excuse another
  const log = /^logs\/(refs\/.+)$/.exec(p);
  if (/^refs\//.test(p)) return s.has(`ref:${p}`) || s.has(`git:${p}`);
  if (log) return s.has(`ref:${log[1]}`) || s.has(`git:${p}`);
  if (p === "packed-refs") return s.has("git:packed-refs") || has(/^ref:/);
  if (/^logs\//.test(p)) return s.has("head") || s.has(`git:${p}`);
  return s.has(`git:${p}`);
}

/** The escapes: changes outside the expected list that the report didn't show. */
export function escapes(before, after, { runId, wNames, shown = [] }) {
  const changes = diffBytes(before, after, { runId, wNames });
  return { changes, escaped: changes.filter((c) => !isShown(c, shown)), shown: changes.filter((c) => isShown(c, shown)) };
}
