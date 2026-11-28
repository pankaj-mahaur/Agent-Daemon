// Apply and undo (plugin-skills-workflows 03 §2.1 "Apply", "Undo", "Apply as one command"; O18).
// `flows-apply <run-id>` in the plugin's bin/ runs this on the main thread after the user picked
// Apply. It is the package's one git-write path: pre-apply-<k> and applied-<k> snapshots on a
// temp index and create-only refs, plus the user's files, each written check → temp → re-check →
// rename. The user's index and stash are never touched; ignored paths, folders and links in the
// user's tree are skipped; a user-changed file is skipped unless the user chose "merge".
//
// Working-tree forms come from `git cat-file --filters`, so core.autocrlf round-trips. On hosts
// without symlinks (Git for Windows, core.symlinks=false) a 120000 entry is written as a plain
// file holding the link text, the way git itself checks it out; where core.filemode=false the
// run carries no mode changes and Apply keeps the user's file mode.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { must } from "./git.mjs";
import { lsTree } from "./verify.mjs";

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

function current(abs) {
  try {
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) return { kind: "link", hash: null };
    if (st.isDirectory()) return { kind: "dir", hash: null };
    return { kind: "file", hash: sha256(fs.readFileSync(abs)), mode: st.mode };
  } catch {
    return { kind: "absent", hash: "absent" };
  }
}

/** The working-tree bytes of `commit:p`, or null when the path isn't in that commit. */
export function wform(git, commit, p) {
  const r = git(["cat-file", "--filters", `${commit}:${p}`]);
  return r.status === 0 ? r.out : null;
}

const isBinary = (b) => b !== null && b.subarray(0, 8000).includes(0);

/** Three-way merge of bytes with `git merge-file -p`. → Buffer or null on conflict/binary/error. */
function merge3(git, scratch, ours, base, theirs) {
  if ([ours, base, theirs].some(isBinary)) return null;
  const f = (n, b) => {
    const p = path.join(scratch, n);
    fs.writeFileSync(p, b ?? Buffer.alloc(0));
    return p;
  };
  const r = git(["merge-file", "-p", "-q", f("ours", ours), f("base", base), f("theirs", theirs)]);
  return r.status === 0 ? r.out : null;
}

function writeChecked(abs, bytes, mode, expectHash, { symlink = false } = {}) {
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.flows-tmp-${crypto.randomBytes(6).toString("hex")}`);
  if (symlink) {
    try {
      fs.symlinkSync(bytes.toString("utf8"), tmp);
    } catch {
      fs.writeFileSync(tmp, bytes); // no symlink support: the link text as a plain file, like git
    }
  } else {
    fs.writeFileSync(tmp, bytes);
    if (mode !== null) {
      try {
        fs.chmodSync(tmp, mode);
      } catch {}
    }
  }
  if (current(abs).hash !== expectHash) {
    fs.rmSync(tmp, { force: true });
    return false;
  }
  fs.renameSync(tmp, abs);
  return true;
}

function removeChecked(abs, expectHash) {
  if (current(abs).hash !== expectHash) return false;
  fs.rmSync(abs, { force: true });
  return true;
}

/** Snapshot the listed paths of T (as they are now) on a temp index from `from`. → commit SHA */
function snapshotPaths(git, { index, from, parent, paths, message }) {
  fs.rmSync(index, { force: true });
  must(git, ["read-tree", from], { indexFile: index });
  const present = paths;
  if (present.length) {
    // -A records deletions too; paths absent from both the tree and the index are dropped first
    const known = new Set(lsTree(git, from, present).map((e) => e.path));
    const take = present.filter((p) => known.has(p) || fs.existsSync(path.join(git.dir, p)));
    if (take.length) must(git, ["add", "-A", "--", ...take.map((p) => `:(literal)${p}`)], { indexFile: index });
  }
  const tree = must(git, ["write-tree"], { indexFile: index });
  return must(git, ["commit-tree", "-p", parent, "-m", message, tree], { config: ["user.name=flows", "user.email=flows@invalid"] });
}

function createRef(git, ref, sha) {
  const r = git(["update-ref", "--create-reflog", ref, sha, ""]);
  if (r.status !== 0) {
    // re-creating a ref that already points at the same SHA counts as done (round 15)
    const cur = git(["rev-parse", "-q", "--verify", ref]).out?.toString("utf8").trim();
    if (cur !== sha) throw new Error(`git update-ref ${ref} failed`);
  }
}

/**
 * Plan and apply a run's change to the user's tree.
 * @param git a runner for T allowing GIT_APPLY_WRITES (git.dir = T)
 * @param run { runId, base, end0, endLast, runDir }
 * @param opts { merge: false, k }
 * → { k, pre, applied, written: [{path, hash, mode}], skipped: [{path, why}], setup: [path] }
 */
export function applyRun(git, run, { merge = false, k = 1 } = {}) {
  for (const s of [run.base, run.end0, run.endLast]) if (!SHA.test(s ?? "")) throw new Error("the run's snapshot SHAs are missing");
  const T = git.dir;
  const scratch = path.join(run.runDir, `apply-${k}`);
  fs.mkdirSync(scratch, { recursive: true });
  const names = must(git, ["diff", "--name-status", "-z", "--no-renames", "--no-ext-diff", run.end0, run.endLast]).split("\0").filter(Boolean);
  const changes = [];
  for (let i = 0; i < names.length; i += 2) changes.push({ st: names[i], p: names[i + 1] });
  changes.sort((a, b) => (b.st === "D") - (a.st === "D")); // deletions first
  const endTree = new Map(lsTree(git, run.endLast, changes.map((c) => c.p)).map((e) => [e.path, e]));
  const plan = [];
  const skipped = [];
  const setup = [];
  for (const { st, p } of changes) {
    const abs = path.join(T, p);
    if (git(["check-ignore", "-q", "--", p]).status === 0) {
      skipped.push({ path: p, why: "ignored" });
      continue;
    }
    const cur = current(abs);
    if (cur.kind === "dir" || cur.kind === "link") {
      skipped.push({ path: p, why: cur.kind === "dir" ? "a folder in your tree" : "a link in your tree" });
      continue;
    }
    const baseForm = wform(git, run.base, p);
    const e0 = wform(git, run.end0, p);
    const eL = st === "D" ? null : wform(git, run.endLast, p);
    const unchanged = cur.hash === (baseForm === null ? "absent" : sha256(baseForm));
    let next;
    if (unchanged) {
      const sameSetup = (baseForm === null && e0 === null) || (baseForm !== null && e0 !== null && baseForm.equals(e0));
      if (sameSetup) next = eL;
      else {
        setup.push(p);
        if (eL === null || baseForm === null) next = eL;
        else {
          next = merge3(git, scratch, baseForm, e0 ?? Buffer.alloc(0), eL);
          if (next === null) {
            skipped.push({ path: p, why: "touched by setup; the merge conflicts" });
            continue;
          }
        }
      }
    } else {
      if (!merge || cur.kind === "absent" || eL === null) {
        skipped.push({ path: p, why: "changed by you" });
        continue;
      }
      next = merge3(git, scratch, fs.readFileSync(abs), e0 ?? Buffer.alloc(0), eL);
      if (next === null) {
        skipped.push({ path: p, why: "changed by you; the merge conflicts or is binary" });
        continue;
      }
    }
    const e = endTree.get(p);
    plan.push({ p, abs, expect: cur.hash, next, mode: e?.mode ?? null, userMode: cur.kind === "file" ? cur.mode & 0o777 : null });
  }
  const pre = snapshotPaths(git, { index: path.join(scratch, "pre.index"), from: "HEAD", parent: "HEAD", paths: plan.map((x) => x.p), message: `pre-apply-${k}` });
  createRef(git, `refs/flows/${run.runId}/pre-apply-${k}`, pre);
  const written = [];
  for (const x of plan) {
    let ok;
    if (x.next === null) ok = removeChecked(x.abs, x.expect);
    else {
      const fileMode = x.mode === "100755" ? 0o755 : (x.userMode ?? 0o644);
      ok = writeChecked(x.abs, x.next, fileMode, x.expect, { symlink: x.mode === "120000" });
    }
    if (!ok) {
      skipped.push({ path: x.p, why: "changed while applying" });
      continue;
    }
    const now = current(x.abs);
    written.push({ path: x.p, hash: now.hash, mode: x.mode ?? "absent" });
  }
  const applied = snapshotPaths(git, { index: path.join(scratch, "applied.index"), from: pre, parent: pre, paths: written.map((w) => w.path), message: `applied-${k}` });
  createRef(git, `refs/flows/${run.runId}/applied-${k}`, applied);
  return { k, pre, applied, written, skipped, setup };
}

/**
 * Undo apply <k>: each written path whose hash still equals what Apply wrote goes back to its
 * pre-apply version (or is removed when Apply created it); anything else is left and listed.
 * → { restored: [path], left: [path] }
 */
export function undoApply(git, runId, record) {
  const T = git.dir;
  const restored = [];
  const left = [];
  const preTree = new Map(lsTree(git, record.pre, record.written.map((w) => w.path)).map((e) => [e.path, e]));
  for (const w of record.written) {
    const abs = path.join(T, w.path);
    if (current(abs).hash !== w.hash) {
      left.push(w.path);
      continue;
    }
    const e = preTree.get(w.path);
    let ok;
    if (!e) ok = removeChecked(abs, w.hash);
    else ok = writeChecked(abs, wform(git, record.pre, w.path), e.mode === "100755" ? 0o755 : e.mode === "100644" ? 0o644 : null, w.hash, { symlink: e.mode === "120000" });
    (ok ? restored : left).push(w.path);
  }
  return { restored, left };
}

// ------------------------------------------------------------------ the bin/ entries

/**
 * `flows-apply <run-id> [--merge]` and `flows-apply --undo <run-id> [--k <n>]` (main thread only;
 * the guard denies it to agents). Refuses unless the run is done/unapplied (or applied, for undo),
 * end-last verifies against the workspace, and the user's end-dialog answer was recorded.
 */
export async function applyMain(argv, { write = (s) => process.stdout.write(s), env = process.env } = {}) {
  const { adRoot } = await import("../ad-root.mjs");
  const { findRun } = await import("./state.mjs");
  const { gitRunner, GIT_READ_ONLY, GIT_APPLY_WRITES } = await import("./git.mjs");
  const { verifyTree } = await import("./verify.mjs");
  const out = (o, code = 0) => (write(JSON.stringify(o) + "\n"), code);
  try {
    const undo = argv[0] === "--undo";
    const runId = undo ? argv[1] : argv[0];
    const { file, run } = findRun(adRoot({ env }), runId);
    const save = (r) => fs.writeFileSync(file, JSON.stringify(r, null, 1) + "\n");
    const git = gitRunner(run.T, { env, allow: [...GIT_READ_ONLY, ...GIT_APPLY_WRITES] });
    if (undo) {
      const i = argv.indexOf("--k");
      const rec = i > 0 ? run.applies.find((a) => a.k === Number(argv[i + 1])) : run.applies.at(-1);
      if (!rec) return out({ ok: false, error: "nothing applied to undo" }, 2);
      if (["running", "preparing"].includes(run.state)) return out({ ok: false, error: `the run is ${run.state}` }, 2);
      const r = undoApply(git, run.runId, rec);
      save({ ...run, applies: run.applies.map((a) => (a.k === rec.k ? { ...a, undone: r } : a)) });
      return out({ ok: true, ...r });
    }
    if (!["done", "unapplied"].includes(run.state)) return out({ ok: false, error: `the run is ${run.state}` }, 2);
    if (!run.answer || !["apply", "apply-merge"].includes(run.answer.choice)) return out({ ok: false, error: "no recorded Apply answer for this run" }, 2);
    if (!run.end0 || !run.endLast) return out({ ok: false, error: "the run has no end snapshots" }, 2);
    if (run.mode !== "critique" && fs.existsSync(run.W)) {
      const v = verifyTree(gitRunner(run.W, { env }), run.W, run.endLast);
      if (!v.ok) return out({ ok: false, error: "the workspace no longer matches end-last", mismatches: v.mismatches.slice(0, 20) }, 2);
    }
    const k = run.applies.length + 1;
    const r = applyRun(git, run, { merge: run.answer.choice === "apply-merge" || argv.includes("--merge"), k });
    save({ ...run, state: "applied", applies: [...run.applies, r] });
    return out({ ok: true, k, written: r.written.length, skipped: r.skipped, setup: r.setup });
  } catch (e) {
    return out({ ok: false, error: String(e?.message ?? e).slice(0, 300) }, 2);
  }
}
