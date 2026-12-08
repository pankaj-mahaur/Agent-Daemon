// B1 stage 3: ad init writes --ad-only entries beside agent-daemon-memory's launcher (and
// keeps the mark on a re-run), adopts ad's older entries through install.adoptLegacy only
// in the user's own terminal, and ad doctor shows who runs the memory steps.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const R = await import("../src/hooks/routes.mjs");
const { memoryServing, servingRows } = await import("../src/memory-hooks-state.mjs");
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.mjs");
const HOOK = "/opt/ad/runtime/bin/hook.mjs";

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-b1s3-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function launcherAt(root) {
  const file = path.join(root, "memory", "launch", "run.mjs");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "");
  return file;
}

const lh = (launcher, event) => ({ type: "command", command: "node", args: [launcher, "hook", event, "--host", "claude-code"], timeout: 10 });
const STEPS = ["session-start", "session-end", "user-prompt-extract", "capability-route-advice", "query-retrieve", "bash-pre-guard"];

test("with live launcher entries ad's routes carry --ad-only, the launcher's stay, and a re-run keeps the mark", (t) => {
  const L = launcherAt(tmp(t));
  const hooks = {
    SessionStart: [{ hooks: [lh(L, "session.start")] }],
    UserPromptSubmit: [{ hooks: [lh(L, "prompt.submit")] }, { hooks: [{ type: "command", command: "ad hook user-prompt-extract" }] }],
    PreToolUse: [{ matcher: "Bash|PowerShell|Write|Edit", hooks: [lh(L, "tool.before")] }],
    SessionEnd: [{ hooks: [{ type: "command", command: "node", args: [HOOK, "session.end"], timeout: 10 }] }],
  };
  const plan = R.planClaudeHooks(hooks, { steps: STEPS, hookPath: HOOK });
  assert.ok(plan.changed);
  assert.equal(R.ourHandlers(plan.hooks).filter((o) => o.info.launcher).length, 3, "every launcher entry stays");
  const by = Object.fromEntries(plan.routes.map((r) => [r.event, r]));
  assert.ok(by["session.start"].adOnly, "ad's half of session start");
  assert.deepEqual(by["prompt.submit"].steps, ["capability-route-advice"]);
  assert.ok(by["prompt.submit"].adOnly && by["session.end"].adOnly && by["bash.guard"].adOnly);
  // Memory steps no launcher entry runs stay forwarded (unmarked).
  assert.ok(!by["subagent.stop"].adOnly);
  assert.ok(!by["tool.after"].adOnly);
  const ad = R.ourHandlers(plan.hooks).filter((o) => !o.info.launcher);
  assert.ok(ad.filter((o) => o.info.adOnly).every((o) => o.handler.args.at(-1) === "--ad-only"));
  assert.ok(!ad.some((o) => o.info.kind === "legacy"), "the older entry went");
  const again = R.planClaudeHooks(plan.hooks, { steps: STEPS, hookPath: HOOK });
  assert.equal(again.changed, false, "a second ad init changes nothing (the mark stays)");
  // The command-string form carries the mark too.
  const str = R.planClaudeHooks(hooks, { steps: STEPS, hookPath: HOOK, form: "string" });
  const s = R.ourHandlers(str.hooks).find((o) => o.info.event === "session.end");
  assert.match(s.handler.command, / session\.end --ad-only$/);
  assert.equal(R.planClaudeHooks(str.hooks, { steps: STEPS, hookPath: HOOK, form: "string" }).changed, false);
});

test("without a live launcher entry ad's routes stay unmarked (a dead launcher doesn't count)", (t) => {
  const dir = tmp(t);
  const L = path.join(dir, "memory", "launch", "run.mjs"); // never created
  const hooks = { UserPromptSubmit: [{ hooks: [lh(L, "prompt.submit")] }, { hooks: [{ type: "command", command: "node", args: [HOOK, "prompt.submit", "--ad-only"], timeout: 10 }] }] };
  const plan = R.planClaudeHooks(hooks, { steps: STEPS, hookPath: HOOK });
  assert.ok(plan.routes.every((r) => !r.adOnly));
  const prompt = R.ourHandlers(plan.hooks).find((o) => o.info.event === "prompt.submit");
  assert.ok(!prompt.info.adOnly && prompt.info.steps.includes("query-retrieve"), "the memory steps are forwarded again");
});

// install.entries-shaped rows from a hooks map (the package classifies with the same routes table).
function entriesOf(host, hooks, source = host === "codex" ? "codex-hooks" : "claude-settings") {
  return { host, hooks: R.ourHandlers(hooks).map((o) => ({ file: "/x", source, hostEvent: o.hostEvent, matcher: o.matcher, handler: o.handler, info: o.info, legacy: o.info.kind === "legacy" })), mcp: [], errors: [] };
}

test("doctor rows: served by the launcher, forwarded by ad, both and neither", (t) => {
  const dir = tmp(t);
  const L = launcherAt(dir);
  // ad's dispatcher entries count only while their script is there.
  const HOOK = path.join(dir, "runtime", "bin", "hook.mjs");
  fs.mkdirSync(path.dirname(HOOK), { recursive: true });
  fs.writeFileSync(HOOK, "");
  const fwd = { hooks: [{ type: "command", command: "node", args: [HOOK, "prompt.submit"], timeout: 10 }] };
  const both = { UserPromptSubmit: [{ hooks: [lh(L, "prompt.submit")] }, fwd] };
  const c = servingRows(memoryServing(entriesOf("claude-code", both)), { hostName: "Claude Code" });
  assert.match(c[0].note, /^both: user-prompt-extract, query-retrieve$/);
  const flag = c.find((r) => r.name.startsWith("memory.hooks.both"));
  assert.ok(flag && flag.ok, "Claude Code: ad skips its forward at run time");
  const x = servingRows(memoryServing(entriesOf("codex", both)), { hostName: "Codex" }).find((r) => r.name.startsWith("memory.hooks.both"));
  assert.ok(x && !x.ok, "Codex: twice");
  const only = { UserPromptSubmit: [{ hooks: [{ type: "command", command: "node", args: [HOOK, "prompt.submit", "--ad-only"], timeout: 10 }] }] };
  const none = servingRows(memoryServing(entriesOf("claude-code", only)), { hostName: "Claude Code" }).find((r) => r.name.startsWith("memory.hooks.none"));
  assert.ok(none && !none.ok && /query-retrieve/.test(none.note));
  const ok = { UserPromptSubmit: [{ hooks: [lh(L, "prompt.submit")] }, only.UserPromptSubmit[0]] };
  const rows = servingRows(memoryServing(entriesOf("claude-code", ok)), { hostName: "Claude Code" });
  assert.equal(rows.length, 1);
  assert.match(rows[0].note, /served by the package's launcher: user-prompt-extract, query-retrieve/);
});

function run(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code, out }));
  });
}

test("ad init: older entries beside the launcher are adopted only in the user's terminal; doctor shows who runs the memory steps", async (t) => {
  const home = tmp(t);
  const root = path.join(home, ".agent-daemon");
  const project = path.join(home, "project");
  fs.mkdirSync(project);
  const L = launcherAt(root);
  const settings = path.join(home, ".claude", "settings.json");
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  const doc = { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "ad session-start" }] }], UserPromptSubmit: [{ hooks: [lh(L, "prompt.submit")] }] } };
  fs.writeFileSync(settings, JSON.stringify(doc, null, 2));
  const before = fs.readFileSync(settings);
  const env = { ...process.env, HOME: home, USERPROFILE: home, AD_ROOT: root, AD_TOOL_SHELL: "", CLAUDE_CONFIG_DIR: "" };
  delete env.CLAUDE_CONFIG_DIR;
  const base = ["init", "--cwd", project, "--profile", "minimal", "--skills-mode", "manual"];
  const dry = await run([...base, "--dry-run"], env);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /1 older ad hook entry in ~\/\.claude\/settings\.json → the memory package's launcher/);
  const real = await run(base, env);
  assert.equal(real.code, 0, real.out);
  assert.match(real.out, /older ad hook entry in ~\/\.claude\/settings\.json unchanged \(no terminal\)/);
  assert.deepEqual(fs.readFileSync(settings), before, "no terminal: the hooks stay byte-identical");
  const doc2 = await run(["doctor", "--cwd", project], env);
  assert.match(doc2.out, /memory\.package.*agent-daemon-memory \d+\.\d+\.\d+ \(API v\d+\)/);
  assert.match(doc2.out, /memory\.hooks \(Claude Code\).*served by the package's launcher/);
  assert.match(doc2.out, /recall\.tokens/);
});
