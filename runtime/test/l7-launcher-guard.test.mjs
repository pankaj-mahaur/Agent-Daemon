// L7 part 1d-1 (design D10, S2–S3): the launcher's tool.before runs the guard copy that
// setup, install and repair made, never the plugin; every layer that can't run it decides
// instead of letting the call through while rules are active; the refresh job runs from
// the guard copy on node:sqlite; session.start starts it. Temp roots and homes only.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ad-l7-guard-")));
process.env.HOME = TMP;
process.env.USERPROFILE = TMP;
for (const k of ["AD_ROOT", "AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "AD_TOOL_SHELL", "AD_SQLITE_DRIVER", "AD_HOOK_HOST"]) delete process.env[k];

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const D = await import("../src/memory/launch/dists.mjs");
const { installLauncher, makeContext } = await import("../src/memory-install/install.mjs");
const { writeGuards, activePath, guardsPath, lastGoodPath, loadGuards } = await import("../src/hooks/guards.mjs");
const { betterSqliteInTree: betterSqliteInTreeOf } = await import("../src/memory/driver.mjs");

const opened = [];
after(async () => {
  for (const h of opened) {
    try {
      h.close();
    } catch {
      // closed already
    }
  }
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
});
let n = 0;
const fresh = (p = "r") => fs.mkdtempSync(path.join(TMP, `${p}${n++}-`));

const PUSH = { type: "command", program: "git", subcommands: ["push"], flags: ["--force", "-f"] };
const pushRule = { id: 9, kind: "command", decision: "deny", reason: "never force push", scope: "all", rule: PUSH };
const PLUGIN_ID = "agent-daemon-memory@test";

function rulesIn(root, rules) {
  const ruleCount = rules.length;
  writeGuards({ projects: {}, global: { rules }, pausedAll: null, allowOnce: [], ruleCount, rules_rev: 1, store_id: "a".repeat(32), cmd: "ad" }, { root });
  if (ruleCount > 0) fs.writeFileSync(activePath(root), JSON.stringify({ ruleCount, store_id: "a".repeat(32) }));
  else fs.rmSync(activePath(root), { force: true });
}

function runEnv(home, extra = {}) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, AGENT_DAEMON_DISABLE_SWEEP: "1", ...extra };
  for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "AD_ROOT", "AD_MEMORY_DB", "AD_HOOK_HOST", "CLAUDE_PROJECT_DIR", "AD_TOOL_SHELL", "AD_SQLITE_DRIVER", "CLAUDE_CODE_ENTRYPOINT"]) if (!(k in extra)) delete env[k];
  return env;
}

function launch(root, args, { input = "", env }) {
  const r = spawnSync(process.execPath, [D.launcherFile(root), ...args], { input, env, encoding: "utf8", timeout: 60_000, windowsHide: true });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}
const parse = (s) => (s.trim() ? JSON.parse(s) : null);

const bash = (command, cwd, extra = {}) => JSON.stringify({ session_id: "s", hook_event_name: "PreToolUse", cwd, tool_name: "Bash", tool_input: { command }, permission_mode: "default", ...extra });
const check = (t, input, host = "claude-code") => launch(t.root, ["hook", "tool.before", "--host", host], { input, env: t.env });

/** The decision every failure layer prints while rules are active (D10), checked per host and mode. */

















test("a better-sqlite3 hoisted beside the package (npx, a global install) is the package's own", async () => {
  const { betterSqliteInTree } = await import("../src/memory/driver.mjs");
  const nm = path.join(TMP, "npx", "node_modules");
  const tree = path.join(nm, "agent-daemon");
  const has = (dirs) => (p) => dirs.some((d) => p === path.join(d, "better-sqlite3"));
  assert.equal(betterSqliteInTree({ tree, paths: [path.join(tree, "node_modules"), nm, path.join(TMP, "node_modules")], exists: has([nm]) }), path.join(nm, "better-sqlite3"));
  // A folder above that isn't the one the package sits in: refused.
  assert.equal(betterSqliteInTree({ tree, paths: [path.join(tree, "node_modules"), nm, path.join(TMP, "node_modules")], exists: has([path.join(TMP, "node_modules")]) }), null);
});


test("the failure path judges 'no active rules' only by a current snapshot the sentinel vouches for", async () => {
  const { failSnapshot } = await import("../src/hooks/tool-before.mjs");
  const s = { ruleCount: 2, store_id: "a".repeat(32) };
  const cur = { source: "current", snapshot: s };
  assert.equal(failSnapshot(cur, null), s);
  assert.equal(failSnapshot({ source: "last-good", snapshot: s }, null), s, "no sentinel: what was read");
  assert.equal(failSnapshot(cur, { ruleCount: 2, store_id: "a".repeat(32) }), s);
  assert.equal(failSnapshot(cur, { ruleCount: 3, store_id: "a".repeat(32) }), null, "fewer rules than the sentinel");
  assert.equal(failSnapshot(cur, { ruleCount: 2, store_id: "b".repeat(32) }), null, "another store");
  assert.equal(failSnapshot(cur, {}), null, "an unreadable sentinel vouches for nothing");
  assert.equal(failSnapshot({ source: "last-good", snapshot: s }, { ruleCount: 2, store_id: "a".repeat(32) }), null, "an older copy");
});


test("on ad's clone route the fail-open notice names ad's own repair command", () => {
  const home = fresh("clonecmd");
  const root = path.join(home, ".agent-daemon");
  installLauncher(makeContext({ env: { ...runEnv(home), AD_ROOT: root }, home, root, packageRoot: RUNTIME, viaLauncher: false, out: () => {} }));
  rulesIn(root, [pushRule]);
  fs.writeFileSync(D.guardFile(root), "{garbled");
  const r = launch(root, ["hook", "tool.before", "--host", "claude-code"], { input: bash("ls", home), env: runEnv(home) });
  const out = parse(r.out);
  assert.equal(out.hookSpecificOutput, undefined);
  assert.match(out.systemMessage, /ran unchecked/);
  assert.match(out.systemMessage, /`ad memory repair`/);
  assert.doesNotMatch(out.systemMessage, /npx/);
});


test("on ad's clone route with a root outside the home folder, the refresh job runs for the launcher's root", async () => {
  const home = fresh("cloneroot");
  const root = path.join(home, "custom-root");
  installLauncher(makeContext({ env: { ...runEnv(home), AD_ROOT: root }, home, root, packageRoot: RUNTIME, viaLauncher: false, out: () => {} }));
  const { open } = await import("../src/memory/sqlite.mjs");
  const rules = await import("../src/memory/rules-service.mjs");
  const svc = await import("../src/memory/review-service.mjs");
  const { testReviewToken } = await import("../testkit/memory-trust.mjs");
  const PID = "prj_0000000000000000000000SHP2";
  const project = path.join(home, "work", "app");
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(root, "projects.json"), JSON.stringify({ schemaVersion: 1, revision: 1, projects: [{ id: PID, name: PID, paths: [{ path: project }], aliases: { episodic: [], handoff: [] } }] }));
  const h = await open({ dbPath: path.join(root, "episodic.db") });
  opened.push(h);
  const id = Number(h.run("INSERT INTO learnings (project_slug, project_id, category, text, confidence, status, content_hash, origin) VALUES ('-work-app', ?, 'correction', 'use pnpm', 0.8, 'pending', 'h-2', 'user')", [PID]).lastInsertRowid);
  svc.acceptLearning(h, testReviewToken(), id);
  rules.addRule(h, testReviewToken(), { learningId: id, projectId: PID, kind: "command", pattern: { type: "command", program: "npm", subcommands: ["install"], flags: null }, reason: "use pnpm" });
  h.close();
  const r = launch(root, ["job", "guards-refresh"], { env: runEnv(home) });
  assert.equal(r.code, 0, r.err);
  assert.equal(loadGuards({ root }).snapshot?.ruleCount, 1, r.err);
  assert.ok(!fs.existsSync(path.join(home, ".agent-daemon", "guards.json")), "nothing under the home folder's default root");
});

test("better-sqlite3's own lookups (its addon loader and helper) must stay in the tree too; only folders count", () => {
  const base = fresh("chain");
  const tree = path.join(base, "app", "tree");
  const from = path.join(tree, "src", "memory", "driver.mjs");
  const pkg = (dir, name) => {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
  };
  pkg(path.join(tree, "node_modules"), "better-sqlite3");
  // A plain file where the lookup passes first is skipped, as the real lookup skips it.
  fs.mkdirSync(path.join(tree, "src", "node_modules"), { recursive: true });
  fs.writeFileSync(path.join(tree, "src", "node_modules", "better-sqlite3"), "not a package");
  // bindings found above the tree (an agent's plant): refused.
  pkg(path.join(base, "node_modules"), "bindings");
  assert.equal(betterSqliteInTreeOf({ tree, from }), null);
  // A plain-file bindings above (CommonJS loads bindings.js too): refused as well.
  fs.rmSync(path.join(base, "node_modules", "bindings"), { recursive: true });
  fs.writeFileSync(path.join(base, "node_modules", "bindings.js"), "module.exports = 1;\n");
  assert.equal(betterSqliteInTreeOf({ tree, from }), null);
  // bindings inside, its helper above: refused; both inside: the tree's own.
  pkg(path.join(tree, "node_modules"), "bindings");
  pkg(path.join(base, "node_modules"), "file-uri-to-path");
  assert.equal(betterSqliteInTreeOf({ tree, from }), null);
  pkg(path.join(tree, "node_modules"), "file-uri-to-path");
  assert.equal(betterSqliteInTreeOf({ tree, from }), path.join(tree, "node_modules", "better-sqlite3"));
});



test("ad init's gate: the setup marker, or the memory package's terminal proof (no terminal, an agent ancestor)", async () => {
  const { initFromAgentShell } = await import("../src/init-gate.mjs");
  const ok = () => ({ ok: true, verdict: "terminal" });
  assert.equal(await initFromAgentShell({ env: {}, proof: ok }), null);
  const marker = ["AD", "TOOL", "SHELL"].join("_");
  assert.equal(await initFromAgentShell({ env: { [marker]: "1" }, proof: ok }), marker);
  assert.equal(await initFromAgentShell({ env: {}, proof: () => ({ ok: false, why: "no terminal" }) }), "no terminal");
  assert.equal(await initFromAgentShell({ env: {}, proof: () => ({ ok: false, why: "claude runs it" }) }), "claude runs it");
  // An unknown chain counts as ok in review.terminalProof, as it did here.
  assert.equal(await initFromAgentShell({ env: {}, proof: () => ({ ok: true, verdict: "unknown" }) }), null);
  // The real proof: this test runs without a terminal on stdin and stdout.
  if (!(process.stdin.isTTY && process.stdout.isTTY)) assert.ok(await initFromAgentShell({ env: {} }));
});

test("setup adopts only ad's own rules-check handler from a group the user shares; ad init replaces a dead launcher entry as before", async () => {
  const S = await import("../src/memory-install/setup.mjs");
  const R = await import("../src/hooks/routes.mjs");
  const home = fresh("adopt");
  const launcher = path.join(home, ".agent-daemon", "memory", "launch", "run.mjs");
  const mine = { type: "command", command: "my-own-check" };
  const ad = { type: "command", command: "node", args: [R.HOOK_PATH, "tool.before"], timeout: 5 };
  const text = JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash|PowerShell|Write|Edit", hooks: [ad, mine] }] } });
  const plan = S.planClaudeSetup(text, { launcher, routes: S.claudeRoutes({ plugin: true }), marker: false, file: path.join(home, "settings.json") });
  assert.ok(plan.ok, plan.error);
  const pre = plan.expected.hooks.PreToolUse;
  assert.deepEqual(pre[0].hooks, [mine], "the user's own handler stays in its group");
  assert.ok(R.ourHandlers(plan.expected.hooks).every((o) => o.info.event !== "tool.before" || o.info.launcher));
  assert.ok(plan.results.some((r) => r.action === "adopt"));
  // Codex trusts hooks by place: its hooks.json is never rearranged to adopt.
  const codex = S.planClaudeSetup(text, { launcher, routes: S.claudeRoutes({ plugin: true }), marker: false, file: path.join(home, "hooks.json"), host: "codex" });
  assert.ok(codex.ok && !codex.results.some((r) => r.action === "adopt"));
  assert.deepEqual(codex.expected.hooks.PreToolUse[0].hooks, [ad, mine]);
  // ad init: a launcher tool.before whose launcher is gone isn't a guard; ad's routes replace it as before L7.
  const hooks = { PreToolUse: [{ matcher: "Bash|PowerShell|Write|Edit", hooks: [S.launcherHandler(launcher, R.routesFor([], "claude").find((r) => r.event === "tool.before"))] }] };
  const dead = R.planClaudeHooks(hooks, { steps: [], exists: () => false });
  assert.ok(dead.removed.some((o) => o.info.launcher));
  assert.ok(dead.routes.some((r) => r.steps.includes("rules-check")));
  const live = R.planClaudeHooks(hooks, { steps: [], exists: () => true });
  assert.ok(!live.removed.some((o) => o.info.launcher));
  assert.ok(!live.routes.some((r) => r.steps.includes("rules-check")));
});
