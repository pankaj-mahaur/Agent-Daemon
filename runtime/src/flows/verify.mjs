// Read-only checks of a run (plugin-skills-workflows 03 §2.1 "Base snapshot", "Leak check",
// round-15 precisions): verify a snapshot commit against a folder without writing objects, and
// the leak fingerprint of the user's repository. Package code; git through git.mjs (read-only).
//
// Git for Windows (flows-run CI findings): with core.symlinks=false a link is checked out as a
// plain file holding its target, so verify hashes that file's bytes as the link text; with
// core.filemode=false a mode can't be read from the tree, so verify compares contents only.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { must } from "./git.mjs";

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const split0 = (buf) => buf.toString("utf8").split("\0").filter(Boolean);

/** `ls-tree -r -z` → [{mode, type, oid, path}] */
export function lsTree(git, commit, paths = []) {
  const r = git(["ls-tree", "-r", "-z", "--full-tree", commit, ...(paths.length ? ["--", ...paths.map((p) => `:(literal)${p}`)] : [])]);
  if (r.status !== 0) throw new Error(`git ls-tree ${commit} failed`);
  return split0(r.out).map((rec) => {
    const tab = rec.indexOf("\t");
    const [mode, type, oid] = rec.slice(0, tab).split(" ");
    return { mode, type, oid, path: rec.slice(tab + 1) };
  });
}

/** Paths git marks skip-worktree (S) or assume-unchanged (lowercase tag) in `dir`'s index. */
export function skippedEntries(git) {
  const r = git(["ls-files", "-v", "-z"]);
  if (r.status !== 0) return new Set();
  const out = new Set();
  for (const rec of split0(r.out)) {
    const tag = rec[0];
    if (tag === "S" || (tag >= "a" && tag <= "z")) out.add(rec.slice(2));
  }
  return out;
}

/**
 * Does `dir`'s working tree hold exactly `commit`'s files? Read-only: hash-object without -w.
 * → { ok, mismatches: [path], skipped: [path] } (gitlinks and skip/assume entries skipped).
 */
export function verifyTree(git, dir, commit) {
  const entries = lsTree(git, commit);
  const skip = skippedEntries(git);
  const mismatches = [];
  const skipped = [];
  const regular = [];
  for (const e of entries) {
    if (e.mode === "160000" || skip.has(e.path)) {
      skipped.push(e.path);
      continue;
    }
    const abs = path.join(dir, e.path);
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch {
      mismatches.push(e.path);
      continue;
    }
    if (e.mode === "120000") {
      const text = st.isSymbolicLink() ? fs.readlinkSync(abs) : fs.readFileSync(abs);
      const oid = must(git, ["hash-object", "--stdin"], { input: Buffer.isBuffer(text) ? text : Buffer.from(text) });
      if (oid !== e.oid) mismatches.push(e.path);
    } else if (!st.isFile() || /[\n\r]/.test(e.path)) mismatches.push(e.path);
    else regular.push(e);
  }
  if (regular.length) {
    const oids = must(git, ["hash-object", "--stdin-paths"], { input: regular.map((e) => e.path).join("\n") + "\n" }).split("\n");
    regular.forEach((e, i) => {
      if (oids[i] !== e.oid) mismatches.push(e.path);
    });
  }
  return { ok: mismatches.length === 0, mismatches: mismatches.sort(), skipped };
}

// ------------------------------------------------------------------ the leak fingerprint

/** Paths in the common git folder that may change during a run (03 §2.1 "Graded separately"). */
export function expectedGitPaths(runId, worktreeNames = []) {
  return [/^objects\//, /^lfs\//, new RegExp(`^(logs/)?refs/flows/${runId}/`), ...worktreeNames.map((n) => new RegExp(`^worktrees/${n.replace(/[^\w-]/g, "")}/`)), /^index\.lock$/, /^gc\.log$/];
}

function walk(dir, rel, out, deadline, skip) {
  let names;
  try {
    names = fs.readdirSync(path.join(dir, rel), { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of names) {
    if (Date.now() > deadline) return;
    const r = rel ? `${rel}/${d.name}` : d.name;
    if (skip(r)) continue;
    if (d.isDirectory()) walk(dir, r, out, deadline, skip);
    else out.push(r);
  }
}

/**
 * The user's repository state for the leak check. → { [key]: value } (values are hashes/oids).
 * Keys: file:<p>, ignored:<dir>, index-entries, ref:<name>, stash-log, head, git:<rel>.
 */
export function fingerprint(git, { T, common, runId, worktreeNames = [], budgetMs = 2000 }) {
  const fp = {};
  const deadline = Date.now() + budgetMs;
  const files = split0(must(git, ["ls-files", "-co", "--exclude-standard", "-z", "--", ":/", ":(exclude,literal).claude/worktrees"]) + "\0");
  for (const f of files) {
    const abs = path.join(T, f);
    try {
      const st = fs.lstatSync(abs);
      fp[`file:${f}`] = st.isSymbolicLink() ? `L:${fs.readlinkSync(abs)}` : st.isFile() ? sha256(fs.readFileSync(abs)) : "other";
    } catch {
      fp[`file:${f}`] = "absent";
    }
  }
  const ign = git(["ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z"]);
  for (const d of ign.status === 0 ? split0(ign.out) : []) {
    if (d.startsWith(".claude/worktrees")) continue;
    let size = 0;
    let newest = 0;
    const list = [];
    if (d.endsWith("/")) walk(T, d.replace(/\/$/, ""), list, deadline, () => false);
    else list.push(d);
    for (const f of list) {
      try {
        const st = fs.lstatSync(path.join(T, f));
        size += st.size;
        newest = Math.max(newest, Math.floor(st.mtimeMs));
      } catch {}
    }
    fp[`ignored:${d}`] = `${size}:${newest}`;
  }
  fp["index-entries"] = sha256(git(["ls-files", "-s", "-v", "-z"]).out);
  for (const line of must(git, ["for-each-ref", "--format=%(refname) %(objectname)"]).split("\n").filter(Boolean)) {
    const [name, oid] = line.split(" ");
    if (name.startsWith(`refs/flows/${runId}/`)) continue;
    fp[`ref:${name}`] = oid;
  }
  const stash = git(["log", "-g", "--format=%H%x09%gs", "refs/stash", "--"]);
  fp["stash-log"] = stash.status === 0 ? sha256(stash.out) : "none";
  const head = git(["rev-parse", "--symbolic-full-name", "HEAD"]);
  fp.head = `${head.out.toString("utf8").trim()} ${git(["rev-parse", "-q", "--verify", "HEAD"]).out.toString("utf8").trim()}`;
  const expected = expectedGitPaths(runId, worktreeNames);
  const gitFiles = [];
  walk(common, "", gitFiles, deadline, (r) => expected.some((re) => re.test(r + "/") || re.test(r)));
  for (const f of gitFiles) {
    try {
      fp[`git:${f}`] = sha256(fs.readFileSync(path.join(common, f)));
    } catch {
      fp[`git:${f}`] = "unreadable";
    }
  }
  if (Date.now() > deadline) fp["budget"] = "exceeded";
  return fp;
}

/** → { added: [key], removed: [key], changed: [key] } */
export function diffFingerprints(a, b) {
  const added = Object.keys(b).filter((k) => !(k in a)).sort();
  const removed = Object.keys(a).filter((k) => !(k in b)).sort();
  const changed = Object.keys(b).filter((k) => k in a && a[k] !== b[k]).sort();
  return { added, removed, changed };
}
