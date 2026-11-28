// F1a: the rendered workflow scripts run against a fake host (agent() and parallel()):
// every agent carries agentType, the generated tier table is the only source of models
// (no role above a Sonnet session by default, FD45), caps are constants that args can only
// lower, and the spawns stay within each preset's cap (02 §1.3).

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSources } from "../src/flows/sources.mjs";
import { renderClaude } from "../src/flows/render-claude.mjs";

const SRC = loadSources();
const TREE = renderClaude(SRC);
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const RANK = { haiku: 0, sonnet: 1, opus: 2, fable: 3 };

/** Run a rendered script with a fake host; `reply(prompt, opts, n)` answers each agent. */
async function run(name, args, reply = () => "ok\nCONFIRMED-BLOCKING: 1\nCONTINUE") {
  const body = TREE[`workflows/${name}.js`].replace(/^export const meta = .*\n/, "");
  const calls = [];
  const agent = async (prompt, opts) => {
    calls.push({ prompt, opts });
    return reply(prompt, opts, calls.length);
  };
  const parallel = async (fns) => Promise.all(fns.map((f) => f()));
  let result;
  let error;
  try {
    result = await new AsyncFunction("args", "agent", "parallel", body)(args, agent, parallel);
  } catch (e) {
    error = e;
  }
  return { calls, result, error };
}

const ROOT = "/tmp/repo/.claude/worktrees/flows-r00001";
const base = (extra = {}) => ({ runId: "r00001", root: ROOT, meta: `${ROOT}/.flows-meta`, session: "sonnet", profile: "default", checks: ["npm test"], ...extra });
const ARGS = {
  "build-run": base({ plan: "the plan" }),
  "iterate-run": base({ task: "make it pass" }),
  "critique-run": base({}),
  "parallel-run": base({ plan: "the plan", parts: [1, 2, 3, 4, 5, 6].map((i) => ({ id: `p${i}`, root: `${ROOT}-p${i}`, wave: i <= 3 ? 1 : 2, files: [`f${i}`] })) }),
};

test("each script stays within its preset's cap, even when every round finds blocking issues", async () => {
  for (const [name, args] of Object.entries(ARGS)) {
    const preset = name.replace(/-run$/, "");
    const { calls, error, result } = await run(name, args);
    assert.equal(error, undefined, `${name}: ${error?.message}`);
    assert.ok(calls.length <= SRC.tiers.presets[preset].perRun, `${name}: ${calls.length} spawns`);
    assert.equal(result.spawned, calls.length);
    for (const c of calls) {
      assert.match(c.opts.agentType, /^flow:[a-z-]+$/, `${name}: agentType`);
      assert.ok(c.prompt.includes(`Run root: ${ROOT}`), `${name}: the brief carries the root`);
    }
  }
});

test("iterate-run reaches its last round and never exceeds 5 agents per round", async () => {
  // Checks pass the bar every round, but the evaluator never says STOP: the widest run.
  const { calls, result } = await run("iterate-run", ARGS["iterate-run"], () => "CONFIRMED-BLOCKING: 0\nCONTINUE");
  assert.equal(result.rounds, 5);
  assert.equal(result.verdict, "CONTINUE");
  assert.equal(calls.length, 26, "the baseline tester plus 5 rounds of 5");
  const perRound = {};
  for (const c of calls) {
    const m = /-(\d+)$/.exec(c.opts.label);
    if (m) perRound[m[1]] = (perRound[m[1]] ?? 0) + 1;
  }
  for (const n of Object.values(perRound)) assert.ok(n <= 5);
});

test("models come only from the tier table: none above a Sonnet or Haiku session by default", async () => {
  for (const session of ["haiku", "sonnet", "opus", "unknown", "opusplan"]) {
    for (const [name, args] of Object.entries(ARGS)) {
      const { calls } = await run(name, { ...args, session });
      for (const c of calls) {
        if (!c.opts.model) continue;
        assert.equal(c.opts.model, "haiku", `${name}/${session}: ${c.opts.agentType} got ${c.opts.model}`);
        if (session in RANK) assert.ok(RANK[c.opts.model] < RANK[session], `${name}/${session}: ${c.opts.model} not below the session`);
      }
    }
  }
});

test("quality upgrades deep roles to opus below Opus, and nothing on Opus or Fable", async () => {
  const sonnet = await run("build-run", { ...ARGS["build-run"], profile: "quality" });
  assert.ok(sonnet.calls.some((c) => c.opts.agentType === "flow:reviewer" && c.opts.model === "opus"));
  for (const session of ["opus", "fable"]) {
    const { calls } = await run("build-run", { ...ARGS["build-run"], profile: "quality", session });
    for (const c of calls) assert.ok(!c.opts.model || c.opts.model === "haiku", `${session}: ${c.opts.model}`);
  }
});

test("args can lower caps but never raise them; a forged profile or session falls back", async () => {
  const raised = await run("build-run", { ...ARGS["build-run"], caps: { perRun: 99, rounds: 9, wave: 20 } });
  assert.deepEqual(raised.result.caps, { wave: 3, perRun: 12, rounds: 2, perRound: null });
  const lowered = await run("build-run", { ...ARGS["build-run"], caps: { perRun: 3, wave: 2 } });
  assert.match(lowered.error?.message ?? "", /agent cap for this run \(3\)/);
  const forged = await run("build-run", { ...ARGS["build-run"], profile: "turbo", session: "opus-9" });
  assert.equal(forged.result.profile, "default");
  assert.equal(forged.result.family, "unknown");
  for (const c of forged.calls) assert.ok(!c.opts.model || c.opts.model === "haiku");
});

test("parallel-run builds parts in waves of at most 3 and refuses more than 6 parts", async () => {
  let inFlight = 0;
  let peak = 0;
  const reply = async () => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setImmediate(r));
    inFlight--;
    return "CONFIRMED-BLOCKING: 0";
  };
  const ok = await run("parallel-run", ARGS["parallel-run"], reply);
  assert.equal(ok.error, undefined);
  assert.ok(peak <= 3, `peak ${peak}`);
  const seven = await run("parallel-run", { ...ARGS["parallel-run"], parts: [...ARGS["parallel-run"].parts, { id: "p7", root: `${ROOT}-p7` }] });
  assert.match(seven.error?.message ?? "", /at most 6 parts/);
});

test("a script refuses without a run id, root or meta folder", async () => {
  for (const drop of ["runId", "root", "meta"]) {
    const args = { ...ARGS["build-run"] };
    delete args[drop];
    const { error, calls } = await run("build-run", args);
    assert.ok(error, drop);
    assert.equal(calls.length, 0);
  }
  const rel = await run("build-run", { ...ARGS["build-run"], root: "relative/path" });
  assert.match(rel.error?.message ?? "", /no run root/);
});
