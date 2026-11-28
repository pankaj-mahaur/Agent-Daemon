// F1b: the run guard's latency (plugin-skills-workflows 03 §2.1; 00 "the guard's no-run p95
// within memory's tool.before budget"), measured as L7 does (l7-latency.test.mjs): the hook's
// time minus `node -e 0`'s, spawned alike and alternated, against memory's tool.before budget
// (150 / 200 / 400 ms on Linux / macOS / Windows). Through the built plugin's server/flows.mjs.
// In the suite: p50 against the budget doubled; strict (AD_HOOK_LATENCY=strict): p95 over 41.
// Cases: no run (the cost every session pays), and a live run screening a Bash line and an Edit.
// AD_FLOWS_LATENCY_REPORT=1 prints the numbers.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { build } from "../scripts/build-host-packages.mjs";
import { pointerFile } from "../src/flows/guard.mjs";

const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "flows-latency-")));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
build({ out: path.join(TMP, "out"), targets: ["flows"] });
const SERVER = path.join(TMP, "out", "flows", "plugins", "flow", "server", "flows.mjs");
const OS = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
const BUDGET_MS = { linux: 150, macos: 200, windows: 400 }[OS];
const STRICT = process.env.AD_HOOK_LATENCY === "strict";
const RUNS = STRICT ? 41 : 11;
const ROOT = path.join(TMP, "ad");
const T = path.join(TMP, "proj");
const W = path.join(T, ".claude", "worktrees", "flows-r251128-abcd1234");
fs.mkdirSync(path.join(W, ".flows-meta"), { recursive: true });
const RUN_DIR = path.join(ROOT, "flows", "runs", "x", "r251128-abcd1234");
fs.mkdirSync(RUN_DIR, { recursive: true });

const pick = (xs, q) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)];
};
const time = (args, input) => {
  const t0 = process.hrtime.bigint();
  const r = spawnSync(process.execPath, args, { input, env: { ...process.env, AD_ROOT: ROOT }, encoding: "utf8" });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(r.status, 0, r.stderr);
  return { ms, out: r.stdout };
};
const payload = (sid, tool, input) => JSON.stringify({ session_id: sid, agent_id: "a1", transcript_path: path.join(TMP, "none.jsonl"), tool_name: tool, tool_input: input, tool_use_id: "t1" });

function measure(input) {
  const work = [];
  for (let i = 0; i < RUNS; i++) {
    const ref = time(["-e", "0"], "").ms;
    const hook = time([SERVER, "guard"], input).ms;
    work.push(Math.max(0, hook - ref));
  }
  return { p50: pick(work, 0.5), p95: pick(work, 0.95) };
}

const report = [];
after(() => {
  if (process.env.AD_FLOWS_LATENCY_REPORT === "1") console.log(`flows guard latency (${OS}, ${RUNS} runs, work ms = hook - node -e 0):\n${report.join("\n")}`);
});

function gate(name, m) {
  report.push(`  ${name}: p50 ${m.p50.toFixed(1)} ms, p95 ${m.p95.toFixed(1)} ms (budget ${BUDGET_MS})`);
  if (STRICT) assert.ok(m.p95 <= BUDGET_MS, `${name}: p95 ${m.p95.toFixed(1)} ms > ${BUDGET_MS}`);
  else assert.ok(m.p50 <= BUDGET_MS * 2, `${name}: p50 ${m.p50.toFixed(1)} ms > ${BUDGET_MS * 2}`);
}

test("no run: the guard's cost in every session", () => {
  const input = payload("no-run-session", "Bash", { command: "npm test" });
  assert.equal(time([SERVER, "guard"], input).out, "");
  gate("no run", measure(input));
});

test("a live run: screening a Bash line and an Edit", () => {
  fs.mkdirSync(path.dirname(pointerFile(ROOT, "live")), { recursive: true });
  fs.writeFileSync(pointerFile(ROOT, "live"), JSON.stringify({ v: 1, runId: "r251128-abcd1234", session: "live", mode: "workspace", T, runDir: RUN_DIR, meta: path.join(W, ".flows-meta"), writeRoots: [W], readRoots: [], nonce: "0123456789abcdef0123" }));
  const bash = payload("live", "Bash", { command: `env GIT_INDEX_FILE="${W}/.flows-meta/end-1.index" git -C "${W}" add -A -- ':/' ':(exclude,literal).flows-meta'` });
  assert.equal(time([SERVER, "guard"], bash).out, "");
  gate("live run, Bash", measure(bash));
  const edit = payload("live", "Edit", { file_path: path.join(T, "src", "a.js"), old_string: "a", new_string: "b" });
  assert.match(time([SERVER, "guard"], edit).out, /deny/);
  gate("live run, Edit denied", measure(edit));
});
