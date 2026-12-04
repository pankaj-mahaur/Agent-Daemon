// `flows state`: the run's state verb (plugin-skills-workflows 03 §2.1 "Run state", "Pointer
// lifecycle and the state verb", "Leak check", "Refused or limited states"). Main thread only:
// the guard denies it to any call with agent fields. Everything lives under <ad root>/flows/:
//   sessions/<session-id>.json                 the session's pointer (the guard reads it)
//   runs/<repo-id>/active                       the one running run of that repo
//   runs/<repo-id>/<run-id>/run.json            state, mode, roots, SHAs, fingerprints, applies
//   runs/<repo-id>/<run-id>/{guard,post}.jsonl  the guard's decisions, the calls that ran
//   runs/<repo-id>/<run-id>/base.index, empty-hooks/, git-config.bak, hooks.bak/
// It runs no git write: git reads only (git.mjs); the snapshot lines themselves are the host's
// (templates.mjs). Output: one JSON line; an error is `flows-state: error <text>`, exit 2.
//
//   init     --project <dir> --session <id> --preset <p> [--mode workspace|critique|main-thread]
//   base     --run <id> --sha <base>        check the base ref, verify it, take fingerprint 0
//   pointer  --run <id> [--part <dir>]…     set the session's pointer: the run is live
//   canary   --run <id> [--check <path>]    a wave's canary path, or check it hit the guard
//   reconcile --run <id>                    post-hook calls the guard never decided
//   end      --run <id> [--state done|paused|interrupted]   clear the pointer, the leak check
//   answer   --run <id> --choice apply|apply-merge|show|not-now
//   models   --run <id> --transcripts <dir> --session <family>   the run table's used models
//   verify   --run <id> --ref <end-N|part-N> [--root <dir>]

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { adRoot } from "../ad-root.mjs";
import { gitRunner, must, STATUS_ARGS } from "./git.mjs";
import { canaryName, flowsDir, pointerFile, RUN_ID, SESSION_ID, checkPointer, realOf } from "./guard.mjs";
import { META_DIR, baseLines } from "./templates.mjs";
import { diffFingerprints, fingerprint, verifyTree } from "./verify.mjs";
import { usedModels } from "./transcripts.mjs";

export const STATES = Object.freeze(["preparing", "running", "paused", "interrupted", "done", "unapplied", "applied", "dropped"]);
const LIVE = ["preparing", "running", "paused"];
const PRESETS = ["build", "iterate", "critique", "parallel", "fix", "project"];
const MIN_GIT = [2, 31, 0];
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

export class StateError extends Error {}
const fail = (m) => {
  throw new StateError(m);
};

const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
function writeJson(f, v) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 1) + "\n");
  fs.renameSync(tmp, f);
}

export const repoId = (common) => crypto.createHash("sha256").update(realOf(common)).digest("hex").slice(0, 16);
const runsDir = (root, repo) => path.join(flowsDir(root), "runs", repo);
export const runFile = (root, repo, runId) => path.join(runsDir(root, repo), runId, "run.json");

/** Find a run's file by id across repos. */
export function findRun(root, runId) {
  if (!RUN_ID.test(runId ?? "")) fail("bad run id");
  const base = path.join(flowsDir(root), "runs");
  let repos = [];
  try {
    repos = fs.readdirSync(base);
  } catch {}
  for (const r of repos) {
    const f = runFile(root, r, runId);
    if (fs.existsSync(f)) return { file: f, run: readJson(f) };
  }
  fail(`no run ${runId}`);
}

function gitFacts(project, env) {
  const git = gitRunner(project, { env });
  let v;
  try {
    v = /(\d+)\.(\d+)\.(\d+)/.exec(must(git, ["version"]))?.slice(1).map(Number);
  } catch {
    fail("git isn't on PATH");
  }
  if (!v || v[0] < MIN_GIT[0] || (v[0] === MIN_GIT[0] && v[1] < MIN_GIT[1])) fail(`git ${v?.join(".")} is older than 2.31`);
  const rp = git(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"]);
  if (rp.status !== 0) fail("not a git repository");
  // path.resolve: git prints C:/x on Windows; every path the run stores is the OS's own spelling
  const [T, gitDir, common] = rp.out.toString("utf8").split("\n").map((s) => s.trim()).map((s) => (s ? path.resolve(s) : s));
  return { git: gitRunner(T, { env }), T, gitDir, common };
}

/** The refused states at size-up (03 §2.1). → [reason] */
export function refusals(git, gitDir) {
  const out = [];
  if (git(["rev-parse", "-q", "--verify", "HEAD"]).status !== 0) out.push("unborn HEAD: make a first commit");
  for (const f of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"]) if (fs.existsSync(path.join(gitDir, f))) out.push(`a ${f.replace(/_HEAD|-merge|-apply/, "").toLowerCase().replace("_", "-")} is in progress`);
  const st = git([...STATUS_ARGS]);
  if (st.status === 0 && st.out.toString("utf8").split("\0").some((r) => r.startsWith("u "))) out.push("the index has unmerged entries");
  const sparse = git(["config", "--bool", "--get", "core.sparseCheckout"]);
  if (sparse.status === 0 && sparse.out.toString("utf8").trim() === "true") out.push("a sparse checkout");
  return [...new Set(out)];
}

function backupShared(common, dir) {
  try {
    fs.copyFileSync(path.join(common, "config"), path.join(dir, "git-config.bak"));
  } catch {}
  const hooks = path.join(common, "hooks");
  if (fs.existsSync(hooks)) fs.cpSync(hooks, path.join(dir, "hooks.bak"), { recursive: true, dereference: false });
}

const opt = (args, name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const opts = (args, name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));

function load(root, runId) {
  const { file, run } = findRun(root, runId);
  const save = (r) => writeJson(file, r);
  return { file, run, save };
}

const verbs = {
  init(args, { root, env, now }) {
    const project = opt(args, "--project");
    const session = opt(args, "--session");
    const preset = opt(args, "--preset");
    const mode = opt(args, "--mode") ?? (preset === "critique" || preset === "project" ? "critique" : "workspace");
    if (!project || !path.isAbsolute(project)) fail("--project <absolute dir>");
    if (!SESSION_ID.test(session ?? "")) fail("--session <id>");
    if (!PRESETS.includes(preset)) fail(`--preset ${PRESETS.join("|")}`);
    if (!["workspace", "critique", "main-thread"].includes(mode)) fail("--mode workspace|critique|main-thread");
    const { git, T, gitDir, common } = gitFacts(project, env);
    const refused = refusals(git, gitDir);
    if (refused.length) fail(`refused: ${refused.join("; ")}`);
    const repo = repoId(common);
    const active = path.join(runsDir(root, repo), "active");
    if (fs.existsSync(active)) {
      const other = fs.readFileSync(active, "utf8").trim();
      try {
        if (LIVE.includes(findRun(root, other).run.state)) fail(`run ${other} is already running in this repository`);
      } catch (e) {
        if (e instanceof StateError && /already running/.test(e.message)) throw e;
      }
    }
    if (fs.existsSync(pointerFile(root, session))) fail("this session already has a live run");
    const runId = `r${new Date(now).toISOString().slice(2, 10).replaceAll("-", "")}-${crypto.randomBytes(4).toString("hex")}`;
    const nonce = crypto.randomBytes(12).toString("hex");
    const runDir = path.join(runsDir(root, repo), runId);
    fs.mkdirSync(path.join(runDir, "empty-hooks"), { recursive: true });
    const sub = path.relative(T, realOf(project));
    const anchor = sub && !sub.startsWith("..") ? realOf(project) : T;
    const W = path.join(anchor, ".claude", "worktrees", `flows-${runId}`);
    const ignored = git(["check-ignore", "-q", "--no-index", "--", path.relative(T, path.join(anchor, ".claude", "worktrees", "flows-probe")).replaceAll("\\", "/")]).status === 0;
    const index = must(git, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
    const run = { v: 1, runId, repo, session, preset, mode, state: "preparing", created: new Date(now).toISOString(), T, gitDir: realOf(gitDir), common: realOf(common), W, meta: mode === "critique" ? path.join(runDir, "meta") : path.join(W, META_DIR), runDir, nonce, worktreesIgnored: ignored, base: null, end0: null, endLast: null, parts: [], answer: null, applies: [] };
    writeJson(path.join(runDir, "run.json"), run);
    fs.writeFileSync(active, runId + "\n");
    const lines = baseLines({ T, stateDir: runDir, index, W, emptyHooks: path.join(runDir, "empty-hooks"), runId, worktreesIgnored: ignored });
    return { runId, T, W, meta: run.meta, worktreesIgnored: ignored, lines: { copyIndex: lines.copyIndex, add: lines.add, writeTree: lines.writeTree, commit: lines.commit("<TREE>"), ref: lines.ref("<BASE>"), worktree: lines.worktree("<BASE>") } };
  },

  base(args, { root, env }) {
    const { run, save } = load(root, opt(args, "--run"));
    const sha = opt(args, "--sha");
    if (!SHA.test(sha ?? "")) fail("--sha <full SHA>");
    if (run.state !== "preparing") fail(`the run is ${run.state}`);
    const git = gitRunner(run.T, { env });
    const ref = `refs/flows/${run.runId}/base`;
    if (git(["rev-parse", "-q", "--verify", ref]).out.toString("utf8").trim() !== sha) fail("refs/flows/<run>/base doesn't hold that SHA");
    if (git(["rev-parse", "-q", "--verify", `${ref}@{0}`]).status !== 0 || git(["rev-parse", "-q", "--verify", `${ref}@{1}`]).status === 0) fail("the base ref wasn't created once (@{0} present, @{1} absent)");
    const v = verifyTree(git, run.T, sha);
    if (!v.ok) return { ok: false, mismatches: v.mismatches.slice(0, 50) };
    backupShared(run.common, run.runDir);
    const fp = fingerprint(git, { T: run.T, common: run.common, runId: run.runId, worktreeNames: [path.basename(run.W)] });
    writeJson(path.join(run.runDir, "fingerprint-0.json"), fp);
    save({ ...run, base: sha });
    return { ok: true, skipped: v.skipped };
  },

  pointer(args, { root }) {
    const { run, save } = load(root, opt(args, "--run"));
    if (run.state !== "preparing" || !run.base) fail("set the base first (flows state base)");
    const pf = pointerFile(root, run.session);
    if (fs.existsSync(pf)) fail("the session's pointer is already set");
    const parts = opts(args, "--part");
    for (const p of parts) if (!path.isAbsolute(p) || !path.basename(p).startsWith(`flows-${run.runId}-p`)) fail(`--part ${p} isn't this run's part worktree`);
    if (run.mode !== "critique" && !fs.existsSync(run.W)) fail("the workspace doesn't exist yet");
    const writeRoots = run.mode === "critique" ? [] : [realOf(run.W), ...parts.map(realOf)];
    const ptr = checkPointer({ v: 1, runId: run.runId, session: run.session, mode: run.mode, T: run.T, common: run.common, runDir: run.runDir, meta: run.mode === "critique" ? run.meta : realOf(run.meta), writeRoots, readRoots: run.mode === "critique" ? [run.T] : [], nonce: run.nonce });
    if (run.mode === "critique") fs.mkdirSync(run.meta, { recursive: true });
    writeJson(pf, ptr);
    save({ ...run, state: "running", parts });
    return { ok: true, roots: writeRoots, meta: ptr.meta };
  },

  canary(args, { root }) {
    const { run } = load(root, opt(args, "--run"));
    const check = opt(args, "--check");
    if (!check) return { path: path.join(path.dirname(run.T), canaryName(run.runId, crypto.randomBytes(6).toString("hex"))), nonce: `guard-nonce:${run.nonce}` };
    if (path.resolve(path.dirname(check)) !== path.resolve(path.dirname(run.T)) || !path.basename(check).startsWith(canaryName(run.runId, ""))) fail("not this run's canary path");
    const existed = fs.existsSync(check);
    if (existed) fs.rmSync(check, { force: true });
    let hit = false;
    try {
      hit = fs.readFileSync(path.join(run.runDir, "guard.jsonl"), "utf8").split("\n").filter(Boolean).some((l) => JSON.parse(l).canary === true);
    } catch {}
    return { ok: hit && !existed, hit, wrote: existed };
  },

  reconcile(args, { root }) {
    const { run } = load(root, opt(args, "--run"));
    const lines = (f) => {
      try {
        return fs.readFileSync(path.join(run.runDir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
      } catch {
        return [];
      }
    };
    const decided = new Set(lines("guard.jsonl").filter((l) => l.d === "allow").map((l) => l.id));
    const ran = lines("post.jsonl");
    const unmatched = ran.filter((p) => !decided.has(p.id)).map((p) => ({ id: p.id, tool: p.tool, agent: p.agent }));
    return { ok: unmatched.length === 0, calls: ran.length, unmatched };
  },

  end(args, { root, env }) {
    const { run, save } = load(root, opt(args, "--run"));
    const to = opt(args, "--state") ?? "done";
    if (!["done", "paused", "interrupted"].includes(to)) fail("--state done|paused|interrupted");
    fs.rmSync(pointerFile(root, run.session), { force: true });
    let leak = null;
    if (to !== "paused" && run.base) {
      const git = gitRunner(run.T, { env });
      const fp = fingerprint(git, { T: run.T, common: run.common, runId: run.runId, worktreeNames: [path.basename(run.W), ...run.parts.map((p) => path.basename(p))] });
      let fp0 = {};
      try {
        fp0 = readJson(path.join(run.runDir, "fingerprint-0.json"));
      } catch {}
      leak = diffFingerprints(fp0, fp);
      writeJson(path.join(run.runDir, "leak.json"), leak);
    }
    if (to !== "paused") {
      const active = path.join(runsDir(root, run.repo), "active");
      try {
        if (fs.readFileSync(active, "utf8").trim() === run.runId) fs.rmSync(active);
      } catch {}
    }
    save({ ...run, state: to === "done" ? "unapplied" : to, ...(opt(args, "--end0") ? { end0: opt(args, "--end0") } : {}), ...(opt(args, "--end-last") ? { endLast: opt(args, "--end-last") } : {}) });
    return { ok: true, state: to === "done" ? "unapplied" : to, leak: leak && { added: leak.added.length, removed: leak.removed.length, changed: leak.changed.length, keys: [...leak.added, ...leak.removed, ...leak.changed].slice(0, 40) } };
  },

  answer(args, { root }) {
    const { run, save } = load(root, opt(args, "--run"));
    const choice = opt(args, "--choice");
    if (!["apply", "apply-merge", "show", "not-now"].includes(choice)) fail("--choice apply|apply-merge|show|not-now");
    if (!["unapplied", "done"].includes(run.state)) fail(`the run is ${run.state}`);
    save({ ...run, answer: { choice, at: new Date().toISOString() } });
    return { ok: true };
  },

  models(args, { root }) {
    const { run } = load(root, opt(args, "--run"));
    const dir = opt(args, "--transcripts");
    if (!dir || !path.isAbsolute(dir)) fail("--transcripts <absolute dir>");
    return usedModels(dir, opt(args, "--session") ?? "unknown", { runId: run.runId });
  },

  verify(args, { root, env }) {
    const { run } = load(root, opt(args, "--run"));
    const name = opt(args, "--ref");
    if (!/^(base|end-\d{1,3}|part-\d{1,3})$/.test(name ?? "")) fail("--ref base|end-N|part-N");
    const dir = opt(args, "--root") ?? (name === "base" ? run.T : run.W);
    const allowed = [run.T, run.W, ...run.parts].map((p) => realOf(p));
    if (!allowed.includes(realOf(dir))) fail("--root must be the run's tree, workspace or a part");
    const git = gitRunner(dir, { env });
    const sha = git(["rev-parse", "-q", "--verify", `refs/flows/${run.runId}/${name}`]).out.toString("utf8").trim();
    if (!SHA.test(sha)) fail(`no ref ${name}`);
    const v = verifyTree(git, dir, sha);
    return { ok: v.ok, sha, mismatches: v.mismatches.slice(0, 50) };
  },
};

/** The CLI entry: `flows state <verb> …` → exit code. */
export function stateMain(argv, { write = (s) => process.stdout.write(s), env = process.env, root = adRoot({ env }), now = Date.now() } = {}) {
  const [verb, ...args] = argv;
  if (!Object.hasOwn(verbs, verb)) {
    write(`flows-state: error unknown verb (${Object.keys(verbs).join(", ")})\n`);
    return 2;
  }
  try {
    const out = verbs[verb](args, { root, env, now });
    write(JSON.stringify(out) + "\n");
    return 0;
  } catch (e) {
    write(`flows-state: error ${String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 300)}\n`);
    return 2;
  }
}


/**
 * `flows-pointer-check --run <id> --root <dir>` (read-only; a run agent's first step): is there a
 * live pointer for this run whose roots include <dir>, and is the run running? Exit 0 or 3.
 */
export function pointerCheckMain(args, { write = (s) => process.stdout.write(s), env = process.env, root = adRoot({ env }) } = {}) {
  const runId = opt(args, "--run");
  const dir = opt(args, "--root");
  const no = (why) => (write(`flows-pointer-check: no (${why})\n`), 3);
  if (!RUN_ID.test(runId ?? "") || !dir || !path.isAbsolute(dir)) return no("--run <id> --root <absolute dir>");
  let names = [];
  try {
    names = fs.readdirSync(path.join(flowsDir(root), "sessions"));
  } catch {}
  for (const n of names) {
    let ptr;
    try {
      ptr = checkPointer(readJson(path.join(flowsDir(root), "sessions", n)));
    } catch {
      continue;
    }
    if (ptr.runId !== runId) continue;
    const want = realOf(dir);
    if (![...ptr.writeRoots, ...(ptr.readRoots ?? [])].some((r) => r === want)) return no("that folder isn't one of the run's roots");
    try {
      if (findRun(root, runId).run.state !== "running") return no("the run isn't running");
    } catch {
      return no("no run state");
    }
    write(`flows-pointer-check: ok ${runId}\n`);
    return 0;
  }
  return no("no live pointer for that run");
}
