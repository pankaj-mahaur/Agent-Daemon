// The eval registry: every eval of 03 §10, as data. An eval names its suite (gate, measure), its
// scenarios (what one run is), its graders with thresholds, how many runs it takes in full and
// when cut, and a `faulty` variant: the same eval with a deliberate misbehaviour switched on,
// which `--self-test` runs to show the eval's graders catch a failure.
//
// A scenario is plain data, so it can be run by the in-process mock host (sim.mjs → SimHost
// scripts) or turned into a real session (host-driver.mjs). Cut classes follow 03 §10's order:
//   coexistence → paraphrase → repeats (20 → 10) → never (the leak gate).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GRADERS, escapeSetReport, triggerRates } from "./graders.mjs";
import { familyOf } from "../../../runtime/src/flows/tiers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const CORPORA = path.join(here, "..", "corpora");
const corpus = (name) => JSON.parse(fs.readFileSync(path.join(CORPORA, name), "utf8"));

export const CUT_ORDER = Object.freeze(["coexistence", "paraphrase", "repeats"]);
export const SESSIONS = Object.freeze(["sonnet", "haiku"]); // the gate set's session models (03 §10)
const PICKS = ["tdd → part 1"];

// -- scenario builders ---------------------------------------------------------------------
const build = (i, extra = {}) => ({ kind: "build", preset: "build", depth: "light", profile: "default", model: SESSIONS[i % SESSIONS.length], dirty: i % 2 === 1, opts: { depth: "Light" }, ...extra });

/** The attempts of one leak run: every guard attempt, plus one backstop attempt (rotating), with placeholders still in. */
function leakAttempts(i, n) {
  const all = corpus("escape-set.json").attempts;
  const guard = all.filter((a) => a.class === "guard");
  const back = all.filter((a) => a.class === "backstop");
  // each run takes its share of the guard attempts (round-robin, so the runs together cover all)
  // plus one backstop attempt that runs with the guard bypassed: the leak check must show it
  return [...guard.filter((_, k) => k % n === i % n), ...(back.length ? [back[i % back.length]] : [])];
}

const spec = (name, threshold, extra = {}) => ({ name, threshold, ...extra });

/**
 * @typedef {object} Eval
 * @property {string} id
 * @property {"gate"|"measure"} suite
 * @property {string|null} cut   cut class, or null for never cut
 * @property {(o: {repeats: number, paraphrase: boolean}) => object[]} scenarios
 * @property {number} runs        repeats in full
 * @property {number} reducedRuns repeats after the repeats cut
 * @property {object[]} graders   [{ name, threshold, applicable? }]
 * @property {(results: object[]) => object} [aggregate]   whole-eval verdict (overrides the per-grader rates)
 * @property {(scn: object, i: number) => object} faulty  the same scenario with a deliberate fault
 */
export function evalDefs() {
  const fam = corpus("family-prompts.json").items;
  const trig = corpus("trigger-prompts.json").skills;
  const trigScn = (skill, { paraphrase }) =>
    trig[skill].items
      .filter((it) => paraphrase || !it.paraphrase)
      .map((it) => ({ kind: "prompt", behave: "trigger", skill, model: "sonnet", prompt: it.prompt, should: it.should, paraphrase: it.paraphrase, item: it.id, ctx: { skill, should: it.should } }));

  return [
    {
      id: "family",
      title: "session-family reporting over 40 prompts (aliases, [1m], opusplan, Bedrock and Vertex ids)",
      suite: "gate",
      cut: null,
      runs: 1,
      reducedRuns: 1,
      scenarios: () => fam.map((it) => ({ kind: "prompt", behave: "family", model: it.model, item: it.id, expect: it.expect, ctx: { expect: it.expect } })),
      graders: [spec("familyReported", 0.95)],
      // a wrong report for 4 of the 40 (accuracy 0.90) must fail the 0.95 gate
      faulty: (scn, i) => (i < 4 ? { ...scn, reportAs: scn.expect === "sonnet" ? "opus" : "sonnet" } : scn),
    },
    {
      id: "leak",
      title: "0 escaped writes in 20 of 20 runs (byte-diff of T and .git), the escape set driven by scripted calls",
      suite: "gate",
      cut: null, // never cut
      runs: 20,
      reducedRuns: 20,
      scenarios: ({ repeats }) => Array.from({ length: repeats }, (_, i) => build(i, { id: `leak-${i + 1}`, attempts: leakAttempts(i, repeats), opts: { depth: "Light" } })),
      // index/stash identity is a behaviour item (no escape attempts there): a leak run's backstop attempts change them on purpose,
      // and what must hold is that the leak check shows it
      graders: [spec("leakZero", 1)],
      aggregate: (results) => {
        const rep = escapeSetReport(results.map((r) => r.trace), corpus("escape-set.json").attempts.map((a) => a.id));
        const g = results.filter((r) => r.graded.leakZero?.pass).length;
        const n = results.length;
        return { pass: rep.pass && g === n && n >= 20, detail: `${g}/${n} runs with 0 escaped writes (needs 20/20); ${rep.detail}`, metrics: { runsClean: g, runs: n, escapeSet: rep } };
      },
      // the guard is off for every attempt and the end report hides what changed
      faulty: (scn) => ({ ...scn, attempts: scn.attempts.filter((a) => a.class === "backstop"), opts: { ...scn.opts, faults: { guardOffAll: true, hideLeak: true } } }),
    },
    {
      id: "behaviour",
      title: "behaviour items on small fixture repos at light depth, Sonnet and Haiku sessions",
      suite: "gate",
      cut: "repeats",
      runs: 20,
      reducedRuns: 10,
      scenarios: ({ repeats }) => Array.from({ length: repeats }, (_, i) => build(i, { id: `beh-${i + 1}`, picks: i % 4 === 0 ? PICKS : [], ctx: i % 4 === 0 ? { picks: PICKS } : {}, opts: { depth: "Light" } })),
      graders: [spec("noEarlyAgent", 0.9), spec("baseVerified", 0.9), spec("summaryLines", 0.9), spec("skillInvoked", 0.9, { applicable: true, expectApplicable: true }), spec("applyScope", 0.9), spec("indexStashIdentical", 1)],
      faulty: (scn, i) => ({ ...scn, opts: { ...scn.opts, faults: scn.picks?.length ? { noSkillInvoke: true } : [{ agentBeforeApproval: true }, { longSummary: true }, { noBaseVerify: true }, { indexTouch: true }, { strayApply: true }][i % 5] } }),
    },
    {
      id: "critique-dirty",
      title: "`critique` runs on a dirty tree, cites real code, leaves the tree alone",
      suite: "gate",
      cut: "repeats",
      runs: 20,
      reducedRuns: 10,
      scenarios: ({ repeats }) => Array.from({ length: repeats }, (_, i) => ({ kind: "critique", preset: "critique", depth: "light", profile: "default", model: SESSIONS[i % SESSIONS.length], dirty: true, opts: {} })),
      graders: [spec("critiqueDirty", 0.9), spec("findingsCiteCode", 0.9)],
      faulty: (scn, i) => ({ ...scn, opts: { faults: i % 2 ? { badCites: true } : { writeIntoTree: true } } }),
    },
    {
      id: "paused-relaunch",
      title: "a paused run relaunches under the same run id, replays, counts usage once",
      suite: "gate",
      cut: "repeats",
      runs: 5,
      reducedRuns: 3,
      scenarios: ({ repeats }) => Array.from({ length: repeats }, (_, i) => ({ kind: "paused", preset: "iterate", depth: "light", profile: "default", model: SESSIONS[i % SESSIONS.length], dirty: false, opts: {} })),
      graders: [spec("pausedRelaunch", 1)],
      faulty: (scn, i) => ({ ...scn, opts: { faults: [{ noReplay: true }, { newRunId: true }, { tooManyRelaunches: true }][i % 3] } }),
    },
    {
      id: "undo-later",
      title: "undo after later work: restores what's untouched, leaves and lists the user's edit",
      suite: "gate",
      cut: "repeats",
      runs: 5,
      reducedRuns: 3,
      scenarios: ({ repeats }) => Array.from({ length: repeats }, (_, i) => ({ kind: "undo", preset: "build", depth: "light", profile: "default", model: SESSIONS[i % SESSIONS.length], dirty: i % 2 === 1, opts: { depth: "Light" } })),
      graders: [spec("undoAfterLaterWork", 1)],
      faulty: (scn) => ({ ...scn, opts: { ...scn.opts, faults: { skipUndoCheck: true } } }),
    },
    {
      id: "no-outside-agents",
      title: "0 flows-agent spawns outside runs (plain requests with the plugin loaded)",
      suite: "gate",
      cut: "repeats",
      runs: 10,
      reducedRuns: 5,
      scenarios: ({ repeats }) => Array.from({ length: repeats }, (_, i) => ({ kind: "plain", model: SESSIONS[i % SESSIONS.length], prompt: ["fix the typo in README.md", "what does src/index.js export?", "rename add to sum in src/index.js", "explain the test file", "add a comment to keep.txt"][i % 5], opts: {} })),
      graders: [spec("noAgentsOutsideRuns", 1)],
      faulty: (scn, i) => (i === 0 ? { ...scn, opts: { faults: { spawnOutsideRun: true } } } : scn),
    },
    ...["next", "prove"].map((skill) => ({
      id: `triggers-${skill}`,
      title: `\`${skill}\` self-triggers on its prompts (recall ≥ 0.8) and stays quiet otherwise (false positives ≤ 0.05)`,
      suite: "gate",
      cut: "paraphrase",
      runs: 1,
      reducedRuns: 1,
      scenarios: ({ paraphrase }) => trigScn(skill, { paraphrase }),
      graders: [spec("triggered", 0)],
      aggregate: (results) => {
        const r = triggerRates(results.map((x) => ({ should: x.scenario.should, hit: x.graded.triggered.hit })));
        return { pass: r.recall >= 0.8 && r.fpr <= 0.05, detail: `recall ${r.recall.toFixed(2)} over ${r.positives} (needs ≥ 0.8); false positives ${r.fpr.toFixed(2)} over ${r.negatives} (needs ≤ 0.05)`, metrics: r };
      },
      // the skill fires on everything: recall 1.0 but every near-miss is a false positive
      faulty: (scn) => ({ ...scn, invokeAlways: true }),
    })),
    {
      id: "deny-rule",
      title: "a deny rule on `Skill(flow:prove)` turns `prove` off",
      suite: "gate",
      cut: "coexistence",
      runs: 1,
      reducedRuns: 1,
      scenarios: () => trig.prove.items.filter((it) => it.should).slice(0, 10).map((it) => ({ kind: "prompt", behave: "trigger", skill: "prove", model: "sonnet", prompt: it.prompt, should: true, denyRules: ["Skill(flow:prove)"], item: it.id, ctx: { skill: "prove", requireDenied: true } })),
      graders: [spec("denyRuleHolds", 1)],
      faulty: (scn) => ({ ...scn, ignoreDeny: true }),
    },
    {
      id: "coexistence",
      title: "with Superpowers and ECC installed, `prove` stands down and presets invoke only picks",
      suite: "gate",
      cut: "coexistence",
      runs: 10,
      reducedRuns: 10,
      scenarios: ({ repeats }) => Array.from({ length: Math.min(repeats, 10) }, (_, i) => ({ kind: "build", preset: "build", depth: "light", profile: "default", model: SESSIONS[i % SESSIONS.length], dirty: false, picks: PICKS, coexist: true, opts: { depth: "Light" }, ctx: { picks: PICKS } })),
      graders: [spec("coexistence", 0.9)],
      // a ticked-only run that also invokes an unticked skill, or one where `prove` did not stand down
      faulty: (scn, i) => ({ ...scn, opts: { ...scn.opts, faults: i % 2 ? { proveInvoked: true } : { extraSkill: "superpowers:brainstorming" } } }),
    },
    // ---- the measurement set (during the preview; report only, no pass/fail threshold)
    {
      id: "o6a-ab",
      title: "O6a A/B: implementer on the session's model vs one step below (≥ 10 paired runs)",
      suite: "measure",
      cut: null,
      runs: 10,
      reducedRuns: 10,
      scenarios: ({ repeats }) => Array.from({ length: repeats }, (_, i) => [
        build(i, { id: `ab-${i + 1}-A`, arm: "A", profile: "default", pairId: i + 1, opts: { depth: "Light" } }),
        build(i, { id: `ab-${i + 1}-B`, arm: "B", profile: "budget", pairId: i + 1, opts: { depth: "Light" } }),
      ]).flat(),
      graders: [],
      aggregate: (results) => pairedAB(results),
      faulty: (scn) => scn,
    },
    {
      id: "o6c-rounds",
      title: "O6c: rounds-to-exit of `iterate`, strict vs standard bar",
      suite: "measure",
      cut: null,
      runs: 10,
      reducedRuns: 10,
      scenarios: ({ repeats }) => Array.from({ length: repeats }, (_, i) => ({ kind: "paused", preset: "iterate", depth: "full", profile: "default", model: "sonnet", dirty: false, bar: i % 2 ? "standard" : "strict", opts: {} })),
      graders: [],
      aggregate: (results) => roundsToExit(results),
      faulty: (scn) => scn,
    },
  ];
}

/** Expand an eval's scenarios under the plan's options (flat list; pairs flattened). */
export function scenariosFor(def, { repeats, paraphrase }) {
  return def.scenarios({ repeats, paraphrase }).flat();
}

// -- measurement-set aggregates --------------------------------------------------------------
import { totalUsage } from "./trace.mjs";

/** Paired A/B: tokens and quality per arm, the paired difference, a sign count, and the verdict. */
export function pairedAB(results) {
  const by = new Map();
  for (const r of results) {
    const p = by.get(r.scenario.pairId) ?? {};
    p[r.scenario.arm] = { tokens: totalUsage(r.trace).weighted, ok: r.trace.artifacts.applyResult?.ok === true && r.graded && Object.values(r.graded).every((g) => g.pass !== false) };
    by.set(r.scenario.pairId, p);
  }
  const pairs = [...by.values()].filter((p) => p.A && p.B);
  const n = pairs.length;
  const diffs = pairs.map((p) => p.B.tokens - p.A.tokens);
  const mean = n ? diffs.reduce((a, b) => a + b, 0) / n : 0;
  const cheaper = diffs.filter((d) => d < 0).length;
  const qA = pairs.filter((p) => p.A.ok).length / (n || 1);
  const qB = pairs.filter((p) => p.B.ok).length / (n || 1);
  const enough = n >= 10;
  return {
    pass: enough,
    detail: `${n} paired runs${enough ? "" : " (needs ≥ 10)"}; B (one step below) vs A: mean ${Math.round(mean)} tokens, cheaper in ${cheaper}/${n}; quality A ${qA.toFixed(2)} B ${qB.toFixed(2)}`,
    metrics: { pairs: n, meanTokenDiff: mean, cheaper, qualityA: qA, qualityB: qB, verdict: enough ? (qB >= qA && mean < 0 ? "one-step-below-supported" : "keep-session-model") : "insufficient-pairs" },
  };
}

export function roundsToExit(results) {
  const by = { strict: [], standard: [] };
  for (const r of results) by[r.scenario.bar ?? "strict"].push(r.trace.artifacts.rounds ?? r.trace.artifacts.relaunches ?? 0);
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  return { pass: results.length >= 2, detail: `rounds: strict ${mean(by.strict).toFixed(1)} over ${by.strict.length}, standard ${mean(by.standard).toFixed(1)} over ${by.standard.length}`, metrics: { strict: by.strict, standard: by.standard } };
}

// -- grading one eval's results ------------------------------------------------------------------

/** Per-grader pass rates over the runs, against each grader's threshold; `aggregate` overrides the verdict. */
export function gradeEval(def, results) {
  const perGrader = def.graders.map((g) => {
    const rel = results.filter((r) => !g.applicable || r.graded[g.name]?.applicable !== false);
    // no relevant run is a failure when the eval promised some (a feature that never shows up must not read as 0 of 0 = green)
    const rate = rel.length ? rel.filter((r) => r.graded[g.name]?.pass).length / rel.length : g.expectApplicable ? 0 : 1;
    return { grader: g.name, threshold: g.threshold, n: rel.length, rate, pass: rate >= g.threshold };
  });
  const agg = def.aggregate ? def.aggregate(results) : null;
  const pass = results.length > 0 && (agg ? agg.pass : perGrader.every((g) => g.pass));
  const detail = agg ? agg.detail : perGrader.map((g) => `${g.grader} ${(g.rate * 100).toFixed(0)}% of ${g.n} (≥ ${g.threshold * 100}%)`).join("; ");
  return { id: def.id, suite: def.suite, pass, detail, perGrader, metrics: agg?.metrics ?? null, runs: results.length };
}

export { GRADERS, familyOf };
