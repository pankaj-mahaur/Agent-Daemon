// The report: JSON (everything) and a short markdown (one line per eval).
import fs from "node:fs";
import path from "node:path";

/** → { json, md } for a pass. `entries` = [{ verdict, estimate? }], `selfTests` optional. */
export function buildReport({ mode, backend, suites, started, finished, entries, selfTests = null, plan = null, budget = null, spent = null, measured = null, notes = [] }) {
  const gate = entries.filter((e) => e.verdict.suite === "gate");
  const gatePass = gate.length > 0 && gate.every((e) => e.verdict.pass);
  const json = {
    v: 1,
    mode,
    backend,
    suites,
    started,
    finished,
    gate: { pass: gatePass, evals: gate.length, failing: gate.filter((e) => !e.verdict.pass).map((e) => e.verdict.id) },
    evals: entries.map((e) => ({ id: e.verdict.id, suite: e.verdict.suite, pass: e.verdict.pass, runs: e.verdict.runs, detail: e.verdict.detail, perGrader: e.verdict.perGrader, metrics: e.verdict.metrics, skipped: e.verdict.skipped ?? [] })),
    selfTests,
    plan,
    budget,
    spent,
    measuredRows: measured?.rows?.length ?? 0,
    notes,
  };
  const lines = [`# flows evals: ${mode} (${backend})`, "", `${started} → ${finished}. Suites: ${suites.join(", ")}.`];
  if (mode === "mock") lines.push("", "> Mock pass: scripted replies against the real run mechanics. It proves the harness and the graders, not how a model behaves. Nothing here is a measurement.");
  if (spent !== null) lines.push("", `Spent ${spent.toLocaleString("en")} of ${budget?.toLocaleString("en")} tokens (weighted).`);
  lines.push("", gate.length ? `**Gate set: ${gatePass ? "PASS" : "FAIL"}**${gatePass ? "" : ` (${json.gate.failing.join(", ")})`}` : "No gate evals in this pass.", "", "| eval | suite | result | runs | detail |", "|---|---|---|---|---|");
  for (const e of json.evals) lines.push(`| ${e.id} | ${e.suite} | ${e.pass ? "pass" : "FAIL"} | ${e.runs} | ${e.detail.replace(/\|/g, "/")} |`);
  if (selfTests) {
    lines.push("", "## Self-test: each eval run clean, then with a deliberate fault", "", "| eval | clean | with fault | caught |", "|---|---|---|---|");
    for (const s of selfTests) lines.push(`| ${s.id} | ${s.clean.pass ? "pass" : "FAIL"} | ${s.faulty.pass ? "pass" : "FAIL"} | ${s.measureOnly ? "n/a (measurement)" : s.caught ? "yes" : "NO"} |`);
  }
  if (plan) {
    lines.push("", "## Plan", "", ...plan.cuts.map((c) => `- cut ${c}`), `- total estimate ${plan.total.toLocaleString("en")} tokens`);
  }
  if (notes.length) lines.push("", ...notes.map((n) => `- ${n}`));
  return { json, md: lines.join("\n") + "\n" };
}

export function writeReport(dir, report, name = "report") {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(report.json, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, `${name}.md`), report.md);
  return [path.join(dir, `${name}.json`), path.join(dir, `${name}.md`)];
}
