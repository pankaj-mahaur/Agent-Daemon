// F2 "Flows that remember" (plugin-skills-workflows 05 §6): the run ledger (schema v6), the
// brakes in code on every host (Codex fixtures through `flows runs`), lessons and profile
// proposals that apply nothing without review, printed-lesson hashes, the `flows` MCP pack's
// tools/list budget, and FD33 (off by default) with mutations and the 150 ms budget.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ad-flows-f2-"));
process.env.HOME = ROOT;
process.env.USERPROFILE = ROOT;
for (const k of ["AD_ROOT", "AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "AD_TOOL_SHELL", "AD_WORKER"]) delete process.env[k];

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { open, SCHEMA_VERSION } = await import("../src/memory/sqlite.mjs");
const R = await import("../src/memory/flow-runs.mjs");
const CAPS = (await import("../src/memory/flow-caps.mjs")).default;
const { FLOW_TOOLS, PACK_BUDGET, callFlowTool } = await import("../src/mcp/flow-tools.mjs");
const { toolsFor, CAPTURE_MODES } = await import("../src/mcp/tools.mjs");
const { runsMain, STOP_EXIT } = await import("../src/flows/runs-cli.mjs");
const { flowsMain } = await import("../src/flows/cli.mjs");
const { compileFlows, allowedModels } = await import("../src/flows/enforce.mjs");
const { flowsVerdict, validFlows } = await import("../src/hooks/flows-verdict.mjs");
const { toolBefore } = await import("../src/hooks/tool-before.mjs");
const { routesFor } = await import("../src/hooks/routes.mjs");
const { buildSnapshot } = await import("../src/memory/guards-build.mjs");
const { testReviewToken } = await import("../testkit/memory-trust.mjs");

const opened = [];
after(() => {
  for (const h of opened) {
    try {
      h.close();
    } catch {}
  }
  fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

let n = 0;
async function store() {
  const dir = path.join(ROOT, `s${++n}`);
  fs.mkdirSync(path.join(dir, "flows"), { recursive: true });
  const h = await open({ dbPath: path.join(dir, "m.db") });
  opened.push(h);
  return { dir, h };
}
const ok = (line) => assert.ok(R.REPORT_PATTERNS.some((re) => re.test(line)), `off-grammar line: ${line}`);
const saveConfig = (dir, c) => fs.writeFileSync(path.join(dir, "flows", "config.json"), JSON.stringify(c));

test("schema v6: a fresh store has flow_runs and flow_lessons, and reopening is a no-op", async () => {
  assert.equal(SCHEMA_VERSION, 6);
  const { dir, h } = await store();
  assert.equal(h.get("SELECT MAX(version) AS v FROM schema_version").v, 6);
  for (const t of ["flow_runs", "flow_lessons"]) assert.ok(h.get("SELECT 1 AS x FROM sqlite_schema WHERE type = 'table' AND name = ?", [t]), t);
  h.close();
  const again = await open({ dbPath: path.join(dir, "m.db") });
  opened.push(again);
  assert.equal(again.get("SELECT COUNT(*) AS n FROM schema_version WHERE version = 6").n, 1);
});

test("the pack's caps copy equals flows/tiers.json", () => {
  const tiers = JSON.parse(fs.readFileSync(path.join(RUNTIME, "..", "flows", "tiers.json"), "utf8"));
  for (const [k, v] of Object.entries(tiers.presets)) assert.deepEqual(CAPS[k], { wave: v.wave, perRun: v.perRun, rounds: v.rounds, perRound: v.perRound ?? null, parts: v.parts ?? null }, k);
  assert.deepEqual(Object.keys(CAPS).sort(), Object.keys(tiers.presets).sort());
});

test("brakes: rounds and agents stop for good, a full round or a big wave refuses only that spawn, the saved wave only lowers", async () => {
  const { h } = await store();
  ok(R.startRun(h, { run_id: "run-brake1", preset: "build", host: "claude-code", saved: { caps: { wave: 2 } } }).line);
  const caps = JSON.parse(h.get("SELECT caps FROM flow_runs WHERE run_id = 'run-brake1'").caps);
  assert.equal(caps.wave, 2);
  // A saved wave above the shipped one never raises it.
  R.startRun(h, { run_id: "run-brake2", preset: "build", host: "codex", saved: { caps: { wave: 9 } } });
  assert.equal(JSON.parse(h.get("SELECT caps FROM flow_runs WHERE run_id = 'run-brake2'").caps).wave, 3);
  let s = R.stepRun(h, { run_id: "run-brake1", kind: "spawn", n: 3 });
  assert.equal(s.go, false);
  assert.equal(s.reason, "wave");
  ok(s.line);
  assert.equal(R.stepRun(h, { run_id: "run-brake1", kind: "spawn", n: 2 }).go, true, "a refused wave isn't sticky");
  for (let i = 0; i < CAPS.build.rounds; i++) assert.equal(R.stepRun(h, { run_id: "run-brake1", kind: "round" }).go, true);
  s = R.stepRun(h, { run_id: "run-brake1", kind: "round" });
  assert.deepEqual([s.go, s.reason], [false, "rounds"]);
  ok(s.line);
  // Once braked, every step stops, whatever its kind.
  assert.equal(R.stepRun(h, { run_id: "run-brake1", kind: "spawn" }).reason, "rounds");
  // The agents cap.
  R.startRun(h, { run_id: "run-agents", preset: "fix", host: "codex" });
  for (let i = 0; i < CAPS.fix.perRun; i++) assert.equal(R.stepRun(h, { run_id: "run-agents", kind: "spawn" }).go, true);
  assert.equal(R.stepRun(h, { run_id: "run-agents", kind: "spawn" }).reason, "agents");
  // Per round (project: 4): refused, then a new round lets spawns go again.
  R.startRun(h, { run_id: "run-round", preset: "project", host: "codex" });
  R.stepRun(h, { run_id: "run-round", kind: "round" });
  assert.equal(R.stepRun(h, { run_id: "run-round", kind: "spawn", n: 3 }).go, true);
  assert.equal(R.stepRun(h, { run_id: "run-round", kind: "spawn", n: 2 }).reason, "agents-per-round");
  R.stepRun(h, { run_id: "run-round", kind: "round" });
  assert.equal(R.stepRun(h, { run_id: "run-round", kind: "spawn", n: 2 }).go, true);
  // Parts: only parallel has them.
  assert.equal(R.stepRun(h, { run_id: "run-round", kind: "part" }).reason, "parts");
  // Restarting a run keeps its counters; another preset can't take its id.
  assert.match(R.startRun(h, { run_id: "run-agents", preset: "fix", host: "codex" }).line, /^flow-start: exists /);
  assert.throws(() => R.startRun(h, { run_id: "run-agents", preset: "build", host: "codex" }), /run-id-taken/);
  for (const bad of [{ run_id: "x", preset: "build", host: "codex" }, { run_id: "run-bad1", preset: "nope", host: "codex" }, { run_id: "run-bad2", preset: "build", host: "cursor" }, { run_id: "run-bad3", preset: "__proto__", host: "codex" }]) {
    assert.throws(() => R.startRun(h, bad), R.RunError);
  }
});

test("brake fixtures on Codex: `flows runs` from the shell, exit 3 on stop, every line in the grammar", async () => {
  const { dir, h } = await store();
  saveConfig(dir, { profile: { value: "budget" } });
  const lines = [];
  const o = { out: (l) => lines.push(l), root: dir, cwd: dir, handle: h, journal: async () => ({ ok: true }) };
  assert.equal(await runsMain(["start", "run-codex1", "project"], o), 0);
  assert.match(lines.at(-1), /host=codex profile=budget/);
  let rounds = 0;
  while ((await runsMain(["step", "run-codex1", "round"], o)) === 0) rounds++;
  assert.equal(rounds, CAPS.project.rounds);
  assert.equal(await runsMain(["step", "run-codex1", "spawn", "1"], o), STOP_EXIT);
  assert.equal(await runsMain(["finish", "run-codex1", "stopped"], o), 0);
  assert.equal(await runsMain(["step", "run-codex1", "round"], o), STOP_EXIT, "a finished run stops");
  assert.equal(await runsMain(["list"], o), 0);
  assert.equal(await runsMain(["step", "run-codex1", "round", "--force"], o), 2);
  assert.equal(await runsMain(["start", "run-codex2", "build", "--profile", "quality"], o), 2, "no argument picks the profile");
  for (const l of lines) ok(l);
  assert.ok(lines.includes("flow-error: bad-args"));
  assert.ok(lines.some((l) => /^flow-run: run-codex1 .* outcome=stopped .* braked=rounds /.test(l)));
});

test("nothing applies without review: lessons go to the pending journal from the agent, a proposal is only recorded, printed lessons are hashed", async () => {
  const { dir, h } = await store();
  saveConfig(dir, { profile: { value: "default", saved: "2026-12-01" } });
  const before = fs.readFileSync(path.join(dir, "flows", "config.json"), "utf8");
  const journaled = [];
  R.startRun(h, { run_id: "run-retro1", preset: "iterate", host: "claude-code" });
  const out = await R.finishRun(h, { run_id: "run-retro1", outcome: "done", lessons: ["Run the tests before the review round.", "  "], propose_profile: "budget", journal: async (e) => (journaled.push(...e), { ok: true }), pkg: "ad" });
  for (const l of out.lines) ok(l);
  assert.equal(journaled.length, 1);
  assert.deepEqual([journaled[0].source_speaker, journaled[0].provisional_eligible, journaled[0].prompt_source], ["agent", false, "flows-retro"]);
  assert.match(out.lines.find((l) => l.startsWith("flow-proposal:")), /not applied/);
  assert.equal(fs.readFileSync(path.join(dir, "flows", "config.json"), "utf8"), before, "the proposal changed no setting");
  assert.equal(h.get("SELECT COUNT(*) AS n FROM learnings").n, 0, "no note was written, accepted or not");
  assert.equal(R.printedLesson(h, "run the tests before the review round"), true, "case and end punctuation don't hide a printed lesson");
  assert.equal(R.printedLesson(h, "something else"), false);
  await assert.rejects(R.finishRun(h, { run_id: "run-retro1", outcome: "done", journal: async () => ({}) }), /already-finished/);
  // A journal that fails saves no hash and finishes nothing.
  R.startRun(h, { run_id: "run-retro2", preset: "build", host: "codex" });
  await assert.rejects(R.finishRun(h, { run_id: "run-retro2", outcome: "done", lessons: ["x lesson"], journal: async () => ({ ok: false }) }), /journal/);
  assert.equal(h.get("SELECT finished_at FROM flow_runs WHERE run_id = 'run-retro2'").finished_at, null);
  await assert.rejects(R.finishRun(h, { run_id: "run-retro2", outcome: "done", lessons: ["a", "b", "c", "d"], journal: async () => ({}) }), /too-many-lessons/);
  await assert.rejects(R.finishRun(h, { run_id: "run-retro2", outcome: "done", lessons: ["x".repeat(301)], journal: async () => ({}) }), /lesson-too-long/);
  assert.deepEqual(R.runCounters(h), { runs: 2, braked: 0, lessons: 1, proposals: 1 });
});

test("a printed lesson pasted back as a remember is the agent's draft, not typed (FD28)", async () => {
  const { dir, h } = await store();
  const cap = await import("../src/memory/capture-prompt.mjs");
  const { resolveProject } = await import("../src/memory/projects.mjs");
  const { promptSource } = await import("../src/hooks/prompt-source.mjs");
  const proj = path.join(dir, "proj");
  fs.mkdirSync(proj);
  resolveProject(proj);
  R.startRun(h, { run_id: "run-paste1", preset: "build", host: "claude-code" });
  await R.finishRun(h, { run_id: "run-paste1", outcome: "done", lessons: ["Always run lint before commit."], journal: async () => ({ ok: true }) });
  const typed = (p) => promptSource({ prompt: p }, { host: "claude", env: {}, scheduled: [] });
  const pasted = await cap.capturePrompt({ prompt: "remember always run lint before commit", session_id: "s1" }, { source: typed("x"), host: "claude", cwd: proj, handle: h, remember: "Always run lint before commit." });
  const own = await cap.capturePrompt({ prompt: "remember use pnpm here", session_id: "s1" }, { source: typed("x"), host: "claude", cwd: proj, handle: h, remember: "Use pnpm here." });
  const prov = (id) => h.get("SELECT provenance, status FROM learnings WHERE id = ?", [id]);
  assert.equal(prov(pasted.id).provenance, "agent");
  assert.equal(prov(pasted.id).status, "pending");
  assert.notEqual(prov(own.id).provenance, "agent");
});

test("the flows pack: at most 5 tools within its tools/list budget, unlisted by default, every answer in the grammar", async () => {
  assert.ok(FLOW_TOOLS.length <= PACK_BUDGET.tools);
  assert.deepEqual(FLOW_TOOLS.map((t) => t.name), ["flow_start", "flow_step", "flow_finish", "flow_runs", "flow_evolve"]);
  const chars = JSON.stringify(FLOW_TOOLS).length;
  assert.ok(chars <= PACK_BUDGET.chars, `${chars} chars > ${PACK_BUDGET.chars}`);
  for (const m of CAPTURE_MODES) assert.ok(!toolsFor(m).some((t) => t.name.startsWith("flow_")), m);
  for (const t of FLOW_TOOLS) assert.equal(t.inputSchema.additionalProperties, false, t.name);
  const { dir, h } = await store();
  const o = { root: dir, cwd: null, journal: async () => ({ ok: true }) };
  for (const [name, args] of [["flow_start", { run_id: "run-pack01", preset: "critique", host: "claude-code" }], ["flow_step", { run_id: "run-pack01", kind: "round" }], ["flow_step", { run_id: "run-pack01", kind: "round" }], ["flow_finish", { run_id: "run-pack01", outcome: "stopped", propose_profile: "quality" }], ["flow_runs", {}], ["flow_step", { run_id: "nope" }], ["flow_nope", {}]]) {
    for (const l of (await callFlowTool(h, name, args, o)).split("\n")) ok(l);
  }
});

function mcp(args, env) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(RUNTIME, "src", "mcp", "memory-server.mjs"), ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("error", reject);
    p.on("close", () => resolve(out.split("\n").filter(Boolean).map((l) => JSON.parse(l))));
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }) + "\n");
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
    p.stdin.end();
  });
}

test("the memory server lists the pack only with --packs flows", async () => {
  const env = { ...process.env, HOME: ROOT, USERPROFILE: ROOT, AD_MEMORY_DB: path.join(ROOT, "server.db") };
  const names = (msgs) => msgs.find((m) => m.id === 2)?.result?.tools?.map((t) => t.name) ?? [];
  const plain = names(await mcp([], env));
  const packed = names(await mcp(["--packs", "flows"], env));
  assert.ok(plain.length > 0 && !plain.some((n) => n.startsWith("flow_")));
  assert.deepEqual(packed.slice(plain.length), ["flow_start", "flow_step", "flow_finish", "flow_runs", "flow_evolve"]);
  assert.deepEqual(packed.slice(0, plain.length), plain);
});

// ---- FD33 (off by default; O15 open) ----

const flowsOn = compileFlows({ profile: { value: "budget" }, caps: { wave: 2 } });
const wf = (args) => ({ tool_name: "Workflow", tool_input: { name: "flow:build-run", args }, permission_mode: "default", cwd: ROOT });
const agent = (role, model) => ({ tool_name: "Agent", tool_input: { subagent_type: `flow:${role}`, prompt: "x", ...(model === undefined ? {} : { model }) }, permission_mode: "default", cwd: ROOT });

test("FD33 off by default: no entry compiled, the default matcher is unchanged, Codex never gets the matchers", () => {
  assert.equal(validFlows(flowsOn), true);
  const tb = (host, steps = []) => routesFor(steps, host).find((r) => r.event === "tool.before");
  assert.equal(tb("claude").matcher, "Bash|PowerShell|Write|Edit");
  assert.equal(tb("claude", ["flows-profile-check"]).matcher, "Bash|PowerShell|Write|Edit|Workflow|Agent");
  assert.equal(tb("codex", ["flows-profile-check"]).matcher, "Bash|Write|Edit");
  assert.equal(flowsVerdict(wf({ profile: "quality" }), undefined), null, "no entry: nothing to say");
});

test("FD33 verdicts: a mismatch asks, a match and non-flows calls pass", () => {
  assert.equal(flowsVerdict(wf({ profile: "budget", caps: { wave: 2 } }), flowsOn), null);
  assert.equal(flowsVerdict(wf({}), flowsOn), null);
  assert.match(flowsVerdict(wf({ profile: "quality" }), flowsOn).reason, /saved profile is budget/);
  assert.match(flowsVerdict(wf({ profile: "budget", caps: { wave: 3 } }), flowsOn).reason, /saved cap is 2/);
  assert.ok(flowsVerdict(wf({ caps: { wave: 0 } }), flowsOn));
  assert.equal(flowsVerdict({ tool_name: "Workflow", tool_input: { name: "someone-else", args: { profile: "quality" } } }, flowsOn), null);
  assert.ok(flowsVerdict({ tool_name: "Workflow", tool_input: { name: "decoy", workflow: "flow:build-run", args: { profile: "quality" } } }, flowsOn), "a decoy field doesn't hide a flows workflow");
  assert.match(flowsVerdict(agent("constructor", "x"), flowsOn).reason, /no saved tier/);
  const roles = allowedModels("budget");
  const scoutModel = roles.scout.models[0];
  assert.equal(flowsVerdict(agent("scout", scoutModel), flowsOn), null);
  assert.ok(flowsVerdict(agent("scout", "opus"), flowsOn), "a model the saved profile doesn't give the role asks");
  assert.equal(flowsVerdict(agent("planner"), flowsOn), roles.planner.none ? null : flowsVerdict(agent("planner"), flowsOn));
  assert.match(flowsVerdict(agent("ghost", "haiku"), flowsOn).reason, /no saved tier/);
  assert.equal(flowsVerdict({ tool_name: "Agent", tool_input: { subagent_type: "general-purpose", model: "opus" } }, flowsOn), null);
  assert.equal(flowsVerdict({ tool_name: "Bash", tool_input: { command: "ls" } }, flowsOn), null);
});

test("FD33 mutations: every corrupted entry asks for a flows call (never waves it through)", () => {
  const mutants = [
    { ...flowsOn, enforce: "true" },
    { ...flowsOn, profile: "turbo" },
    { ...flowsOn, wave: 9 },
    { ...flowsOn, wave: "2" },
    { ...flowsOn, roles: null },
    { ...flowsOn, roles: { ...flowsOn.roles, scout: { models: "haiku", none: false } } },
    { ...flowsOn, roles: { ...flowsOn.roles, scout: { models: [1], none: false } } },
    { ...flowsOn, roles: { ...flowsOn.roles, scout: { models: [], none: "yes" } } },
    [],
    "on",
    42,
  ];
  for (const m of mutants) {
    assert.equal(validFlows(m), false, JSON.stringify(m).slice(0, 80));
    assert.match(flowsVerdict(wf({ profile: "budget" }), m)?.reason ?? "", /can't be read/);
    assert.match(flowsVerdict(agent("scout", "haiku"), m)?.reason ?? "", /can't be read/);
    assert.equal(flowsVerdict({ tool_name: "Bash", tool_input: { command: "ls" } }, m), null);
  }
});

test("FD33 compile: only a review-token rebuild with enforce on writes the entry; a tokenless one keeps the previous entry exactly", async () => {
  const { dir, h } = await store();
  const token = testReviewToken();
  assert.equal(buildSnapshot(h, { root: dir, token }).flows, undefined, "no config: no entry");
  saveConfig(dir, { profile: { value: "budget" }, enforce: { value: "off" } });
  assert.equal(buildSnapshot(h, { root: dir, token }).flows, undefined, "enforce off: no entry");
  saveConfig(dir, { profile: { value: "budget" }, enforce: { value: "on", compiled: flowsOn } });
  const trusted = buildSnapshot(h, { root: dir, token });
  assert.deepEqual(trusted.flows, flowsOn);
  // A forged or broken compiled entry is never copied; the previous one stays.
  saveConfig(dir, { enforce: { value: "on", compiled: { ...flowsOn, wave: 7 } } });
  assert.equal(buildSnapshot(h, { root: dir, token }).flows, undefined);
  assert.deepEqual(buildSnapshot(h, { root: dir, token, previous: { ...trusted, generation: 1 } }).flows, flowsOn);
  fs.writeFileSync(path.join(dir, "flows", "config.json"), "{broken");
  assert.deepEqual(buildSnapshot(h, { root: dir, token, previous: { ...trusted, generation: 1 } }).flows, flowsOn, "an unreadable config keeps it");
  saveConfig(dir, { enforce: { value: "off" } });
  assert.equal(buildSnapshot(h, { root: dir, token, previous: { ...trusted, generation: 1 } }).flows, undefined, "only off drops it");
  // Tokenless: the config is not read; the previous entry stays, and none is added.
  saveConfig(dir, { enforce: { value: "on", compiled: compileFlows({ profile: { value: "quality" } }) } });
  assert.deepEqual(buildSnapshot(h, { root: dir, previous: { ...trusted, generation: 1 } }).flows, flowsOn);
  assert.equal(buildSnapshot(h, { root: dir, previous: null }).flows, undefined);
});

test("FD33 in tool.before: asks through the host's decision, nothing for non-flows calls, within the 150 ms budget", async () => {
  const { dir } = await store();
  fs.writeFileSync(path.join(dir, "guards.json"), JSON.stringify({ version: 1, generation: 1, projects: {}, global: { rules: [] }, ruleCount: 0, flows: flowsOn }));
  const ask = toolBefore(wf({ profile: "quality" }), { host: "claude", root: dir, log: () => {} });
  assert.equal(ask.hookSpecificOutput.permissionDecision, "ask");
  assert.match(ask.hookSpecificOutput.permissionDecisionReason, /saved profile is budget/);
  // A mode that can't show an ask denies (L7 D7).
  assert.equal(toolBefore({ ...wf({ profile: "quality" }), permission_mode: "bypassPermissions" }, { host: "claude", root: dir, log: () => {} }).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(toolBefore(wf({ profile: "budget" }), { host: "claude", root: dir, log: () => {} }), null);
  assert.equal(toolBefore({ tool_name: "Bash", tool_input: { command: "ls" }, cwd: dir }, { host: "claude", root: dir, log: () => {} }), null);
  // Without the entry (the default), flows calls pass untouched.
  const off = path.join(dir, "off");
  fs.mkdirSync(off);
  fs.writeFileSync(path.join(off, "guards.json"), JSON.stringify({ version: 1, generation: 1, projects: {}, global: { rules: [] }, ruleCount: 0 }));
  assert.equal(toolBefore(wf({ profile: "quality" }), { host: "claude", root: off, log: () => {} }), null);
  // The budget: the check (snapshot read included) for one call, median of 21.
  const times = [];
  for (let i = 0; i < 21; i++) {
    const t0 = process.hrtime.bigint();
    toolBefore(agent("scout", "opus"), { host: "claude", root: dir, log: () => {} });
    times.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  times.sort((a, b) => a - b);
  assert.ok(times[10] < 150, `median ${times[10]} ms`);
});

test("`flows enforce on|off`: the user's terminal only; on compiles the entry and recompiles on a profile change; off drops it", async () => {
  const { dir } = await store();
  const TOKEN = async () => ({ token: { test: true } });
  const isTok = (t) => Boolean(t?.test);
  const recompiled = [];
  const run = async (argv, o = {}) => {
    const lines = [];
    const code = await flowsMain(argv, { out: (l) => lines.push(String(l)), env: {}, home: ROOT, root: dir, isTTY: () => true, now: new Date("2026-12-05T00:00:00Z"), cwd: dir, isToken: isTok, recompile: async (a) => recompiled.push(a), ...o });
    return { code, lines };
  };
  const cfg = () => JSON.parse(fs.readFileSync(path.join(dir, "flows", "config.json"), "utf8"));
  assert.match((await run(["enforce"])).lines[0], /^enforce: off \(not saved\)/);
  assert.equal((await run(["enforce", "on"], { isTTY: () => false, token: TOKEN })).code, 1, "the agent's shell changes nothing");
  assert.equal(fs.existsSync(path.join(dir, "flows", "config.json")), false);
  assert.equal((await run(["enforce", "maybe"], { token: TOKEN })).code, 1);
  assert.equal((await run(["enforce", "on"], { token: TOKEN })).code, 0);
  assert.deepEqual(cfg().enforce.compiled, compileFlows({}));
  assert.equal((await run(["profile", "set", "budget"], { token: TOKEN })).code, 0);
  assert.equal(cfg().enforce.compiled.profile, "budget");
  assert.equal(recompiled.length, 2);
  assert.equal((await run(["enforce", "off"], { token: TOKEN })).code, 0);
  assert.equal(cfg().enforce.compiled, undefined);
  assert.equal(recompiled.length, 3, "turning it off recompiles too (the entry leaves guards.json)");
  assert.equal((await run(["profile", "set", "quality"], { token: TOKEN })).code, 0);
  assert.equal(recompiled.length, 3, "with enforcement off a profile change compiles nothing");
});
