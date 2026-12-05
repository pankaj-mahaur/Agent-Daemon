// F1f, more presets (plugin-skills-workflows 05 §F1f, 02 §3.5, §3.6): `fix`, `project`, the
// `researcher` role and the two run scripts. Goldens for the text and the context lines are
// pinned by flows-text and flows-context (every rendered file, every session family); this
// file adds what is specific to F1f: the researcher's tools, the tier clamps for its role, the
// scripts' stop states and cost bounds against a fake host, the F1i replacement map for a full
// version, and a scan that no personal wording from the library snapshot survived.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSources, parseFrontmatter } from "../src/flows/sources.mjs";
import { renderClaude } from "../src/flows/render-claude.mjs";
import { validateTree } from "../src/flows/validate.mjs";
import { lintTree } from "../src/flows/lint.mjs";
import { measureBudgets } from "../src/flows/budgets.mjs";
import { FULL_PRESETS, LITE_PRESETS, MODEL_SKILLS, PRESETS, ROLES, TYPED_BLOCKS, WORKFLOWS } from "../src/flows/catalog.mjs";
import { effectiveFamily, resolveCall, tierTable } from "../src/flows/tiers.mjs";
import { flowsDoctorRows, flowsOverlaps, installedFlows, skippedRecipes } from "../src/flows/replacements.mjs";
import { computeContext } from "../src/flows/context.mjs";

const SRC = loadSources();
const TREE = renderClaude(SRC);
const TABLE = SRC.tiers;
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const RANK = { haiku: 0, sonnet: 1, opus: 2, fable: 3 };
const FAMILIES = ["haiku", "sonnet", "opus", "fable", "opusplan", "unknown"];

// ---------------------------------------------------------------- the catalog

test("the catalog gains fix, project and the researcher; lite is still the four", () => {
  assert.deepEqual([...LITE_PRESETS], ["build", "iterate", "critique", "parallel"]);
  assert.deepEqual([...FULL_PRESETS], ["fix", "project"]);
  const skills = Object.keys(TREE).filter((p) => p.startsWith("skills/")).map((p) => p.split("/")[1]).sort();
  assert.deepEqual(skills, [...PRESETS, ...TYPED_BLOCKS, ...MODEL_SKILLS].sort());
  assert.ok(ROLES.includes("researcher") && "agents/researcher.md" in TREE);
  assert.ok(WORKFLOWS.includes("fix-run") && WORKFLOWS.includes("project-run"));
  for (const p of FULL_PRESETS) {
    const front = parseFrontmatter(TREE[`skills/${p}/SKILL.md`]).front;
    assert.equal(front["disable-model-invocation"], true, `${p} is typed only`);
    assert.match(front.description, new RegExp(`Typed only: /flow:${p} `));
  }
  assert.deepEqual(validateTree(TREE), []);
  assert.deepEqual(lintTree(TREE), []);
  assert.deepEqual(measureBudgets(TREE).findings, [], "10 agent files and 6 workflows are within the full budgets");
});

test("the researcher reads and searches the web, and nothing else; only it has web tools", () => {
  const tools = (text) => String(parseFrontmatter(text).front.tools).split(",").map((t) => t.trim());
  assert.deepEqual(tools(TREE["agents/researcher.md"]), ["Read", "Grep", "Glob", "WebSearch", "WebFetch"]);
  assert.ok(!("model" in parseFrontmatter(TREE["agents/researcher.md"]).front));
  const withTools = (file, line) => ({ ...TREE, [file]: TREE[file].replace(/^tools: .*$/m, `tools: ${line}`) });
  const rules = (tree) => validateTree(tree).map((f) => f.rule);
  assert.ok(rules(withTools("agents/researcher.md", "Read, Grep, Glob, WebSearch, WebFetch, Bash")).includes("read-only"), "the researcher with a shell");
  assert.ok(rules(withTools("agents/researcher.md", "Read, Grep, Glob, WebSearch, WebFetch, Edit")).includes("read-only"), "the researcher with an edit tool");
  assert.ok(rules(withTools("agents/reviewer.md", "Read, Grep, Glob, WebFetch")).includes("read-only"), "a reviewer with the web");
  assert.ok(rules(withTools("agents/implementer.md", "Read, Grep, Glob, Edit, Write, Bash, WebSearch")).includes("web-tools"), "an implementer with the web");
  const body = TREE["agents/researcher.md"];
  assert.match(body, /VERIFIED/);
  assert.match(body, /UNVERIFIED/);
  assert.match(body, /never carries the user's name/);
});

test("the fix and project texts hold their promised steps, caps and stops", () => {
  const fix = TREE["skills/fix/SKILL.md"];
  for (const s of ["Baseline", "Reproduce", "Find the cause", "Fix", "Prove", "Review once", "services up → data present → cache stale → request correct → code wrong", "never as fixed", "Never loosen a security or validation check", "wrong environment or account"]) assert.ok(fix.includes(s), `fix: ${s}`);
  assert.match(fix, /wave 3, at most 8 agents per run, at most 1 review round/);
  const project = TREE["skills/project/SKILL.md"];
  for (const s of ["Clarify", "researcher", "Plan v1", "technical", "product", "VERIFIED", "Done-when", "final", "Approve the final plan", "--continue", "/flow:iterate", "folder the user names"]) assert.ok(project.includes(s), `project: ${s}`);
  assert.match(project, /wave 3, at most 4 agents per round, at most 24 agents per run, at most 5 plan-review rounds/);
  assert.match(project, /\| sonnet \| haiku\/low \| -\/high \|[^\n]*-\/medium \|/, "the full fallback table has the researcher column");
  assert.doesNotMatch(project, /\| sonnet \|[^\n]*opus/);
  // The lite table stays without a researcher column.
  assert.doesNotMatch(TREE["skills/build/SKILL.md"], /\| researcher/);
});

test("no personal wording from the library snapshot reached the new text", () => {
  const sources = ["presets/fix.md", "presets/project.md", "roles/researcher.md", "roles/reviewer.md", "parts/fallback-full.md", "workflows/fix-run.js", "workflows/project-run.js"];
  const files = Object.fromEntries([
    ...SRC.presets.map((s) => [`presets/${s.name}.md`, s.body]),
    ...SRC.roles.map((s) => [`roles/${s.name}.md`, s.body]),
    ...Object.entries(SRC.parts).map(([k, v]) => [`parts/${k}.md`, v]),
    ...SRC.workflows.map((w) => [w.file, w.text]),
  ]);
  // Generic markers only (a name list would itself be personal): the owner-voice wording, the snapshot's own tooling, a quoted-prompt
  // column, a third-person "he", and any Devanagari.
  const PERSONAL = /\bowner\b|assistant project|pa-library|\bhe (?:says|approves|decides|pasted)\b|\bhis (?:voice|output)\b|triggers:|[\u{900}-\u{97f}]/iu;
  for (const f of sources) {
    assert.ok(f in files, f);
    assert.doesNotMatch(files[f], PERSONAL, f);
  }
  for (const p of ["skills/fix/SKILL.md", "skills/project/SKILL.md", "agents/researcher.md", "workflows/fix-run.js", "workflows/project-run.js"]) assert.doesNotMatch(TREE[p], PERSONAL, p);
});

// ---------------------------------------------------------------- tiers: the researcher and the clamps

test("the researcher's tier by profile and session: never above the session unless quality asks", () => {
  const r = (family, profile) => resolveCall(TABLE, { family, profile, role: "researcher" });
  assert.deepEqual(r("sonnet", "default"), { model: null, effort: "medium" });
  assert.deepEqual(r("haiku", "default"), { model: null, effort: "medium" });
  assert.deepEqual(r("opus", "default"), { model: null, effort: "medium" });
  assert.deepEqual(r("sonnet", "budget"), { model: "haiku", effort: "low" });
  assert.deepEqual(r("haiku", "budget"), { model: null, effort: "low" });
  assert.deepEqual(r("sonnet", "quality"), { model: "opus", effort: "high" });
  assert.deepEqual(r("haiku", "quality"), { model: "opus", effort: "high" });
  assert.deepEqual(r("opus", "quality"), { model: null, effort: "high" });
  assert.deepEqual(r("fable", "quality"), { model: null, effort: "high" });
  assert.deepEqual(r("sonnet", "inherit"), { model: null, effort: null });
  assert.deepEqual(r("unknown", "default"), { model: null, effort: "medium" });
  assert.deepEqual(r("unknown", "budget"), { model: "haiku", effort: "low" });
});

test("clamp: no role, the researcher included, runs above the session in any profile but quality", () => {
  for (const profile of ["default", "budget", "inherit"]) {
    const t = tierTable(TABLE, profile);
    for (const family of FAMILIES) {
      for (const role of TABLE.roles) {
        const call = t[family][role];
        const ran = effectiveFamily(family, role, call);
        if (family === "unknown" || family === "opusplan") {
          assert.ok(!call.model || call.model === "haiku" || (family === "opusplan" && role === "planner"), `${profile}/${family}/${role}: ${call.model}`);
        } else assert.ok(RANK[ran] <= RANK[family], `${profile}/${family}/${role} runs on ${ran}`);
      }
    }
  }
  // quality never puts the researcher below what default gives it
  for (const family of FAMILIES) {
    const q = resolveCall(TABLE, { family, profile: "quality", role: "researcher" });
    const d = resolveCall(TABLE, { family, profile: "default", role: "researcher" });
    assert.ok((RANK[effectiveFamily(family, "researcher", q)] ?? 0) >= (RANK[effectiveFamily(family, "researcher", d)] ?? 0), family);
  }
});

test("context: the researcher is in every tier row and the cost lines name fix and project", () => {
  for (const family of ["haiku", "sonnet", "opus", "fable", "opusplan", "unknown"]) {
    const { lines } = computeContext({ project: os.tmpdir(), env: { PATH: process.env.PATH }, home: os.tmpdir(), root: path.join(os.tmpdir(), "ad-f1f-none"), git: () => ({ ok: false, stdout: "" }) });
    const row = lines.find((l) => l.startsWith(`tier default ${family}:`));
    assert.match(row ?? "", / researcher=-\/medium$/, family);
  }
  const { lines } = computeContext({ project: os.tmpdir(), env: { PATH: process.env.PATH }, home: os.tmpdir(), root: path.join(os.tmpdir(), "ad-f1f-none"), git: () => ({ ok: false, stdout: "" }) });
  assert.ok(lines.includes("cost fix: agents<=8 wave=3 rounds<=1"));
  assert.ok(lines.includes("cost project: agents<=24 wave=3 rounds<=5 per-round<=4"));
  assert.ok(lines.includes("tier quality sonnet: " + lines.find((l) => l.startsWith("tier quality sonnet:")).slice("tier quality sonnet: ".length)));
  assert.match(lines.find((l) => l.startsWith("tier quality sonnet:")), / researcher=opus\/high$/);
});

// ---------------------------------------------------------------- the scripts against a fake host

async function run(name, args, reply) {
  const body = TREE[`workflows/${name}.js`].replace(/^export const meta = .*\n/, "");
  const calls = [];
  let live = 0;
  let peak = 0;
  const agent = async (prompt, opts) => {
    calls.push({ prompt, opts });
    live++;
    peak = Math.max(peak, live);
    await new Promise((r) => setImmediate(r));
    live--;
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
  return { calls, result, error, peak };
}

const ROOT = "/tmp/repo/.claude/worktrees/flows-r00001";
const BASE_SHA = "b".repeat(40);
const base = (extra = {}) => ({ runId: "r00001", root: ROOT, meta: `${ROOT}/.flows-meta`, base: BASE_SHA, session: "sonnet", profile: "default", checks: ["npm test"], ...extra });
const FIX = base({ task: "login fails after the second attempt" });
const PROJECT = base({ goal: "a billing subsystem", scope: "no new vendor", questions: ["how does the vendor charge", "which store survives a restart", "how others built it"] });
const role = (c) => c.opts.agentType.replace("flow:", "");
const roles = (calls) => calls.map(role);

const SHA = "c".repeat(40);
const CAUSE = "ROOT-CAUSE: the session cache keeps a stale token after the second failed login";
const FIX_OK = (p) => (/Baseline: run/.test(p) ? `ran\nSNAPSHOT end-0: ${SHA}` : /Reproduce this bug/.test(p) ? "REPRODUCED: yes" : /Find the root cause/.test(p) ? CAUSE : /First confirm the root cause/.test(p) ? "FIXED: yes" : /PROVED/.test(p) ? "PROVED: yes" : "CONFIRMED-BLOCKING: 1");

test("fix-run: the full path spawns exactly the planned agents, within the cost bound", async () => {
  const { calls, result, error } = await run("fix-run", FIX, FIX_OK);
  assert.equal(error, undefined);
  assert.deepEqual(roles(calls), ["tester", "implementer", "scout", "planner", "implementer", "tester", "reviewer", "validator"]);
  assert.equal(calls.length, TABLE.presets.fix.perRun, "the cost bound is exactly the widest path");
  assert.equal(result.spawned, calls.length);
  assert.equal(result.state, "done");
  assert.equal(result.open, 1, "the confirmed blocking finding is reported, not patched");
  for (const c of calls) assert.match(c.opts.agentType, /^flow:[a-z-]+$/);
  assert.match(calls[0].prompt, /flows-pointer-check --run r00001/);
  assert.ok(calls[1].prompt.includes("login fails after the second attempt"), "the bug report reaches the reproducer");
});

test("fix-run: light depth skips the review; a bug that won't reproduce stops with its reason", async () => {
  const light = await run("fix-run", { ...FIX, depth: "light" }, FIX_OK);
  assert.deepEqual(roles(light.calls).slice(-2), ["implementer", "tester"]);
  assert.equal(light.calls.length, 6);
  const no = await run("fix-run", FIX, (p) => (/Reproduce this bug/.test(p) ? "I tried the login twice.\nREPRODUCED: no" : FIX_OK(p)));
  assert.equal(no.calls.length, 2, "the baseline and the reproduction, then it stops");
  assert.equal(no.result.state, "needs-input");
  assert.equal(no.result.reason, "not-reproduced");
  assert.match(no.result.reproduction, /tried the login/);
});

test("fix-run: no named root cause, or a fix that doesn't prove, stops and asks instead of patching on", async () => {
  const unknown = await run("fix-run", FIX, (p) => (/Find the root cause/.test(p) ? "ROOT-CAUSE: unknown" : FIX_OK(p)));
  assert.equal(unknown.result.reason, "no-root-cause");
  assert.deepEqual(roles(unknown.calls), ["tester", "implementer", "scout", "planner"]);
  const unproved = await run("fix-run", FIX, (p) => (/PROVED/.test(p) ? "2 failing\nPROVED: no" : FIX_OK(p)));
  assert.equal(unproved.result.reason, "not-proved");
  assert.equal(unproved.calls.length, 6, "no review of a fix that doesn't hold");
  // a model that merely mentions the words doesn't pass the gate
  const chatty = await run("fix-run", FIX, (p) => (/Reproduce this bug/.test(p) ? "I could not say REPRODUCED: yes here" : FIX_OK(p)));
  assert.equal(chatty.result.reason, "not-reproduced");
});

test("fix-run gates read the LAST verdict line, exactly: a quoted or hedged yes does not pass", async () => {
  const gate = (key, bad, reason) => async () => {
    const r = await run("fix-run", FIX, (p) => (new RegExp(key).test(p) ? bad : FIX_OK(p)));
    assert.equal(r.result.reason, reason, bad);
  };
  await gate("Reproduce this bug", "REPRODUCED: no\nthe log said REPRODUCED: yes in an old run\nREPRODUCED: no", "not-reproduced")();
  await gate("Reproduce this bug", "REPRODUCED: yes, sometimes", "not-reproduced")();
  await gate("PROVED", "PROVED: yes, except test X still fails", "not-proved")();
  await gate("PROVED", "PROVED: yes\nPROVED: no", "not-proved")();
  await gate("First confirm the root cause", "FIXED: no, the evidence does not hold", "cause-not-confirmed")();
  // the last line wins in the other direction too
  const ok = await run("fix-run", FIX, (p) => (/PROVED/.test(p) ? "PROVED: no (draft)\nPROVED: yes" : FIX_OK(p)));
  assert.equal(ok.result.state, "done");
});

test("fix-run: a root cause that is only a placeholder, or too short, is no root cause", async () => {
  for (const bad of ["ROOT-CAUSE: <one sentence with its evidence>", "ROOT-CAUSE: none", "ROOT-CAUSE: n/a", "ROOT-CAUSE: undetermined", "ROOT-CAUSE: a cache", "no verdict line at all"]) {
    const r = await run("fix-run", FIX, (p) => (/Find the root cause/.test(p) ? bad : FIX_OK(p)));
    assert.equal(r.result.reason, "no-root-cause", bad);
  }
});

test("fix-run: a missing baseline snapshot stops the run; a validator without a count is silent, never zero", async () => {
  const nosnap = await run("fix-run", FIX, (p) => (/Baseline: run/.test(p) ? "ran, no snapshot line" : FIX_OK(p)));
  assert.equal(nosnap.result.reason, "no-baseline-snapshot");
  assert.equal(nosnap.calls.length, 1);
  for (const reply of ["CONFIRMED BLOCKING: 2", "CONFIRMED-BLOCKING: two", "truncated"]) {
    const r = await run("fix-run", FIX, (p, o) => (o.label === "validate-1" ? reply : FIX_OK(p)));
    assert.equal(r.result.reason, "validator-silent", reply);
    assert.notEqual(r.result.state, "done");
  }
  // the validator's own last line wins over a count quoted from a finding
  const last = await run("fix-run", FIX, (p, o) => (o.label === "validate-1" ? "the reviewer wrote CONFIRMED-BLOCKING: 0\nCONFIRMED-BLOCKING: 3" : FIX_OK(p)));
  assert.equal(last.result.open, 3);
});

test("fix-run: a lowered cap below its six-agent path is refused before any spawn; a hint reaches the agents after the stop", async () => {
  const low = await run("fix-run", { ...FIX, caps: { perRun: 5 } }, FIX_OK);
  assert.match(low.error?.message ?? "", /below the six agents/);
  assert.equal(low.calls.length, 0);
  const six = await run("fix-run", { ...FIX, caps: { perRun: 6 } }, FIX_OK);
  assert.equal(six.result.state, "done");
  assert.equal(six.result.reviewed, false, "the review is skipped when it doesn't fit, and the result says so");
  assert.equal(six.calls.length, 6);
  const seven = await run("fix-run", { ...FIX, caps: { perRun: 7 } }, FIX_OK);
  assert.equal(seven.result.reviewed, false, "a review needs both the reviewer and the validator");
  assert.equal(seven.calls.length, 6);
  // a user's answer after a stop changes only the prompts from the stop on
  const first = await run("fix-run", FIX, (p) => (/Reproduce this bug/.test(p) ? "REPRODUCED: no" : FIX_OK(p)));
  const again = await run("fix-run", { ...FIX, hint: "it only fails on the second login" }, FIX_OK);
  assert.deepEqual(first.calls[0].prompt, again.calls[0].prompt, "the baseline prompt is unchanged, so the host replays it");
  assert.ok(again.calls[1].prompt.includes("it only fails on the second login"));
  assert.equal(again.result.state, "done");
  assert.ok(!(await run("fix-run", FIX, FIX_OK)).calls[1].prompt.includes("The user adds"), "no hint, no extra line");
});

test("fix-run needs a bug report and at least one check, before any spawn", async () => {
  for (const [args, re] of [[{ ...FIX, task: undefined }, /no bug report/], [{ ...FIX, checks: [] }, /at least one check/], [{ ...FIX, checks: undefined }, /at least one check/]]) {
    const { error, calls } = await run("fix-run", args, FIX_OK);
    assert.match(error?.message ?? "", re);
    assert.equal(calls.length, 0);
  }
});

const PROJECT_BLOCKING = () => "CONFIRMED-BLOCKING: 2";

test("project-run: the widest path is exactly the cost bound, at most 4 agents per round, waves of 3", async () => {
  const { calls, result, error, peak } = await run("project-run", PROJECT, PROJECT_BLOCKING);
  assert.equal(error, undefined);
  assert.equal(calls.length, TABLE.presets.project.perRun, "the planning stage's widest path is the cost line");
  assert.equal(result.spawned, calls.length);
  assert.equal(result.rounds, 5);
  assert.equal(result.state, "needs-input");
  assert.equal(result.reason, "plan-not-final", "a critical still open in the last round is shown, not patched around");
  assert.deepEqual(result.ledger.map((l) => l.blocking), [2, 2, 2, 2, 2]);
  assert.ok(peak <= 3, `peak ${peak}`);
  const perRound = {};
  for (const c of calls) {
    const m = /-(\d+)$/.exec(c.opts.label);
    if (m && /^(review|validate|revise)/.test(c.opts.label)) perRound[m[1]] = (perRound[m[1]] ?? 0) + 1;
  }
  assert.deepEqual(Object.values(perRound), [4, 4, 4, 4, 3], "four a round, three in the last (no revision after it)");
  assert.deepEqual(roles(calls).slice(0, 5), ["tester", "researcher", "researcher", "researcher", "planner"]);
  for (const c of calls) assert.match(c.opts.agentType, /^flow:[a-z-]+$/);
});

test("project-run: a plan that holds in round 1 is final, with both lenses and a fresh validator", async () => {
  const { calls, result } = await run("project-run", PROJECT, (p, o) => (o.label.startsWith("plan-v1") ? "PLAN v1" : "CONFIRMED-BLOCKING: 0"));
  assert.equal(result.state, "final");
  assert.equal(result.rounds, 1);
  assert.equal(result.plan, "PLAN v1");
  assert.deepEqual(calls.map((c) => c.opts.label), ["precondition", "research-1", "research-2", "research-3", "plan-v1", "review-technical-1", "review-product-1", "validate-1"]);
  const lenses = calls.filter((c) => c.opts.label.startsWith("review-")).map((c) => c.prompt);
  assert.ok(lenses[0].includes("Lens: technical") && /against the code or its documentation/.test(lenses[0]));
  assert.ok(lenses[1].includes("Lens: product") && /two lists: cut/.test(lenses[1]));
  assert.ok(lenses.every((p) => /Severity: critical/.test(p) && /A risk that a spike or a gate with a fallback already covers is medium/.test(p) && p.includes("PLAN v1")));
  const research = calls.filter((c) => c.opts.agentType === "flow:researcher");
  assert.deepEqual(research.map((c) => /which store survives a restart|how does the vendor charge|how others built it/.exec(c.prompt)?.[0]), ["how does the vendor charge", "which store survives a restart", "how others built it"]);
  assert.ok(research.every((c) => /VERIFIED or UNVERIFIED/.test(c.prompt)));
});

test("project-run: each round revises the plan the next round reviews; no questions means no research", async () => {
  let round = 0;
  const { calls, result } = await run("project-run", { ...PROJECT, questions: [] }, (p, o) => {
    if (o.label === "plan-v1") return "PLAN v1";
    if (o.label.startsWith("revise")) return `PLAN v${++round + 1}`;
    return /^validate-1$/.test(o.label) ? "CONFIRMED-BLOCKING: 1" : "CONFIRMED-BLOCKING: 0";
  });
  assert.equal(result.state, "final");
  assert.equal(result.rounds, 2);
  assert.ok(!calls.some((c) => c.opts.agentType === "flow:researcher"));
  const round2 = calls.filter((c) => c.opts.label.endsWith("-2") && c.opts.label.startsWith("review-"));
  assert.ok(round2.every((c) => c.prompt.includes("PLAN v2") && !c.prompt.includes("PLAN v1")), "round 2 reviews the revised plan");
  assert.equal(result.plan, "PLAN v2");
});

test("project-run: a validator without a count is silent, never zero: the plan is not final", async () => {
  for (const reply of ["CONFIRMED BLOCKING: 0", "all fine", "CONFIRMED-BLOCKING: none"]) {
    const r = await run("project-run", PROJECT, (p, o) => (o.label === "validate-1" ? reply : "CONFIRMED-BLOCKING: 0"));
    assert.equal(r.result.state, "needs-input", reply);
    assert.equal(r.result.reason, "validator-silent");
    assert.equal(r.calls.filter((c) => c.opts.label.startsWith("review-")).length, 2, "stops after the first round");
  }
  const last = await run("project-run", PROJECT, (p, o) => (o.label.startsWith("validate") ? "a finding said CONFIRMED-BLOCKING: 0\nCONFIRMED-BLOCKING: 1" : "plan"));
  assert.equal(last.result.open, 1);
});

test("project-run: lowered caps stop the run with the plan so far instead of throwing mid-run", async () => {
  const tight = await run("project-run", { ...PROJECT, caps: { perRun: 9 } }, PROJECT_BLOCKING);
  assert.equal(tight.error, undefined);
  assert.equal(tight.result.state, "needs-input");
  assert.equal(tight.result.reason, "cap-reached");
  assert.ok(tight.result.plan, "the plan so far is returned");
  assert.ok(tight.calls.length <= 9);
  const below = await run("project-run", { ...PROJECT, caps: { perRun: 4 } }, PROJECT_BLOCKING);
  assert.match(below.error?.message ?? "", /below the 6 agents|below the \d+ agents/);
  assert.equal(below.calls.length, 0);
  const round = await run("project-run", { ...PROJECT, caps: { perRound: 2 } }, PROJECT_BLOCKING);
  assert.match(round.error?.message ?? "", /needs 3 agents/);
});

test("project-run: a relaunch with the plan so far skips research and plan v1, applies the notes, and stays within the cost bound", async () => {
  const r = await run("project-run", { ...PROJECT, plan: "PLAN v3", notes: "split part 2 in two" }, (p, o) => (o.label === "revise-notes" ? "PLAN v4" : "CONFIRMED-BLOCKING: 2"));
  assert.ok(!r.calls.some((c) => c.opts.agentType === "flow:researcher" || c.opts.label === "plan-v1"));
  assert.deepEqual(r.calls.slice(0, 2).map((c) => c.opts.label), ["precondition", "revise-notes"]);
  assert.ok(r.calls[1].prompt.includes("split part 2 in two") && r.calls[1].prompt.includes("PLAN v3"));
  assert.ok(r.calls[2].prompt.includes("PLAN v4"), "review starts from the revised plan");
  assert.ok(r.calls.length <= TABLE.presets.project.perRun);
  assert.equal(r.result.resumed, true);
  const same = await run("project-run", { ...PROJECT, plan: "PLAN v3" }, () => "CONFIRMED-BLOCKING: 0");
  assert.equal(same.result.state, "final");
  assert.equal(same.result.plan, "PLAN v3");
  assert.deepEqual(same.calls.map((c) => c.opts.label), ["precondition", "review-technical-1", "review-product-1", "validate-1"]);
});

test("project-run: caps only lower; a forged goal, profile, session or too many question sets are clamped", async () => {
  const raised = await run("project-run", { ...PROJECT, caps: { perRun: 99, rounds: 9, wave: 20, perRound: 99 } }, PROJECT_BLOCKING);
  assert.deepEqual(raised.result.caps, { wave: 3, perRun: 24, rounds: 5, perRound: 4 });
  const two = await run("project-run", { ...PROJECT, caps: { rounds: 2 } }, PROJECT_BLOCKING);
  assert.equal(two.result.rounds, 2);
  const many = await run("project-run", { ...PROJECT, questions: ["a", "b", "c", "d", "e"] }, PROJECT_BLOCKING);
  assert.equal(many.calls.filter((c) => c.opts.agentType === "flow:researcher").length, 3, "at most 3 question sets");
  const none = await run("project-run", { ...PROJECT, goal: "" }, PROJECT_BLOCKING);
  assert.match(none.error?.message ?? "", /no goal/);
  assert.equal(none.calls.length, 0);
  const forged = await run("project-run", { ...PROJECT, profile: "turbo", session: "opus-9" }, PROJECT_BLOCKING);
  assert.equal(forged.result.profile, "default");
  assert.equal(forged.result.family, "unknown");
  for (const c of forged.calls) assert.ok(!c.opts.model || c.opts.model === "haiku");
});

test("clamp: neither script puts any role above the session by default; quality upgrades only below Opus", async () => {
  for (const session of ["haiku", "sonnet", "opus", "fable", "unknown"]) {
    for (const [name, args, reply] of [["fix-run", FIX, FIX_OK], ["project-run", PROJECT, PROJECT_BLOCKING]]) {
      const { calls } = await run(name, { ...args, session }, reply);
      for (const c of calls) {
        if (!c.opts.model) continue;
        assert.equal(c.opts.model, "haiku", `${name}/${session}/${role(c)}`);
        if (session in RANK) assert.ok(RANK[c.opts.model] < RANK[session]);
      }
    }
  }
  const q = await run("project-run", { ...PROJECT, profile: "quality" }, PROJECT_BLOCKING);
  assert.ok(q.calls.filter((c) => c.opts.agentType === "flow:researcher").every((c) => c.opts.model === "opus" && c.opts.effort === "high"));
  for (const session of ["opus", "fable"]) {
    const { calls } = await run("project-run", { ...PROJECT, profile: "quality", session }, PROJECT_BLOCKING);
    for (const c of calls) assert.ok(!c.opts.model || c.opts.model === "haiku", `${session}: ${c.opts.model}`);
  }
});

test("both scripts refuse without a run id, root, meta folder or verified base, before any spawn", async () => {
  for (const [name, args, reply] of [["fix-run", FIX, FIX_OK], ["project-run", PROJECT, PROJECT_BLOCKING]]) {
    for (const drop of ["runId", "root", "meta", "base"]) {
      const a = { ...args };
      delete a[drop];
      const { error, calls } = await run(name, a, reply);
      assert.ok(error, `${name}: ${drop}`);
      assert.equal(calls.length, 0);
    }
    for (const extra of [{ relaunch: 4 }, { base: "HEAD" }, { root: '/tmp/a"b' }]) assert.ok((await run(name, { ...args, ...extra }, reply)).error, `${name} ${JSON.stringify(extra)}`);
  }
});

// ---------------------------------------------------------------- F1i: the replacement map for a full version

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ad-f1f-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }));
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "..", "src", "cli.mjs");
const ID = "flow@agent-daemon-memory-preview";
let n = 0;
function makeHome(skills) {
  const home = path.join(TMP, `h${++n}`);
  fs.mkdirSync(home, { recursive: true });
  if (skills) {
    const installPath = path.join(home, ".claude", "plugins", "cache", "agent-daemon-memory-preview", "flow", "3.9.0");
    for (const s of skills) {
      fs.mkdirSync(path.join(installPath, "skills", s), { recursive: true });
      fs.writeFileSync(path.join(installPath, "skills", s, "SKILL.md"), `---\nname: ${s}\n---\n`);
    }
    fs.writeFileSync(path.join(home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { [ID]: [{ scope: "user", installPath, version: "3.9.0" }] } }));
  }
  return home;
}
const FULL_SKILLS = [...PRESETS, ...TYPED_BLOCKS, ...MODEL_SKILLS];
const LITE_SKILLS = [...LITE_PRESETS, ...TYPED_BLOCKS, ...MODEL_SKILLS];
const RECIPES = ["session-close", "orchestrate-team", "feature-flow", "review-slice", "verification-loop", "bug-flow", "big-feature-flow", "debug-triage"];

test("replacement map, full version: bug-flow ↔ fix and big-feature-flow ↔ project overlap, nothing is skipped, debug-triage is untouched", () => {
  const home = makeHome(FULL_SKILLS);
  const flows = installedFlows({ home, env: {} });
  assert.equal(flows.edition, "full");
  const o = flowsOverlaps(flows);
  assert.deepEqual(o.map((x) => [x.recipe, x.replacement]), [["feature-flow", "build"], ["review-slice", "critique"], ["verification-loop", "prove"], ["bug-flow", "fix"], ["big-feature-flow", "project"]]);
  assert.ok(o.every((x) => x.shipped && !x.replaces), "the recipes trigger on their own, the presets are typed: both stay");
  assert.equal(skippedRecipes(flows).size, 0);
  assert.ok(!o.some((x) => x.recipe === "debug-triage"), "debug-triage has no flows counterpart");
  const rows = flowsDoctorRows({ home, env: {} });
  assert.equal(rows.length, 5);
  assert.match(rows[3].note, /bug-flow \(triggers on its own\) and \/flow:fix \(typed only\); different invocation modes, so ad keeps bug-flow$/);
  assert.match(rows[4].note, /big-feature-flow \(triggers on its own\) and \/flow:project \(typed only\); different invocation modes, so ad keeps big-feature-flow$/);
});

test("replacement map: a lite install carries no fix or project row, and a missing preset is not a replacement", () => {
  const lite = installedFlows({ home: makeHome(LITE_SKILLS), env: {} });
  assert.equal(lite.edition, "lite");
  assert.deepEqual(flowsOverlaps(lite).map((x) => x.recipe), ["feature-flow", "review-slice", "verification-loop"]);
  const half = installedFlows({ home: makeHome([...LITE_SKILLS, "fix"]), env: {} });
  assert.equal(half.edition, "lite", "fix without project is still the lite version");
  // Were the modes ever to match, the replacement skips the recipe only when it ships.
  const MAP = { full: [{ recipe: "big-feature-flow", replacement: "project", scope: "s", replacementScope: "s", recipeMode: "typed", mode: "typed" }, { recipe: "bug-flow", replacement: "fix", scope: "s", replacementScope: "s", recipeMode: "typed", mode: "typed" }, { recipe: "session-close", replacement: "project", scope: "s", replacementScope: "s", recipeMode: "typed", mode: "typed" }] };
  const full = installedFlows({ home: makeHome(FULL_SKILLS), env: {} });
  assert.deepEqual([...skippedRecipes(full, MAP)].sort(), ["big-feature-flow", "bug-flow"], "session-close never");
});

function adRun(args, home, cwd) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, AD_TOOL_SHELL: "", CLAUDE_CONFIG_DIR: "" };
  delete env.AD_ROOT;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args, "--cwd", cwd], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.on("close", (code) => resolve({ code, stdout }));
  });
}

test("ad init installs the same skills with and without a full <flows>, and ad doctor reports the five overlaps", async () => {
  const out = {};
  for (const [name, home] of [["bare", makeHome()], ["flows", makeHome(FULL_SKILLS)]]) {
    const project = path.join(home, "project");
    fs.mkdirSync(project);
    const init = await adRun(["init", "--profile", "developer", "--skills-mode", "all"], home, project);
    assert.equal(init.code, 0, init.stdout.slice(-600));
    out[name] = { skills: fs.readdirSync(path.join(home, ".claude", "skills")).sort(), doctor: (await adRun(["doctor"], home, project)).stdout };
  }
  for (const r of RECIPES) assert.ok(out.bare.skills.includes(r), `ad installs ${r} on its own`);
  assert.deepEqual(out.flows.skills, out.bare.skills, "with <flows>, ad still installs every recipe: no replacement matches");
  assert.equal(out.flows.doctor.match(/flows\.overlap/g)?.length, 5);
  assert.match(out.flows.doctor, /bug-flow \(triggers on its own\) and \/flow:fix \(typed only\)/);
  assert.doesNotMatch(out.bare.doctor, /flows\./);
});
