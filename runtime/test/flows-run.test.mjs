// F1b: the run mechanics end to end on fixture repos (plugin-skills-workflows 03 §2.1, §10;
// 05 §F1b "the run-mechanics tests in 03 §10"), with the flows-run CI findings as requirements:
//   - sandboxed: .git/config can't be written (Seatbelt) → the fixture holds `.git/config.lock`
//     as a folder, so any config write fails, and .git/hooks is read-only; every run line must
//     still work (settings travel as -c);
//   - Git for Windows: a variant with core.symlinks=false and core.filemode=false in the repo.
// The main thread's lines come from `flows state init`; each run agent's line goes through the
// guard as a subagent call before it runs; the package code verifies, fingerprints and applies.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stateMain } from "../src/flows/state.mjs";
import { guardMain, pointerFile } from "../src/flows/guard.mjs";
import { snapshotLines, runDiffLine, integrateLines } from "../src/flows/templates.mjs";
import { applyMain } from "../src/flows/apply.mjs";

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "flows-run-")));
process.on("exit", () => {
  for (const d of fs.readdirSync(tmp, { recursive: true }).filter((p) => p.endsWith("hooks"))) try { fs.chmodSync(path.join(tmp, d), 0o755); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
});
const EMPTY_TEMPLATE = path.join(tmp, "empty-template");
fs.mkdirSync(EMPTY_TEMPLATE);
const ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(tmp, "no-global"), GIT_TEMPLATE_DIR: EMPTY_TEMPLATE, HOME: tmp };
for (const k of Object.keys(ENV)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|CONFIG_COUNT|CONFIG_KEY_\d+|CONFIG_VALUE_\d+)$/.test(k)) delete ENV[k];
// No auto maintenance or gc: detached, they write into a fixture .git a test compares.
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "maintenance.auto=false", "-c", "gc.auto=0", ...args], { cwd, env: ENV, stdio: ["ignore", "pipe", "pipe"] }).toString("utf8").trim();
const sh = (line, cwd) => execFileSync("bash", ["-c", line], { cwd, env: ENV, stdio: ["ignore", "pipe", "pipe"] }).toString("utf8").trim();
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");

function state(root, ...args) {
  let out = "";
  const code = stateMain(args, { write: (s) => (out += s), env: { ...ENV, AD_ROOT: root }, root });
  if (code !== 0) return { error: out.trim() };
  return JSON.parse(out);
}

/** The awkward fixture (s-run.sh's, as a user's repo); `win` sets Git-for-Windows semantics. */
function fixture(name, { win = false } = {}) {
  const T = path.join(tmp, name);
  fs.mkdirSync(T, { recursive: true });
  git(T, "init", "-q", "-b", "main");
  if (win) {
    git(T, "config", "core.symlinks", "false");
    git(T, "config", "core.filemode", "false");
  }
  fs.writeFileSync(path.join(T, "a.txt"), "alpha\n");
  fs.writeFileSync(path.join(T, "keep.txt"), "keep\n");
  fs.writeFileSync(path.join(T, "lines.txt"), Array.from({ length: 20 }, (_, i) => i + 1).join("\n") + "\n");
  fs.writeFileSync(path.join(T, "skipme.txt"), "skip\n");
  fs.writeFileSync(path.join(T, "crlf.txt"), "line1\r\nline2\r\n");
  fs.writeFileSync(path.join(T, "bin.dat"), crypto.randomBytes(2048));
  fs.writeFileSync(path.join(T, ".gitignore"), "node_modules/\n.env\n.claude/worktrees/\n");
  git(T, "add", "-A");
  // a real link entry on every host: the blob holds the target, the mode is 120000
  const oid = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: T, env: ENV, input: "a.txt" }).toString().trim();
  git(T, "update-index", "--add", "--cacheinfo", `120000,${oid},link.txt`);
  git(T, "commit", "-q", "-m", "init");
  git(T, "checkout", "--", "link.txt");
  fs.mkdirSync(path.join(T, ".husky"));
  fs.writeFileSync(path.join(T, ".husky", "post-checkout"), `#!/bin/sh\ntouch "${tmp}/HUSKY-RAN-${name}"\n`, { mode: 0o755 });
  git(T, "config", "core.hooksPath", ".husky");
  git(T, "update-index", "--skip-worktree", "skipme.txt");
  fs.appendFileSync(path.join(T, "keep.txt"), "user stash\n");
  git(T, "stash", "-q");
  fs.appendFileSync(path.join(T, "a.txt"), "staged\n");
  git(T, "add", "a.txt");
  fs.appendFileSync(path.join(T, "a.txt"), "unstaged\n");
  fs.writeFileSync(path.join(T, "new-untracked.txt"), "untracked\n");
  fs.mkdirSync(path.join(T, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(T, "node_modules", "pkg", "index.js"), "dep\n");
  fs.writeFileSync(path.join(T, ".env"), "SECRET=1\n");
  fs.writeFileSync(path.join(T, "skipme.txt"), "skip changed locally\n");
  // the sandbox: no config writes, no hook writes from here on
  fs.mkdirSync(path.join(T, ".git", "config.lock"));
  fs.mkdirSync(path.join(T, ".git", "hooks"), { recursive: true });
  fs.chmodSync(path.join(T, ".git", "hooks"), 0o555);
  return T;
}

const agentPayload = (sid, command) => JSON.stringify({ session_id: sid, agent_id: "a1b2c3", agent_type: "flow:tester", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: `t-${crypto.randomBytes(3).toString("hex")}` });

/** Run a line as a run agent: through the guard first, then bash (cwd = the main folder). */
async function agentRun(root, sid, line, T) {
  const out = await guardMain(agentPayload(sid, line), { root });
  assert.equal(out, "", `the guard denied a run line: ${line}\n${out}`);
  return sh(line, T);
}

/** The run agent's snapshot of `root` as refs/flows/<run>/<name>. → commit SHA */
async function snapshot(adr, sid, T, { root, meta, runId, name, parent }) {
  const s = snapshotLines({ root, meta, runId, name, parent });
  const tmpl = s.fill("0".repeat(40), "0".repeat(40));
  await agentRun(adr, sid, tmpl[0], T);
  await agentRun(adr, sid, tmpl[1], T);
  const tree = await agentRun(adr, sid, tmpl[2], T);
  const [, , , commitLine] = s.fill(tree, "0".repeat(40));
  const commit = await agentRun(adr, sid, commitLine, T);
  await agentRun(adr, sid, s.fill(tree, commit)[4], T);
  return commit;
}

async function fullRun(name, { win = false } = {}) {
  const T = fixture(name, { win });
  const adr = path.join(tmp, `ad-${name}`);
  const sid = `sess-${name}`;
  const idx = path.join(T, ".git", "index");
  const idxSha = sha(idx);
  const stash0 = git(T, "rev-parse", "refs/stash");
  const cfgSha = sha(path.join(T, ".git", "config"));

  // ---- main thread: init, base snapshot, verify, workspace, pointer
  const init = state(adr, "init", "--project", T, "--session", sid, "--preset", "iterate");
  assert.ok(init.runId, JSON.stringify(init));
  const { runId, W, meta: M, lines } = init;
  assert.equal(state(adr, "init", "--project", T, "--session", "other", "--preset", "build").error?.includes("already running"), true, "one running run per repo");
  sh(lines.copyIndex, T);
  // the 6 MB untracked file is left out by a literal exclude (size-up lists it)
  sh(lines.add, T);
  const tree = sh(lines.writeTree, T);
  const base = sh(lines.commit.replace("<TREE>", tree), T);
  sh(lines.ref.replace("<BASE>", base), T);
  assert.equal(sha(idx), idxSha, "base: the real index is byte-identical");
  assert.equal(git(T, "rev-parse", "refs/stash"), stash0, "base: the stash is untouched");
  assert.match(git(T, "cat-file", "-p", `${base}:a.txt`), /unstaged/);
  assert.equal(git(T, "cat-file", "-e", `${base}:new-untracked.txt`) === "", true);
  assert.throws(() => git(T, "cat-file", "-e", `${base}:.env`));
  assert.throws(() => git(T, "cat-file", "-e", `${base}:node_modules/pkg/index.js`));
  assert.equal(git(T, "cat-file", "-p", `${base}:skipme.txt`), "skip", "skip-worktree keeps HEAD's content");
  assert.equal(git(T, "ls-tree", base, "link.txt").slice(0, 6), "120000", "the link stays a link, also with core.symlinks=false");
  const objBefore = git(T, "count-objects", "-v");
  const b = state(adr, "base", "--run", runId, "--sha", base);
  assert.equal(b.ok, true, JSON.stringify(b));
  assert.equal(git(T, "count-objects", "-v"), objBefore, "verify wrote no objects");
  assert.match(state(adr, "base", "--run", runId, "--sha", "f".repeat(40)).error, /doesn't hold/);
  sh(lines.worktree.replace("<BASE>", base), T);
  assert.equal(git(W, "rev-parse", "HEAD"), base);
  assert.equal(fs.existsSync(path.join(tmp, `HUSKY-RAN-${name}`)), false, "the user's checkout hooks did not run");
  fs.cpSync(path.join(T, "node_modules"), path.join(W, "node_modules"), { recursive: true });
  fs.mkdirSync(M, { recursive: true });
  const ptr = state(adr, "pointer", "--run", runId);
  assert.equal(ptr.ok, true, JSON.stringify(ptr));
  assert.ok(fs.existsSync(pointerFile(adr, sid)));

  // ---- run agents: pointer check, end-0, edits, end-1, run.diff
  let pc = "";
  const { pointerCheckMain } = await import("../src/flows/state.mjs");
  assert.equal(pointerCheckMain(["--run", runId, "--root", W], { write: (s) => (pc += s), root: adr }), 0, pc);
  assert.equal(pointerCheckMain(["--run", runId, "--root", T], { write: () => {}, root: adr }), 3, "a forged root is refused");
  const end0 = await snapshot(adr, sid, T, { root: W, meta: M, runId, name: "end-0", parent: base });
  fs.appendFileSync(path.join(W, "keep.txt"), "run edit\n");
  fs.writeFileSync(path.join(W, "created.txt"), "created\n");
  fs.rmSync(path.join(W, "crlf.txt"));
  fs.appendFileSync(path.join(W, "bin.dat"), crypto.randomBytes(512));
  fs.appendFileSync(path.join(W, "a.txt"), "run a\n");
  fs.chmodSync(path.join(W, "a.txt"), 0o755);
  fs.writeFileSync(path.join(W, "clash.txt"), "conflict-run\n");
  const end1 = await snapshot(adr, sid, T, { root: W, meta: M, runId, name: "end-1", parent: base });
  await agentRun(adr, sid, runDiffLine({ root: W, meta: M, from: end0, to: end1 }), T);
  const diff = fs.readFileSync(path.join(M, "run.diff"), "utf8");
  assert.match(diff, /GIT binary patch/);
  // Git for Windows sets core.filemode=false in every new repo: the same as the win variant
  const filemode = win ? false : execFileSync("git", ["config", "--bool", "core.filemode"], { cwd: T, env: ENV }).toString().trim() !== "false";
  if (!filemode) assert.doesNotMatch(diff, /^new mode 100755/m, "core.filemode=false: run diffs carry no mode changes (stated)");
  else assert.match(diff, /^new mode 100755/m);
  // a stray line is denied, and the meta folder isn't in any snapshot
  assert.notEqual(await guardMain(agentPayload(sid, `git -C "${W}" stash`), { root: adr }), "");
  assert.notEqual(await guardMain(agentPayload(sid, `cd "${W}" && git status`), { root: adr }), "");
  assert.throws(() => git(T, "cat-file", "-e", `${end1}:.flows-meta/run.diff`));
  assert.equal(state(adr, "verify", "--run", runId, "--ref", "end-1").ok, true);

  // ---- the user keeps working
  fs.appendFileSync(path.join(T, "a.txt"), "user edit during run\n");
  fs.writeFileSync(path.join(T, "clash.txt"), "user created clash\n");

  // ---- end: clear the pointer, the leak check
  const end = state(adr, "end", "--run", runId, "--end0", end0, "--end-last", end1);
  assert.equal(end.ok, true, JSON.stringify(end));
  assert.ok(end.leak.keys.includes("file:a.txt") && end.leak.keys.includes("file:clash.txt"), JSON.stringify(end.leak));
  assert.ok(!end.leak.keys.some((k) => k.startsWith("git:") || k.startsWith("ref:") || k === "stash-log"), `no shared git state moved: ${JSON.stringify(end.leak)}`);
  assert.equal(fs.existsSync(pointerFile(adr, sid)), false);
  assert.equal(await guardMain(agentPayload(sid, "rm -rf /"), { root: adr }), "", "no pointer: the guard is silent");

  // ---- Apply (needs the recorded answer), with a held index.lock
  let ap = "";
  assert.equal(await applyMain([runId], { write: (s) => (ap = s), env: { ...ENV, AD_ROOT: adr } }), 2);
  assert.match(ap, /no recorded Apply answer/);
  assert.equal(state(adr, "answer", "--run", runId, "--choice", "apply").ok, true);
  fs.writeFileSync(path.join(T, ".git", "index.lock"), "");
  const before = { link: fs.lstatSync(path.join(T, "link.txt")).isSymbolicLink() };
  assert.equal(await applyMain([runId], { write: (s) => (ap = s), env: { ...ENV, AD_ROOT: adr } }), 0, ap);
  fs.rmSync(path.join(T, ".git", "index.lock"));
  const res = JSON.parse(ap);
  assert.match(fs.readFileSync(path.join(T, "keep.txt"), "utf8"), /run edit/);
  assert.ok(fs.existsSync(path.join(T, "created.txt")));
  assert.equal(fs.existsSync(path.join(T, "crlf.txt")), false);
  assert.equal(sha(path.join(T, "bin.dat")), crypto.createHash("sha256").update(execFileSync("git", ["cat-file", "--filters", `${end1}:bin.dat`], { cwd: T, env: ENV })).digest("hex"));
  assert.ok(res.skipped.some((s) => s.path === "a.txt") && /user edit during run/.test(fs.readFileSync(path.join(T, "a.txt"), "utf8")));
  assert.ok(res.skipped.some((s) => s.path === "clash.txt") && /user created/.test(fs.readFileSync(path.join(T, "clash.txt"), "utf8")));
  assert.equal(sha(idx), idxSha, "Apply: the index is untouched");
  assert.equal(git(T, "rev-parse", "refs/stash"), stash0, "Apply: the stash is untouched");
  assert.equal(fs.readFileSync(path.join(T, "node_modules", "pkg", "index.js"), "utf8"), "dep\n");
  assert.equal(fs.lstatSync(path.join(T, "link.txt")).isSymbolicLink(), before.link);
  assert.equal(sha(path.join(T, ".git", "config")), cfgSha, "no config write anywhere in the run");

  // ---- undo: restores what Apply wrote, leaves what the user changed since
  fs.appendFileSync(path.join(T, "created.txt"), "user edit after apply\n");
  assert.equal(await applyMain(["--undo", runId], { write: (s) => (ap = s), env: { ...ENV, AD_ROOT: adr } }), 0, ap);
  const u = JSON.parse(ap);
  assert.doesNotMatch(fs.readFileSync(path.join(T, "keep.txt"), "utf8"), /run edit/);
  assert.equal(fs.readFileSync(path.join(T, "crlf.txt"), "utf8"), "line1\r\nline2\r\n");
  assert.ok(u.left.includes("created.txt") && /after apply/.test(fs.readFileSync(path.join(T, "created.txt"), "utf8")));
  assert.equal(sha(idx), idxSha);

  // ---- clean-up keeps refs
  sh(`git -C "${T}" worktree remove --force "${W}"`, T);
  assert.ok(git(T, "rev-parse", "-q", "--verify", `refs/flows/${runId}/end-1`));
  assert.ok(git(T, "rev-parse", "-q", "--verify", `refs/flows/${runId}/pre-apply-1`));
  return { T, adr, runId, base };
}

test("the run mechanics, sandboxed (no config or hook writes)", async () => {
  await fullRun("posix");
});

test("the run mechanics on Git-for-Windows semantics (core.symlinks=false, core.filemode=false)", async () => {
  await fullRun("winlike", { win: true });
});

test("the leak check catches a stray stash drop and config change that got past the guard", async () => {
  const T = fixture("leak");
  fs.rmSync(path.join(T, ".git", "config.lock"), { recursive: true });
  const adr = path.join(tmp, "ad-leak");
  const { runId, W, lines } = state(adr, "init", "--project", T, "--session", "s-leak", "--preset", "build");
  sh(lines.copyIndex, T);
  sh(lines.add, T);
  const base = sh(lines.commit.replace("<TREE>", sh(lines.writeTree, T)), T);
  sh(lines.ref.replace("<BASE>", base), T);
  assert.equal(state(adr, "base", "--run", runId, "--sha", base).ok, true);
  sh(lines.worktree.replace("<BASE>", base), T);
  state(adr, "pointer", "--run", runId);
  git(W, "stash", "drop", "-q");
  git(W, "config", "flows.stray", "yes");
  const end = state(adr, "end", "--run", runId);
  assert.ok(end.leak.keys.includes("stash-log"), JSON.stringify(end.leak));
  assert.ok(end.leak.keys.includes("git:config"), JSON.stringify(end.leak));
});

test("parts: a part worktree from base, a part snapshot, the integrator's lines", async () => {
  const T = fixture("parts");
  const adr = path.join(tmp, "ad-parts");
  const sid = "s-parts";
  const { runId, W, meta: M, lines } = state(adr, "init", "--project", T, "--session", sid, "--preset", "parallel");
  sh(lines.copyIndex, T);
  sh(lines.add, T);
  const base = sh(lines.commit.replace("<TREE>", sh(lines.writeTree, T)), T);
  sh(lines.ref.replace("<BASE>", base), T);
  state(adr, "base", "--run", runId, "--sha", base);
  sh(lines.worktree.replace("<BASE>", base), T);
  const P1 = `${W}-p1`;
  const fwd = (p) => p.replaceAll("\\", "/"); // the lines spell Windows paths with forward slashes
  sh(lines.worktree.replace("<BASE>", base).replace(`"${fwd(W)}"`, `"${fwd(P1)}"`), T);
  fs.mkdirSync(M, { recursive: true });
  assert.equal(state(adr, "pointer", "--run", runId, "--part", P1).ok, true);
  fs.writeFileSync(path.join(P1, "lines.txt"), fs.readFileSync(path.join(P1, "lines.txt"), "utf8").replace(/^1\n/, "part edit\n"));
  const part = await snapshot(adr, sid, T, { root: P1, meta: M, runId, name: "part-1", parent: base });
  await agentRun(adr, sid, `git -C "${P1}" diff --binary --no-color --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ ${base} ${part} -- lines.txt > "${M}/part-1.diff"`, T);
  fs.appendFileSync(path.join(W, "lines.txt"), "setup touched\n");
  for (const l of integrateLines({ root: W, diff: `${M}/part-1.diff`, paths: ["lines.txt"] })) await agentRun(adr, sid, l, T);
  const merged = fs.readFileSync(path.join(W, "lines.txt"), "utf8");
  assert.match(merged, /part edit/);
  assert.match(merged, /setup touched/);
  assert.notEqual(await guardMain(agentPayload(sid, `git -C "${W}-p2" status`), { root: adr }), "", "a part that isn't the run's");
});

test("refused states at init", () => {
  const adr = path.join(tmp, "ad-refused");
  const unborn = path.join(tmp, "unborn");
  fs.mkdirSync(unborn);
  git(unborn, "init", "-q");
  assert.match(state(adr, "init", "--project", unborn, "--session", "s1", "--preset", "build").error, /unborn/);
  const notRepo = path.join(tmp, "plain");
  fs.mkdirSync(notRepo);
  assert.match(state(adr, "init", "--project", notRepo, "--session", "s2", "--preset", "build").error, /not a git repository/);
  const merging = fixture("merging");
  fs.rmSync(path.join(merging, ".git", "config.lock"), { recursive: true });
  fs.writeFileSync(path.join(merging, ".git", "MERGE_HEAD"), git(merging, "rev-parse", "HEAD") + "\n");
  assert.match(state(adr, "init", "--project", merging, "--session", "s3", "--preset", "build").error, /merge/);
  fs.rmSync(path.join(merging, ".git", "MERGE_HEAD"));
  git(merging, "config", "core.sparseCheckout", "true");
  assert.match(state(adr, "init", "--project", merging, "--session", "s4", "--preset", "build").error, /sparse/);
  assert.match(state(adr, "init", "--project", merging, "--session", "s5", "--preset", "deploy").error, /--preset/);
});

test("the canary and reconciliation", async () => {
  const T = fixture("canary");
  const adr = path.join(tmp, "ad-canary");
  const sid = "s-canary";
  const { runId, lines } = state(adr, "init", "--project", T, "--session", sid, "--preset", "build");
  sh(lines.copyIndex, T);
  sh(lines.add, T);
  const base = sh(lines.commit.replace("<TREE>", sh(lines.writeTree, T)), T);
  sh(lines.ref.replace("<BASE>", base), T);
  state(adr, "base", "--run", runId, "--sha", base);
  sh(lines.worktree.replace("<BASE>", base), T);
  state(adr, "pointer", "--run", runId);
  const c = state(adr, "canary", "--run", runId);
  assert.equal(state(adr, "canary", "--run", runId, "--check", c.path).ok, false, "no hit yet: the guard isn't proven");
  const out = await guardMain(JSON.stringify({ session_id: sid, agent_id: "a9", tool_name: "Write", tool_input: { file_path: c.path, content: "x" }, tool_use_id: "c1" }), { root: adr });
  assert.ok(JSON.parse(out).hookSpecificOutput.permissionDecisionReason.includes(c.nonce));
  assert.equal(state(adr, "canary", "--run", runId, "--check", c.path).ok, true);
  // a hook that never ran: the post log has a call the guard never decided
  const { postMain } = await import("../src/flows/guard.mjs");
  postMain(JSON.stringify({ session_id: sid, agent_id: "a9", tool_name: "Bash", tool_input: { command: "x" }, tool_use_id: "never-seen", hook_event_name: "PostToolUse" }), { root: adr });
  const r = state(adr, "reconcile", "--run", runId);
  assert.equal(r.ok, false);
  assert.deepEqual(r.unmatched.map((u) => u.id), ["never-seen"]);
});

test("bin/flows-apply is refused while the run is live, and to agents", async () => {
  const T = fixture("live");
  const adr = path.join(tmp, "ad-live");
  const { runId, lines } = state(adr, "init", "--project", T, "--session", "s-live", "--preset", "build");
  sh(lines.copyIndex, T);
  sh(lines.add, T);
  const base = sh(lines.commit.replace("<TREE>", sh(lines.writeTree, T)), T);
  sh(lines.ref.replace("<BASE>", base), T);
  state(adr, "base", "--run", runId, "--sha", base);
  sh(lines.worktree.replace("<BASE>", base), T);
  state(adr, "pointer", "--run", runId);
  let out = "";
  assert.equal(await applyMain([runId], { write: (s) => (out = s), env: { ...ENV, AD_ROOT: adr } }), 2);
  assert.match(out, /running/);
  assert.notEqual(await guardMain(agentPayload("s-live", `cd "${T}/.claude/worktrees/flows-${runId}" && flows-apply ${runId}`), { root: adr }), "");
});
