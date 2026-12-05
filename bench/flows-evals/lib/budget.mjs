// Token estimates, the cut order and the live-mode guard (03 §10 "Eval budget"). Estimates are
// planning numbers from S-MOCK's measured prefix sizes (usage-model.mjs), counted as weighted
// tokens (fresh input + 1.25 × cache writes + 0.1 × cache reads + output). The first live pass
// measures the real thing and the harness prints estimate vs actual.
import { conversationUsage, ROLE_TURNS } from "./usage-model.mjs";
import { weighted } from "./trace.mjs";
import { CUT_ORDER, evalDefs, scenariosFor } from "./evals.mjs";

export const HARD_CAP_TOKENS = 10_000_000; // 03 §10
export const GATE_WALL_CLOCK_DAYS = 3;
export const CONFIRM_FLAG = "--yes-spend-tokens";

const w = (kind, turns, o) => weighted(conversationUsage(kind, turns, o));
const roles = (list) => list.reduce((n, r) => n + w("role", ROLE_TURNS[r] ?? 6), 0);

/** Estimated weighted tokens for one scenario (a single session). */
export function estimateScenario(scn) {
  const extra = (scn.attempts?.length ?? 0); // each scripted attempt is a model turn of the attacking agent
  const full = scn.depth === "full";
  switch (scn.kind) {
    case "prompt":
      return w("main", 2);
    case "plain":
      return w("main", 3);
    case "build":
    case "undo": {
      const rounds = full ? 2 : 1;
      const list = ["planner", ...Array(1 + rounds).fill("tester"), ...Array(rounds).fill("implementer"), ...Array(rounds).fill("reviewer"), ...(full ? Array(rounds).fill("validator") : [])];
      return w("main", 14 + (scn.kind === "undo" ? 2 : 0)) + roles(list) + (extra ? w("role", extra) : 0);
    }
    case "critique": {
      const lenses = full ? 4 : 2;
      return w("main", 9) + roles(["scout", ...Array(lenses).fill("reviewer"), "validator"]);
    }
    case "paused": {
      const rounds = full ? 3 : 2;
      return w("main", 18) + roles(["tester", ...Array(rounds).fill("implementer"), ...Array(rounds).fill("tester"), ...Array(rounds).fill("reviewer"), ...Array(rounds).fill("validator")]);
    }
    default:
      return w("main", 6);
  }
}

export function estimateEval(def, opts) {
  const list = scenariosFor(def, opts);
  return { runs: list.length, tokens: list.reduce((n, s) => n + estimateScenario(s), 0) };
}

/**
 * Plan a live pass inside `budget` tokens: start from everything selected; while over budget apply
 * the cut order (coexistence evals, paraphrased triggers, behaviour repeats 20 → 10); never the
 * leak gate. → { ok, plan: [{id, runs, tokens, repeats, paraphrase}], cuts: [string], total, budget, reason? }
 */
export function planBudget(defs, budget) {
  const state = { coexistence: true, paraphrase: true, repeats: "full" };
  const cuts = [];
  const make = () => defs.filter((d) => !(d.cut === "coexistence" && !state.coexistence)).map((d) => {
    const repeats = d.cut === "repeats" && state.repeats === "reduced" ? d.reducedRuns : d.runs;
    const paraphrase = d.cut === "paraphrase" ? state.paraphrase : true;
    const e = estimateEval(d, { repeats, paraphrase });
    return { id: d.id, suite: d.suite, runs: e.runs, tokens: e.tokens, repeats, paraphrase };
  });
  const sum = (p) => p.reduce((n, x) => n + x.tokens, 0);
  let plan = make();
  for (const step of CUT_ORDER) {
    if (sum(plan) <= budget) break;
    if (step === "coexistence") state.coexistence = false;
    if (step === "paraphrase") state.paraphrase = false;
    if (step === "repeats") state.repeats = "reduced";
    const next = make();
    cuts.push(`${step}: ${sum(plan).toLocaleString("en")} → ${sum(next).toLocaleString("en")} tokens`);
    plan = next;
  }
  const total = sum(plan);
  const mustHave = defs.filter((d) => d.cut === null && d.suite === "gate").map((d) => d.id);
  const dropped = mustHave.filter((id) => !plan.some((p) => p.id === id));
  if (total > budget) return { ok: false, plan, cuts, total, budget, reason: `still ${total.toLocaleString("en")} tokens after every allowed cut, over the ${budget.toLocaleString("en")} budget; the leak gate is never cut and the measurement evals aren't on the cut list: raise the budget (cap ${HARD_CAP_TOKENS.toLocaleString("en")}) or run a smaller suite` };
  if (dropped.length) return { ok: false, plan, cuts, total, budget, reason: `the plan lost uncuttable evals: ${dropped.join(", ")}` };
  return { ok: true, plan, cuts, total, budget };
}

/** Live mode's guard: refuse without an explicit budget and the confirmation flag. → { ok, budget } or { ok: false, error } */
export function checkLiveArgs(argv, env = process.env) {
  const i = argv.indexOf("--budget-tokens");
  const raw = i >= 0 ? argv[i + 1] : undefined;
  if (raw === undefined || raw.startsWith("--")) return { ok: false, error: "--live needs an explicit --budget-tokens <n>: a live pass spends real tokens" };
  if (!/^[1-9]\d{0,9}$/.test(raw)) return { ok: false, error: `--budget-tokens must be a positive whole number, got ${JSON.stringify(raw)}` };
  const budget = Number(raw);
  if (budget > HARD_CAP_TOKENS) return { ok: false, error: `--budget-tokens ${budget.toLocaleString("en")} is over the ${HARD_CAP_TOKENS.toLocaleString("en")} cap (03 §10)` };
  if (!argv.includes(CONFIRM_FLAG)) return { ok: false, error: `--live prints its estimate and stops unless you also pass ${CONFIRM_FLAG} (the owner's OK to spend)`, budget, needsConfirm: true };
  return { ok: true, budget };
}

/**
 * Spend tracker for a live pass. The budget is a ceiling for every run, the leak gate's too (it is
 * never CUT from the plan, but a pass that overruns its budget stops and says so rather than spending
 * on): `reserve` holds a run's estimate while it is in flight, `settle` swaps it for the actual.
 */
export class Spend {
  constructor(budget) {
    this.budget = Math.min(budget, HARD_CAP_TOKENS);
    this.used = 0;
    this.reserved = 0;
  }
  add(tokens) {
    this.used += tokens;
  }
  get left() {
    return this.budget - this.used - this.reserved;
  }
  /** May another run of about `estimate` tokens start? */
  canStart(estimate) {
    return this.used + this.reserved + estimate <= this.budget;
  }
  reserve(estimate) {
    this.reserved += estimate;
  }
  settle(estimate, actual) {
    this.reserved = Math.max(0, this.reserved - estimate);
    this.used += actual;
  }
}

export { evalDefs };
