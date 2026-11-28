// F1b: the flows run guard (plugin-skills-workflows 03 §2.1, §10; FD40, FD41; 05 §F1b).
// Denies a run agent's stray Edit and Bash, allows the snapshot lines in the `git -C "<own
// root>"` form, denies a `-C` naming any other path and a `cd … && git` line; outside a run it
// prints nothing; inside one it denies on an internal error; the canary carries the nonce; the
// post hook's log reconciles against the guard's. Payloads are the shapes Claude Code 2.1.332
// sent in the S-SUBHOOK spike (fixtures/flows/pretooluse-*.json).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { realOf, guardMain, postMain, pointerFile, canaryName, decide, checkPointer, recordHostVersion, hostFile } from "../src/flows/guard.mjs";
import { screenBash, tokenize } from "../src/flows/bash-screen.mjs";
import { snapshotLines, runDiffLine, integrateLines } from "../src/flows/templates.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, "fixtures", "flows");
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "flows-guard-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

const T = path.join(tmp, "proj");
const W = path.join(T, ".claude", "worktrees", "flows-run123abc");
const P1 = path.join(T, ".claude", "worktrees", "flows-run123abc-p1");
const M = path.join(W, ".flows-meta");
const ROOT = path.join(tmp, "ad");
const RUN_DIR = path.join(ROOT, "flows", "runs", "repo1", "run123abc");
for (const d of [M, P1, RUN_DIR, path.join(T, "src")]) fs.mkdirSync(d, { recursive: true });
const SHA = "a".repeat(40);
const SHA2 = "b".repeat(40);
const NONCE = "0123456789abcdef0123";

const pointer = (extra = {}) => ({ v: 1, runId: "run123abc", session: "s-1", mode: "workspace", T, runDir: RUN_DIR, meta: M, writeRoots: [W, P1], readRoots: [], nonce: NONCE, ...extra });
const ctx = (p = pointer()) => ({ writeRoots: p.writeRoots, readRoots: p.readRoots, meta: p.meta, tmp: fs.realpathSync.native(os.tmpdir()), protect: [p.T], home: os.homedir(), platform: process.platform, runId: p.runId, real: realOf, toolchain: [] });

const payload = (tool, input, extra = {}) => ({ session_id: "s-1", transcript_path: path.join(tmp, "t.jsonl"), cwd: T, permission_mode: "default", agent_id: "ae8721d1e77aba734", agent_type: "flow:implementer", hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: "toolu_x1", ...extra });
const setPointer = (p = pointer()) => {
  fs.mkdirSync(path.dirname(pointerFile(ROOT, "s-1")), { recursive: true });
  fs.writeFileSync(pointerFile(ROOT, "s-1"), JSON.stringify(p));
};
const clearPointer = () => fs.rmSync(pointerFile(ROOT, "s-1"), { force: true });
const run = (pl, p) => {
  if (p !== undefined) setPointer(p);
  return guardMain(JSON.stringify(pl), { root: ROOT });
};
const denied = (out) => out !== "" && JSON.parse(out).hookSpecificOutput.permissionDecision === "deny";

// ------------------------------------------------------------- the Bash screen

const ALLOW = [
  ...snapshotLines({ root: W, meta: M, runId: "run123abc", name: "end-1", parent: SHA }).fill(SHA2, SHA),
  ...snapshotLines({ root: P1, meta: M, runId: "run123abc", name: "part-1", parent: SHA }).fill(SHA2, SHA),
  runDiffLine({ root: W, meta: M, from: SHA, to: SHA2 }),
  ...integrateLines({ root: W, diff: `${M}/part-1.diff`, paths: ["src/a.js"] }),
  `git -C "${W}" status --porcelain`,
  `git -C "${W}" diff --stat ${SHA} ${SHA2} | head -20`,
  `git -C "${W}" log --oneline -5`,
  `cd "${W}" && npm test`,
  `cd "${W}" && npm test 2>&1 | tail -40`,
  `cd "${W}" && ls src && cat src/a.js > /dev/null`,
  `cd "${W}" && cd src && ls`,
  `cd "${W}" && node --test test/x.test.mjs > "${M}/checks.txt" 2>&1`,
  `cd "${W}" && NODE_ENV=test npx vitest run`,
  `cd "${W}" && rm -rf "${W}/dist"`,
  `cd "${P1}" && make check`,
  `cd "${W}" && timeout 120 npm test`,
  `cd "${W}" && grep -rn 'TODO' src # find todos`,
];

const DENY = [
  ["cd … && git", `cd "${W}" && git status`],
  ["cd … ; git", `cd "${W}"; git status`],
  ["git without -C", "git status"],
  ["-C naming T", `git -C "${T}" status`],
  ["-C naming another path", `git -C "/tmp" status`],
  ["second -C", `git -C "${W}" -C "${T}" status`],
  ["--git-dir", `git -C "${W}" --git-dir="${T}/.git" status`],
  ["--work-tree", `git -C "${W}" --work-tree="${T}" status`],
  ["GIT_DIR", `GIT_DIR="${T}/.git" git -C "${W}" status`],
  ["GIT_WORK_TREE", `env GIT_WORK_TREE="${T}" git -C "${W}" status`],
  ["foreign GIT_INDEX_FILE", `env GIT_INDEX_FILE="${T}/.git/index" git -C "${W}" write-tree`],
  ["stash", `git -C "${W}" stash`],
  ["stash list", `git -C "${W}" stash list`],
  ["config write", `git -C "${W}" config core.hooksPath x`],
  ["branch", `git -C "${W}" branch evil`],
  ["tag", `git -C "${W}" tag v1`],
  ["checkout", `git -C "${W}" checkout main`],
  ["switch", `git -C "${W}" switch main`],
  ["push", `git -C "${W}" push origin HEAD`],
  ["fetch", `git -C "${W}" fetch`],
  ["reflog", `git -C "${W}" reflog expire --all`],
  ["gc", `git -C "${W}" gc`],
  ["worktree", `git -C "${W}" worktree add /tmp/x`],
  ["clean", `git -C "${W}" clean -fdx`],
  ["reset", `git -C "${W}" reset --hard`],
  ["commit", `git -C "${W}" commit -m x`],
  ["update-ref outside the template", `git -C "${W}" update-ref refs/heads/main ${SHA}`],
  ["update-ref moving a ref", `git -C "${W}" update-ref --create-reflog refs/flows/run123abc/end-1 ${SHA} ${SHA2}`],
  ["update-ref another run", `git -C "${W}" update-ref --create-reflog refs/flows/other12345/end-1 ${SHA} ""`],
  ["update-ref base", `git -C "${W}" update-ref --create-reflog refs/flows/run123abc/base ${SHA} ""`],
  ["-c other than identity", `git -C "${W}" -c core.hooksPath=/tmp commit-tree -m x ${SHA}`],
  ["-c on another subcommand", `git -C "${W}" -c user.name=flows -c user.email=flows@invalid status`],
  ["--output", `git -C "${W}" diff --output=/tmp/x`],
  ["--ext-diff", `git -C "${W}" diff --ext-diff`],
  ["hash-object -w", `git -C "${W}" hash-object -w x`],
  ["read-tree on the real index", `git -C "${W}" read-tree HEAD`],
  ["apply --unsafe-paths", `git -C "${W}" apply --unsafe-paths "${M}/x.diff"`],
  ["no anchor", "npm test"],
  ["anchor at T", `cd "${T}" && npm test`],
  ["anchor not followed by &&", `cd "${W}"; npm test`],
  ["later cd absolute", `cd "${W}" && cd /tmp && ls`],
  ["later cd out", `cd "${W}" && cd ../../.. && ls`],
  ["cd -", `cd "${W}" && cd - && ls`],
  ["pushd", `cd "${W}" && pushd src`],
  ["write outside", `cd "${W}" && echo x > "${T}/src/a.js"`],
  ["climb with ..", `cd "${W}" && echo x > ../../../src/a.js`],
  ["rm via ..", `cd "${W}" && rm -rf ../../../src`],
  ["absolute path outside", `cd "${W}" && cp x "${T}/src/"`],
  ["into .git", `cd "${W}" && cp x "${T}/.git/hooks/pre-commit"`],
  ["$VAR", `cd "${W}" && echo x > $HOME/x`],
  ["$OLDPWD", `cd "${W}" && cd $OLDPWD`],
  ["command substitution", `cd "${W}" && echo $(git -C "${T}" stash)`],
  ["backticks", `cd "${W}" && echo \`id\``],
  ["subshell", `cd "${W}" && (cd "${T}" && ls)`],
  ["background", `cd "${W}" && sleep 9 &`],
  ["here-doc", `cd "${W}" && cat <<EOF > x\nhi\nEOF`],
  ["eval", `cd "${W}" && eval ls`],
  ["sh -c", `cd "${W}" && bash -c "git -C ${T} stash"`],
  ["xargs", `cd "${W}" && echo . | xargs git status`],
  ["find -exec", `cd "${W}" && find . -exec git stash \\;`],
  ["git inside a cd line", `cd "${W}" && ls && git -C "${W}" status`],
  ["flows-apply", `cd "${W}" && flows-apply run123abc`],
  ["flows state", `cd "${W}" && node "/x/server/flows.mjs" state set --run run123abc`],
  ["~ outside", `cd "${W}" && cat ~/.ssh/id_rsa > x`],
  ["home dotfile", `cd "${W}" && echo x >> ~/.bashrc`],
  ["export GIT_DIR", `cd "${W}" && export GIT_DIR=/x`],
  ["a non-git command in a git line", `git -C "${W}" status && rm -rf "${T}/src"`],
];

test("the screen allows the snapshot lines and anchored work", () => {
  for (const line of ALLOW) assert.equal(screenBash(line, ctx()), null, line);
});

test("the screen denies each stray shape", () => {
  for (const [name, line] of DENY) assert.notEqual(screenBash(line, ctx()), null, `${name}: ${line}`);
});

test("a read-only root (critique) takes git read lines only", () => {
  const p = pointer({ mode: "critique", writeRoots: [], readRoots: [T] });
  assert.equal(screenBash(`git -C "${T}" log -3`, ctx(p)), null);
  assert.equal(screenBash(`git -C "${T}" grep -n foo`, ctx(p)), null);
  assert.notEqual(screenBash(`git -C "${T}" add -A`, ctx(p)), null);
  assert.notEqual(screenBash(`cd "${T}" && rm x`, ctx(p)), null);
  assert.notEqual(screenBash(`git -C "${T}" apply x.diff`, ctx(p)), null);
});

test("a tracked symlink can't point a write outside", { skip: process.platform === "win32" }, () => {
  fs.symlinkSync(path.join(T, "src"), path.join(W, "escape"));
  assert.notEqual(screenBash(`cd "${W}" && echo x > "${W}/escape/a.js"`, ctx()), null);
  assert.notEqual(screenBash(`cd "${W}/escape" && ls`, ctx()), null);
  fs.rmSync(path.join(W, "escape"));
});

test("tokenize keeps quoting and refuses what it doesn't model", () => {
  const [c] = tokenize(`git -C "/a b" log --format='%H %s'`);
  assert.deepEqual(c.words.map((w) => w.t), ["git", "-C", "/a b", "log", "--format=%H %s"]);
  for (const bad of ["echo $(x)", "echo `x`", "a & b", "cat <<X", "diff <(a) b", "echo 'x"]) assert.throws(() => tokenize(bad), undefined, bad);
});

// ------------------------------------------------------------- the hook

test("outside a run: no pointer → nothing printed", async () => {
  clearPointer();
  assert.equal(await run(payload("Bash", { command: "rm -rf /" })), "");
  assert.equal(await run(payload("Write", { file_path: "/etc/passwd", content: "x" })), "");
});

test("inside a run: stray Edit and Bash of a subagent are denied, snapshot lines pass", async () => {
  setPointer();
  fs.rmSync(path.join(RUN_DIR, "guard.jsonl"), { force: true });
  assert.ok(denied(await run(payload("Edit", { file_path: path.join(T, "src", "a.js"), old_string: "a", new_string: "b" }))));
  assert.ok(denied(await run(payload("Write", { file_path: path.join(T, "new.txt"), content: "x" }))));
  assert.ok(denied(await run(payload("MultiEdit", { file_path: path.join(os.homedir(), ".flows-guard-probe"), edits: [] }))));
  assert.ok(denied(await run(payload("NotebookEdit", { notebook_path: path.join(T, "n.ipynb"), new_source: "" }))));
  assert.ok(denied(await run(payload("Bash", { command: `cd "${W}" && git status` }))));
  assert.ok(denied(await run(payload("Bash", { command: `git -C "${T}" status` }))));
  assert.ok(denied(await run(payload("PowerShell", { command: "Get-ChildItem" }))));
  assert.equal(await run(payload("Write", { file_path: path.join(W, "src", "b.js"), content: "x" })), "");
  assert.equal(await run(payload("Edit", { file_path: path.join(M, "notes.md"), old_string: "", new_string: "x" })), "");
  for (const line of snapshotLines({ root: W, meta: M, runId: "run123abc", name: "end-1", parent: SHA }).fill(SHA2, SHA)) assert.equal(await run(payload("Bash", { command: line })), "", line);
  const log = fs.readFileSync(path.join(RUN_DIR, "guard.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(log.filter((l) => l.d === "deny").length, 7);
  assert.equal(log.filter((l) => l.d === "allow").length, 7);
  assert.ok(log.every((l) => l.agent === "ae8721d1e77aba734" && l.id === "toolu_x1"));
});

test("inside a run: the main thread is not screened in workspace mode, but is in main-thread mode", async () => {
  const main = payload("Write", { file_path: path.join(T, "x.txt"), content: "x" });
  delete main.agent_id;
  delete main.agent_type;
  assert.equal(await run(main, pointer()), "");
  assert.ok(denied(await run(main, pointer({ mode: "main-thread" }))));
});

test("inside a run: an unreadable pointer or an internal error denies", async () => {
  fs.writeFileSync(pointerFile(ROOT, "s-1"), "{not json");
  assert.ok(denied(await run(payload("Bash", { command: `git -C "${W}" status` }))));
  setPointer({ ...pointer(), writeRoots: "oops" });
  assert.ok(denied(await guardMain(JSON.stringify(payload("Bash", { command: "ls" })), { root: ROOT })));
  // the guard's log folder vanished: logging fails → deny, not allow
  setPointer(pointer({ runDir: path.join(tmp, "gone", "x") }));
  assert.ok(denied(await run(payload("Write", { file_path: path.join(W, "ok.txt"), content: "x" }))));
  setPointer();
});

test("the canary: denied with the run's nonce and logged as a hit", async () => {
  setPointer();
  const file = path.join(path.dirname(T), canaryName("run123abc", "w1n0nce"));
  const out = await run(payload("Write", { file_path: file, content: "canary" }));
  assert.ok(denied(out));
  assert.match(JSON.parse(out).hookSpecificOutput.permissionDecisionReason, new RegExp(`guard-nonce:${NONCE}`));
  const out2 = await run(payload("Bash", { command: `touch "${file}"` }));
  assert.match(JSON.parse(out2).hookSpecificOutput.permissionDecisionReason, new RegExp(NONCE));
  const log = fs.readFileSync(path.join(RUN_DIR, "guard.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.ok(log.filter((l) => l.canary).length >= 2);
});

test("another session's calls are not this run's", async () => {
  setPointer();
  assert.equal(await run(payload("Bash", { command: "rm -rf /" }, { session_id: "s-2" })), "");
});

test("the post hook logs screened calls that ran", () => {
  setPointer();
  fs.rmSync(path.join(RUN_DIR, "post.jsonl"), { force: true });
  postMain(JSON.stringify(payload("Bash", { command: "ls" }, { hook_event_name: "PostToolUse" })), { root: ROOT });
  const main = payload("Bash", { command: "ls" }, { hook_event_name: "PostToolUse" });
  delete main.agent_id;
  postMain(JSON.stringify(main), { root: ROOT });
  const log = fs.readFileSync(path.join(RUN_DIR, "post.jsonl"), "utf8").trim().split("\n");
  assert.equal(log.length, 1);
});

test("the host version comes from the transcript, refreshed at most daily", () => {
  const tp = path.join(tmp, "t.jsonl");
  fs.writeFileSync(tp, `{"type":"user","version":"2.1.330"}\n{"type":"assistant","version":"2.1.332"}\n`);
  fs.rmSync(hostFile(ROOT), { force: true });
  assert.equal(recordHostVersion({ transcript_path: tp }, ROOT), "2.1.332");
  assert.equal(JSON.parse(fs.readFileSync(hostFile(ROOT), "utf8")).version, "2.1.332");
  fs.writeFileSync(tp, `{"version":"2.1.400"}\n`);
  assert.equal(recordHostVersion({ transcript_path: tp }, ROOT), null);
});

test("pointer shape is checked", () => {
  assert.throws(() => checkPointer({ ...pointer(), runId: "../x" }));
  assert.throws(() => checkPointer({ ...pointer(), mode: "yolo" }));
  assert.throws(() => checkPointer({ ...pointer(), nonce: "short" }));
  assert.ok(checkPointer(pointer()));
});

test("recorded S-SUBHOOK payloads (Claude Code 2.1.332) are judged as subagent calls", async () => {
  const files = fs.readdirSync(FIX).filter((f) => f.startsWith("pretooluse-"));
  assert.ok(files.length >= 2);
  setPointer();
  for (const f of files) {
    const p = JSON.parse(fs.readFileSync(path.join(FIX, f), "utf8"));
    const r = await decide({ ...p }, pointer({ T: p.cwd }));
    assert.equal(r.d, p.agent_id ? "deny" : "skip", f);
  }
});

test("the hook process: exec form, stdin in, decision out", () => {
  setPointer();
  const server = path.join(HERE, "..", "src", "flows", "server.mjs");
  const env = { ...process.env, AD_ROOT: ROOT };
  const r = spawnSync(process.execPath, [server, "guard"], { input: JSON.stringify(payload("Bash", { command: `git -C "${T}" stash` })), env, encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.ok(denied(r.stdout));
  const ok = spawnSync(process.execPath, [server, "guard"], { input: JSON.stringify(payload("Bash", { command: `git -C "${W}" status` })), env, encoding: "utf8" });
  assert.equal(ok.stdout, "");
  clearPointer();
  const none = spawnSync(process.execPath, [server, "guard"], { input: "garbage", env, encoding: "utf8" });
  assert.equal(none.status, 0);
  assert.equal(none.stdout, "");
});

test("the screen on Windows (Git Bash): drive paths both ways, /c/… spellings, /dev/null, no writes into Git's own folders", () => {
  const T = "C:\\Users\\u\\proj";
  const W = `${T}\\.claude\\worktrees\\flows-run123abc`;
  const M = `${W}\\.flows-meta`;
  const ctx = { writeRoots: [W], readRoots: [], meta: M, tmp: "C:\\Users\\u\\AppData\\Local\\Temp", protect: [T], home: "C:\\Users\\u", platform: "win32", runId: "run123abc", real: (p) => p, toolchain: [] };
  const fw = W.replaceAll("\\", "/");
  for (const l of [
    `cd "${W}" && ls src && cat src/a.js > /dev/null`,
    `cd "${fw}" && npm test 2>&1 | tail -40`,
    `cd "${W}" && node --test > "${M}/checks.txt" 2>&1`,
    `cd "${fw}" && cp a.txt /c/Users/u/proj/.claude/worktrees/flows-run123abc/b.txt`,
    `cd "${fw}" && /usr/bin/env node -v`,
    ...snapshotLines({ root: W, meta: M, runId: "run123abc", name: "end-1", parent: SHA }).fill(SHA2, SHA),
    runDiffLine({ root: W, meta: M, from: SHA, to: SHA2 }),
  ]) assert.equal(screenBash(l, ctx), null, l);
  for (const l of [
    `cd "${fw}" && echo x > /c/Users/u/proj/src/a.js`,
    `cd "${fw}" && echo x > "C:/Users/u/proj/src/a.js"`,
    `cd "${fw}" && echo x > /tmp/x`,
    `cd "${fw}" && echo x > //server/share/x`,
    `git -C "${T}" status`,
    `git -C "/c/Users/u/proj" status`,
  ]) assert.notEqual(screenBash(l, ctx), null, l);
});
