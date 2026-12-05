// `ad memory regress`: the repeat-mistake rate's command and its check store writes
// (plan G2.1). CLI only: report.mjs imports regress.mjs, which lands in the plugin's
// server/, so nothing here may be imported from there.

import { getSetting, putSetting } from "./l5-tables.mjs";
import { CHECKS_SETTING, NEXT_SETTING, makeCheck, readChecks, describeCheck, repeatMistakeRate, cannotMeasure, pct } from "./regress.mjs";

const MAX_CHECKS = 200;

function writeChecks(handle, checks, now) {
  putSetting(handle, CHECKS_SETTING, JSON.stringify(checks), { now });
}

/** Add a check. → the stored check */
export function addCheck(handle, spec, { now = new Date() } = {}) {
  const checks = readChecks(handle);
  if (checks.length >= MAX_CHECKS) throw new Error(`at most ${MAX_CHECKS} checks`);
  // Ids never come back after a remove: the counter only grows.
  const stored = Number(getSetting(handle, NEXT_SETTING));
  const next = Math.max(Number.isInteger(stored) ? stored : 1, checks.reduce((m, c) => Math.max(m, Number(c.id.slice(1)) || 0), 0) + 1);
  const check = { id: `c${next}`, ...makeCheck(spec) };
  writeChecks(handle, [...checks, check], now);
  putSetting(handle, NEXT_SETTING, String(next + 1), { now });
  return check;
}

/** Remove a check by id. → whether one went */
export function removeCheck(handle, id, { now = new Date() } = {}) {
  const checks = readChecks(handle);
  const kept = checks.filter((c) => c.id !== id);
  if (kept.length === checks.length) return false;
  writeChecks(handle, kept, now);
  return true;
}

const USAGE = [
  "memory regress [--weeks 4] [--json] [--check]   the repeat-mistake rate (--check: exit 1 if this week has a violation)",
  "memory regress list",
  "memory regress add forbidden-command <program>...",
  "memory regress add forbidden-pattern <glob>...",
  "memory regress add required-convention --scope <glob> --require <program>",
  "memory regress add must-mention --scope <glob> --phrase <text>",
  "  (add takes --learning <id> to link the lesson the check comes from)",
  "memory regress remove <id>",
];

/** `ad memory regress ...` → exit code */
export async function regressMain(argv, { out = (l) => console.log(l), handle: given, now = Date.now(), command = (v) => `ad ${v}` } = {}) {
  argv = argv.flatMap((a) => (/^--[\w-]+=/.test(a) ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : [a]));
  if (argv.includes("-h") || argv.includes("--help")) {
    out(USAGE.join("\n"));
    return 0;
  }
  const handle = given ?? (await (await import("./episodic.mjs")).db());
  if (!handle) {
    out("The memory store is unavailable (run doctor).");
    return 1;
  }
  const [verb, ...rest] = argv;
  if (verb === "list") {
    const cs = readChecks(handle);
    if (!cs.length) out("No checks yet.");
    for (const c of cs) out(`${c.id}  ${c.kind.padEnd(20)} ${describeCheck(c)}${c.learningId ? `  (lesson ${c.learningId})` : ""}`);
    return 0;
  }
  if (verb === "add") {
    const [kind, ...args] = rest;
    const spec = { kind, families: [], globs: [], scope: [], require: [], phrases: [] };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (["--scope", "--require", "--phrase", "--learning", "--note"].includes(a) && (args[i + 1] === undefined || args[i + 1].startsWith("--"))) {
        out(`${a} needs a value`);
        return 1;
      }
      if (a === "--scope") spec.scope.push(args[++i]);
      else if (a === "--require") spec.require.push(args[++i]);
      else if (a === "--phrase") spec.phrases.push(args[++i]);
      else if (a === "--learning") spec.learningId = args[++i];
      else if (a === "--note") spec.note = args[++i];
      else if (a.startsWith("--")) {
        out(`unknown option ${a}`);
        return 1;
      } else if (kind === "forbidden-command") spec.families.push(a);
      else if (kind === "forbidden-pattern") spec.globs.push(a);
      else {
        out(`unexpected argument ${a}`);
        return 1;
      }
    }
    try {
      const c = addCheck(handle, spec, { now: new Date(now) });
      out(`Added ${c.id}: ${describeCheck(c)}`);
      return 0;
    } catch (e) {
      out(e.message);
      return 1;
    }
  }
  if (verb === "remove") {
    if (!rest[0]) {
      out("usage: memory regress remove <id>");
      return 1;
    }
    const ok = removeCheck(handle, rest[0], { now: new Date(now) });
    out(ok ? `Removed ${rest[0]}.` : `No check ${rest[0]}.`);
    return ok ? 0 : 1;
  }
  let weeks = 4;
  let json = false;
  let check = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--weeks") {
      weeks = Number(argv[++i]);
      if (!Number.isInteger(weeks) || weeks < 1) {
        out("--weeks takes a whole number of weeks (1 to 25)");
        return 1;
      }
    }
    else if (argv[i] === "--json") json = true;
    else if (argv[i] === "--check") check = true;
    else {
      out(`unknown option ${argv[i]}`);
      return 1;
    }
  }
  const r = repeatMistakeRate(handle, { weeks: Math.min(weeks, 25), now });
  if (json) out(JSON.stringify(r));
  else if (!r.measurable) out(cannotMeasure(r.reason, command));
  else {
    out(`Repeat-mistake rate — last ${r.weeks.length} weeks, this machine's store`);
    for (const w of r.weeks) out(`  ${w.week} (from ${String(w.from).slice(5, 10)})  ${String(w.violations).padStart(3)} of ${String(w.relevant).padEnd(4)} ${pct(w.rate)}${w.unmeasured ? `   (${w.unmeasured} unmeasured: no transcript)` : ""}`);
    out(`  Total ${r.total.violations} of ${r.total.relevant} (${pct(r.total.rate)})`);
    for (const p of r.perCheck) out(`  ${p.id} ${p.what}: ${p.violations} of ${p.relevant} (${pct(p.rate)})`);
    if (r.unattributed) out(`  (${r.unattributed} tool events had no session id and were left out)`);
  }
  if (check && r.measurable && r.weeks.at(-1)?.violations) return 1;
  return 0;
}
