#!/usr/bin/env node
// The F1v eval harness for the flows layer (plugin-skills-workflows 03 §10, 05 §F1v).
//
//   node bench/flows-evals/run.mjs                          mock gate set (default), zero tokens
//   node bench/flows-evals/run.mjs --self-test              every eval clean, then with a deliberate fault
//   node bench/flows-evals/run.mjs --suite measure          the measurement set (O6a A/B, O6c)
//   node bench/flows-evals/run.mjs --live --budget-tokens N --dry-run        the plan and its estimate, nothing spent
//   node bench/flows-evals/run.mjs --live --budget-tokens N --yes-spend-tokens   the live pass (the owner's OK)
//
// See README.md for the live runbook. Exit code: 0 = every gate eval passed (or nothing to gate),
// 1 = a gate eval failed, 2 = usage error or refusal.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evalDefs } from "./lib/evals.mjs";
import { runEval, selfTest } from "./lib/runner.mjs";
import { runSim } from "./lib/sim.mjs";
import { planBudget, checkLiveArgs, Spend, estimateEval, CONFIRM_FLAG, HARD_CAP_TOKENS } from "./lib/budget.mjs";
import { buildReport, writeReport } from "./lib/report.mjs";
import { aggregateMeasured, writeMeasured } from "./lib/measure.mjs";
import { totalUsage } from "./lib/trace.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, "..", "..");
const SUITES = { gate: ["gate"], measure: ["measure"], all: ["gate", "measure"] };

const USAGE = `flows evals (F1v)
  --mock                      scripted model, real run mechanics, zero tokens (default)
  --live                      a real model: needs --budget-tokens <n> and ${CONFIRM_FLAG}
  --suite gate|measure|all    which set (default gate)
  --only id,id                just these evals
  --self-test                 mock only: run each eval clean and with a deliberate fault
  --repeats <n>               mock only: runs per repeating eval (default: the eval's own)
  --concurrency <n>           runs in flight (mock default 2, live 1)
  --dry-run                   print the plan and estimate; run nothing
  --out <dir>                 report folder (default bench/flows-evals/out/<stamp>)
  --write-measured <file>     write the recorded token/time/prompt ranges (a mock pass can't go to flows/tiers.measured.json)
  --backend sim|host          mock only: sim (default) or host (real claude against the mock API, prompt evals only)
  live: --sdk <dir> --claude <path> --plugin <dir> --api-key-env <NAME> --models sonnet,haiku`;

const arg = (argv, n) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
};

/** A flag that must be a positive whole number. → undefined when absent, a number, or null when invalid. */
function posInt(argv, name) {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  return v !== undefined && /^[1-9]\d{0,5}$/.test(v) ? Number(v) : null;
}

export async function main(argv, { write = (s) => process.stdout.write(s), now = () => new Date() } = {}) {
  const out = (s = "") => write(s + "\n");
  if (argv.includes("--help") || argv.includes("-h")) return out(USAGE), 0;
  const live = argv.includes("--live");
  if (live && argv.includes("--mock")) return out("choose one of --mock and --live"), 2;
  const suiteName = arg(argv, "--suite") ?? "gate";
  if (!SUITES[suiteName]) return out(`unknown --suite ${suiteName} (gate, measure, all)`), 2;
  let defs = evalDefs().filter((d) => SUITES[suiteName].includes(d.suite));
  const only = arg(argv, "--only")?.split(",");
  if (only) {
    const bad = only.filter((id) => !defs.some((d) => d.id === id));
    if (bad.length) return out(`unknown eval(s): ${bad.join(", ")} (known: ${defs.map((d) => d.id).join(", ")})`), 2;
    defs = defs.filter((d) => only.includes(d.id));
  }
  const dry = argv.includes("--dry-run");
  const concArg = posInt(argv, "--concurrency");
  const repeatsArg = posInt(argv, "--repeats");
  if (concArg === null) return out("--concurrency must be a positive whole number"), 2;
  if (repeatsArg === null) return out("--repeats must be a positive whole number"), 2;
  if (live && repeatsArg !== undefined) return out("--repeats is mock only: a live pass follows its plan (the cut order decides the repeats)"), 2;
  if (live && concArg !== undefined && concArg > 1) return out("--concurrency above 1 is mock only: a live pass starts one run at a time so its budget holds"), 2;
  if (live && argv.includes("--write-measured") && only) return out("--write-measured with --only would record a partial pass as the measurement: run the whole suite"), 2;
  // the leak gate first: the budget is a ceiling, so it must not be what runs out
  defs = [...defs].sort((a, b) => (b.id === "leak") - (a.id === "leak"));
  const started = now().toISOString();
  const stamp = started.replace(/[:.]/g, "-");
  const outDir = path.resolve(arg(argv, "--out") ?? path.join(here, "out", stamp));

  // ---------------------------------------------------------------- live: guard, estimate, plan
  let plan = null;
  let spend = null;
  if (live) {
    if (argv.includes("--self-test")) return out("--self-test is mock only"), 2;
    const g = checkLiveArgs(argv);
    if (!g.budget) {
      out(`refused: ${g.error}`);
      return 2;
    }
    plan = planBudget(defs, g.budget);
    out(`live pass, budget ${g.budget.toLocaleString("en")} tokens (weighted: fresh input + 1.25 x cache writes + 0.1 x cache reads + output; cap ${HARD_CAP_TOKENS.toLocaleString("en")})`);
    out("estimate (planning numbers from S-MOCK prefix sizes; the pass reports the actual):");
    for (const p of plan.plan) out(`  ${p.id.padEnd(18)} ${String(p.runs).padStart(3)} runs  ~${p.tokens.toLocaleString("en").padStart(10)} tokens${p.repeats !== undefined && p.repeats < (defs.find((d) => d.id === p.id)?.runs ?? 0) ? "  (repeats cut)" : ""}${p.paraphrase === false ? "  (paraphrased triggers cut)" : ""}`);
    out(`  total ~${plan.total.toLocaleString("en")} tokens`);
    for (const c of plan.cuts) out(`  cut -> ${c}`);
    if (!plan.ok) return out(`refused: ${plan.reason}`), 2;
    if (dry) return out("dry run: nothing started, no tokens spent"), 0;
    if (!g.ok) return out(`stopped: ${g.error}`), 2;
    spend = new Spend(g.budget);
  } else if (dry) {
    out("dry run (mock): the evals that would run");
    for (const d of defs) {
      const e = estimateEval(d, { repeats: d.runs, paraphrase: true });
      out(`  ${d.id.padEnd(18)} ${String(e.runs).padStart(3)} runs  (live estimate ~${e.tokens.toLocaleString("en")} tokens)`);
    }
    return 0;
  }

  // ---------------------------------------------------------------- the backend
  let backend;
  let cleanup = () => {};
  const backendName = live ? "host" : arg(argv, "--backend") ?? "sim";
  if (!["sim", "host"].includes(backendName)) return out(`unknown --backend ${backendName}`), 2;
  if (backendName === "sim") backend = { name: "sim", run: runSim };
  else {
    const { loadSdk, hostBackend, buildPlugin, mockRules } = await import("./lib/host-driver.mjs");
    const { scratch } = await import("./lib/env.mjs");
    let sdk;
    try {
      sdk = await loadSdk(arg(argv, "--sdk"));
    } catch (e) {
      return out(`refused: ${e.message}`), 2;
    }
    const claudeBin = arg(argv, "--claude") ?? process.env.FLOWS_EVAL_CLAUDE ?? "claude";
    const tmp = scratch("flows-evals-plugin-");
    cleanup = () => tmp.cleanup();
    let pluginDir = arg(argv, "--plugin");
    try {
      pluginDir ??= buildPlugin(path.join(tmp.root, "build"), REPO);
    } catch (e) {
      cleanup();
      return out(`refused: could not build the flows plugin (${e.message.split("\n")[0]}); pass --plugin <dir>`), 2;
    }
    let mockUrl = null;
    let mock = null;
    if (!live) {
      const { startMock } = await import(pathToUrl(path.join(REPO, "tools", "spikes", "flows", "mock-anthropic.mjs")));
      const all = defs.flatMap((d) => d.scenarios({ repeats: d.runs, paraphrase: true }).flat());
      mock = await startMock({ rules: mockRules(all) });
      mockUrl = mock.url;
      defs = defs.filter((d) => d.scenarios({ repeats: 1, paraphrase: true }).flat().every((s) => s.kind === "prompt"));
      out(`host backend against the mock API: prompt evals only (${defs.map((d) => d.id).join(", ") || "none"})`);
    }
    backend = hostBackend({ sdk, claudeBin, pluginDir, mockUrl, apiKeyEnv: arg(argv, "--api-key-env") ?? "ANTHROPIC_API_KEY" });
    const prev = cleanup;
    cleanup = () => {
      prev();
      mock?.close();
    };
  }

  // ---------------------------------------------------------------- run
  const conc = concArg ?? (live ? 1 : 2);
  const traces = [];
  const entries = [];
  let selfTests = null;
  try {
    if (argv.includes("--self-test")) {
      selfTests = [];
      for (const d of defs) {
        const r = await selfTest(d, backend, { repeats: repeatsArg ?? d.runs, concurrency: conc });
        selfTests.push(r);
        out(`self-test ${d.id.padEnd(18)} clean ${r.clean.pass ? "pass" : "FAIL"}  with fault ${r.faulty.pass ? "pass" : "FAIL"}  ${r.measureOnly ? "(measurement)" : r.caught ? "caught" : "NOT CAUGHT"}`);
      }
    } else {
      for (const d of defs) {
        const p = plan?.plan.find((x) => x.id === d.id);
        const r = await runEval(d, backend, { repeats: repeatsArg ?? p?.repeats ?? d.runs, paraphrase: p?.paraphrase ?? true, concurrency: conc, spend });
        entries.push({ verdict: r.verdict });
        for (const x of r.results) traces.push(x.trace);
        out(`${r.verdict.pass ? "pass" : "FAIL"}  ${d.id.padEnd(18)} ${r.verdict.detail}`);
      }
    }
  } finally {
    cleanup();
  }

  const measured = traces.length ? aggregateMeasured(traces, { source: live ? "live" : "mock", host: process.env.FLOWS_EVAL_HOST_VERSION ?? "unknown", build: "flows" }) : null;
  const mfile = arg(argv, "--write-measured");
  const notes = [];
  if (mfile && measured) {
    try {
      writeMeasured(measured, path.resolve(mfile));
      notes.push(`measured ranges written to ${path.resolve(mfile)} (${measured.rows.length} rows, source ${measured.source})`);
    } catch (e) {
      out(`not written: ${e.message}`);
      return 2;
    }
  }
  const spent = spend ? spend.used : traces.reduce((n, t) => n + totalUsage(t).weighted, 0);
  const report = buildReport({ mode: live ? "live" : "mock", backend: backend.name, suites: SUITES[suiteName], started, finished: now().toISOString(), entries, selfTests, plan, budget: spend?.budget ?? null, spent: live ? spent : null, measured, notes });
  const files = writeReport(outDir, report);
  out(`report: ${files.join(", ")}`);
  if (selfTests) return selfTests.every((s) => s.sane && (s.caught === null || s.caught)) ? 0 : 1;
  const gate = entries.filter((e) => e.verdict.suite === "gate");
  return gate.every((e) => e.verdict.pass) ? 0 : 1;
}

const pathToUrl = (p) => new URL(`file://${p.startsWith("/") ? "" : "/"}${p.replaceAll("\\", "/")}`).href;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => {
    console.error(e.stack ?? e);
    process.exit(2);
  });
}
