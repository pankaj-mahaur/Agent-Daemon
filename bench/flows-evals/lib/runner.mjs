// Runs evals: scenarios → traces (through a backend) → graded results → a verdict per eval.
// A backend is { name, run(scenario) → Trace }: `sim` (the in-process mock host) or `host`
// (a real Claude Code session driven through the Agent SDK, mock API or live).
import { GRADERS } from "./graders.mjs";
import { gradeEval, scenariosFor } from "./evals.mjs";
import { estimateScenario } from "./budget.mjs";
import { Trace, totalUsage } from "./trace.mjs";

/** Run `fn` over `items` with at most `n` in flight; results keep the input order. */
export async function pool(n, items, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  return out;
}

function gradeOne(def, scn, trace) {
  const graded = {};
  for (const g of def.graders) {
    try {
      graded[g.name] = trace.artifacts.error ? { pass: false, detail: `the run failed: ${trace.artifacts.error}` } : GRADERS[g.name](trace, scn.ctx ?? {});
    } catch (e) {
      graded[g.name] = { pass: false, detail: `grader error: ${e.message}` };
    }
  }
  return graded;
}

/**
 * Run one eval. opts: { repeats, paraphrase, fault (use def.faulty), concurrency, spend (Spend, live),
 * onRun(result) }. A run refused by the spend tracker is recorded as skipped, not graded.
 */
export async function runEval(def, backend, opts = {}) {
  const { repeats = def.runs, paraphrase = true, fault = false, concurrency = 1, spend = null, onRun = null } = opts;
  let scns = scenariosFor(def, { repeats, paraphrase });
  if (fault) scns = scns.map((s, i) => def.faulty(s, i));
  const skipped = [];
  const results = (await pool(concurrency, scns, async (scn, i) => {
    const est = estimateScenario(scn);
    if (spend && !spend.canStart(est)) {
      skipped.push(scn.id ?? scn.item ?? `#${i}`);
      return null;
    }
    spend?.reserve(est);
    let trace;
    try {
      trace = await backend.run(scn);
    } catch (e) {
      // a session that errored after spending tokens: its partial trace (if the backend kept one) still counts
      trace = e.trace ?? new Trace({ backend: backend.name, scenario: scn.id ?? scn.item, kind: scn.kind });
      trace.artifacts.error = String(e.message ?? e).slice(0, 300);
    }
    trace.meta.eval = def.id;
    spend?.settle(est, totalUsage(trace).weighted);
    const r = { scenario: scn, trace, graded: gradeOne(def, scn, trace) };
    onRun?.(r);
    return r;
  })).filter(Boolean);
  const verdict = gradeEval(def, results);
  const errored = results.filter((r) => r.trace.artifacts.error);
  if (errored.length) {
    verdict.pass = false;
    verdict.detail += ` | ${errored.length} run(s) failed to complete: ${errored[0].trace.artifacts.error}`;
  }
  if (skipped.length) {
    verdict.pass = false;
    verdict.detail += ` | ${skipped.length} run(s) not started: the token budget was used up`;
    verdict.skipped = skipped;
  }
  return { def, verdict, results };
}

/**
 * Self-test (mock only): run the eval clean (its gate must pass) and with its deliberate fault
 * (its gate must FAIL), showing the graders catch a failure. → { id, clean, faulty, caught, sane }
 */
export async function selfTest(def, backend, opts = {}) {
  const clean = await runEval(def, backend, { ...opts, fault: false });
  const faulty = await runEval(def, backend, { ...opts, fault: true });
  const measureOnly = def.suite === "measure" && !def.graders.length;
  return { id: def.id, clean: clean.verdict, faulty: faulty.verdict, sane: clean.verdict.pass, caught: measureOnly ? null : !faulty.verdict.pass, measureOnly };
}
