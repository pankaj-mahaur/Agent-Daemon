// L7 P5: report's rules section (D20, memory/rules-read.mjs), self-protection stops counted in
// the rule events, doctor's rules rows (D21, memory-install/doctor-rules.mjs) and the
// rules-check row's rule count. Temp roots only. No output here names a lowering command (S4).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { toolBefore } = await import("../src/hooks/tool-before.mjs");
const { readRuleEvents, ruleEventsPath } = await import("../src/hooks/rule-events.mjs");
const { ruleCount } = await import("../src/hooks/hook-doctor.mjs");
const { writeGuards, activePath } = await import("../src/hooks/guards.mjs");
const W = await import("../src/memory-install/rule-switch.mjs");
const D = await import("../src/memory/launch/dists.mjs");

const made = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const tmp = () => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ad-l7p5-")));
  made.push(d);
  return d;
};
// Lowering verbs an agent's shell must never be shown (S4).
const LOWERING = /\brules\s+(rm|pause|resume|allow-once|add)\b|safety\s+off|config\s+review\s+auto|\buninstall\b/;
const NOW = Date.parse("2026-11-16T12:00:00Z");
const ago = (h) => new Date(NOW - h * 3_600_000).toISOString();
const R = (id, decision = "deny", extra = {}) => ({ id, decision, orphaned_at: null, ...extra });

test("a self-protection decision is counted in the rule events: its class and outcome, never the command", () => {
  const root = tmp();
  const input = { session_id: "s", cwd: "/w", permission_mode: "default", tool_name: "Bash", tool_input: { command: "rm -rf ~/.agent-daemon/secret-words" } };
  const out = toolBefore(input, { root, env: {}, host: "claude", platform: "linux", selfProtect: { decision: "deny", class: "state", why: "x" } });
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  const ev = readRuleEvents({ root });
  assert.equal(ev.length, 1);
  assert.deepEqual({ ...ev[0], at: undefined }, { at: undefined, decision: "self-protect", outcome: "deny", class: "state", host: "claude", mode: "default" });
  assert.doesNotMatch(fs.readFileSync(ruleEventsPath(root), "utf8"), /secret-words|rm -rf/);
  toolBefore(input, { root, env: {}, host: "codex", platform: "linux", selfProtect: { decision: "ask", class: "host", why: "x" } });
  assert.equal(readRuleEvents({ root })[1].outcome, "ask");
  // The log seam (tests, the gate) writes nowhere else.
  const seen = [];
  toolBefore(input, { root: tmp(), env: {}, host: "claude", platform: "linux", selfProtect: { decision: "deny", class: "verb", why: "x" }, log: (e) => seen.push(e) });
  assert.equal(seen[0].class, "verb");
});

test("hook-doctor's rule count: global and paused rules count", () => {
  assert.equal(ruleCount({ projects: { a: { paused: { at: ago(1), until: null }, rules: [1, 2] }, b: { paused: false, rules: [3] } }, global: { rules: [4] } }), 4);
  assert.equal(ruleCount(null), 0);
});



test("the rule step's line prompt: Ctrl-C answers \"\" (no, or no change) instead of ending the run", { timeout: 10_000 }, async () => {
  const { PassThrough } = await import("node:stream");
  const { rawInput } = await import("../src/memory/rule-step.mjs");
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  stdout.resume();
  const input = rawInput(stdin, stdout);
  const p = input.line("  pattern: ", "git push");
  setImmediate(() => stdin.write("\u0003"));
  assert.equal(await p, "");
  const q = input.line("  y/n ");
  setImmediate(() => stdin.write("y\r"));
  assert.equal(await q, "y");
});

test("self-protection: learnings export/import and report --purge are the review token's from the agent's shell (L8's second layer)", async () => {
  const SP = await import("../src/hooks/self-protect.mjs");
  const sp = (command) => SP.selfProtect({ tool_name: "Bash", tool_input: { command }, cwd: "/work/app", session_id: "s" }, { host: "claude", platform: "linux", home: "/home/dev", folders: ["/home/dev/.agent-daemon/memory", "/work/ad/runtime"] })?.decision ?? null;
  for (const c of ["ad learnings export x.json", "ad learnings import x.json", "ad learnings edit 3", "ad report --purge", "ad memory report --purge", "ad memory learnings import f.json"]) assert.equal(sp(c), "deny", c);
  for (const c of ["ad learnings list", "ad learnings show 3", "ad report", "ad report --weeks 4", "ad memory report"]) assert.equal(sp(c), null, c);
});
