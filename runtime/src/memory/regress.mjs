// Repeat-mistake rate (plan G2.1): did a lesson memory already holds get broken again?
//
// A *check* turns a learned rule or correction into something later sessions can be
// tested against, from local data only:
//
//   forbidden-command    a program that must not run ("yarn" in an npm project).
//                        Relevant: the session ran any shell command (a tool event with a
//                        program name). Violation: one of the named programs ran.
//   forbidden-pattern    files that must not be written (a folder glob, "dist/*.js").
//                        Relevant: the session wrote any file. Violation: it wrote a file
//                        directly in that folder with that extension (the log keeps only
//                        a hash of the glob, so subfolders can't match).
//   required-convention  after touching a scope, a program must run ("npm" after editing
//                        "src/*.mjs"). Relevant: the session touched the scope. Violation:
//                        none of the named programs ran at or after its last touch.
//   must-mention         after touching a scope, the agent must say something ("migration"
//                        when editing "db/*.sql"). Relevant: the session touched the scope.
//                        Violation: no assistant message of that session holds a phrase.
//                        A session with no stored transcript is *unmeasured*, not counted.
//
// The rate, per ISO week (Monday 00:00 UTC; a session belongs to the week of its first
// tool event): violations ÷ relevant sessions, where for several checks both sides count
// (session, check) pairs. A week with no relevant session has no rate (null), not 0.
//
// It reads the opt-in tool-event log (G2.0). With the log off it says it cannot measure
// and gives no number. The log keeps no project, so the rate covers this machine's store.
// Checks live in memory_settings ("regress_checks", JSON): no schema change.

import { getSetting, putSetting } from "./l5-tables.mjs";
import { toolEventsEnabled, hashGlob, pathGlob } from "./tool-events.mjs";
import { isoWeek, weekWindows } from "./weekly.mjs";

export const CHECKS_SETTING = "regress_checks";
export const NEXT_SETTING = "regress_checks_next";
export const CHECK_KINDS = ["forbidden-command", "forbidden-pattern", "required-convention", "must-mention"];
export const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch", "edit", "write"]);
const FAMILY = /^[a-z0-9][a-z0-9._+-]{0,31}$/;
const MAX_CHECKS = 200;

const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]).map((x) => String(x).trim()).filter(Boolean);

/** A glob as the tool-event log hashes it: "src/a/*.mjs" stays, a file path becomes its glob. */
// Only "<folder>/*<.ext>" can ever match: the log hashes exactly that shape, with the
// extension lowercased. Anything else (**, *.js anywhere, a path outside the project)
// would never match and read as a false 0%, so it is refused.
export function normalizeGlob(g, cwd = process.cwd()) {
  let s = String(g ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!s) return null;
  if (s.includes("*")) {
    const m = /^((?:[^*/]+\/)*)\*(\.[A-Za-z0-9_-]+)?$/.exec(s);
    if (!m || s.startsWith("/") || /^[A-Za-z]:/.test(s)) throw new Error(`"${s}" is not a folder glob like src/memory/*.mjs (one folder, no **, no absolute path)`);
    return `${m[1]}*${(m[2] ?? "").toLowerCase()}`;
  }
  const base = String(cwd || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (/^(\/|[A-Za-z]:\/|~)/.test(s) && !(base && s.startsWith(base + "/"))) throw new Error(`"${s}" is outside this project: give a path inside it, or a glob like src/*.mjs`);
  return pathGlob(s, base);
}

/**
 * Validate and normalise a check. Throws with a plain message on a bad one.
 * @returns {{kind:string, families?:string[], globs?:string[], scope?:string[], require?:string[], phrases?:string[], learningId?:number|null, note?:string}}
 */
export function makeCheck(spec = {}) {
  const kind = String(spec.kind ?? "");
  if (!CHECK_KINDS.includes(kind)) throw new Error(`check kind: one of ${CHECK_KINDS.join(", ")}`);
  const families = (v, what) => {
    const f = list(v).map((x) => x.toLowerCase());
    if (!f.length) throw new Error(`${kind}: give at least one ${what}`);
    for (const x of f) if (!FAMILY.test(x)) throw new Error(`${kind}: "${x}" is not a program name (no paths or arguments)`);
    return [...new Set(f)];
  };
  const globs = (v, what) => {
    const g = list(v).map(normalizeGlob).filter(Boolean);
    if (!g.length) throw new Error(`${kind}: give at least one ${what}`);
    return [...new Set(g)];
  };
  const out = { kind };
  if (kind === "forbidden-command") out.families = families(spec.families, "program name");
  else if (kind === "forbidden-pattern") out.globs = globs(spec.globs, "glob");
  else if (kind === "required-convention") {
    out.scope = globs(spec.scope, "scope glob");
    out.require = families(spec.require, "required program name");
  } else {
    out.scope = globs(spec.scope, "scope glob");
    const p = list(spec.phrases).map((x) => x.toLowerCase());
    if (!p.length) throw new Error(`${kind}: give at least one phrase`);
    out.phrases = [...new Set(p)];
  }
  const lid = Number(spec.learningId);
  out.learningId = Number.isInteger(lid) && lid > 0 ? lid : null;
  if (spec.note) out.note = String(spec.note).slice(0, 200);
  return out;
}

/** The stored checks, each with its id ("c1", "c2", ...). Bad rows are dropped. */
export function readChecks(handle) {
  let raw;
  try {
    raw = JSON.parse(getSetting(handle, CHECKS_SETTING) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const c of raw) {
    try {
      if (typeof c?.id === "string") out.push({ id: c.id, ...makeCheck(c) });
    } catch {
      /* skip a hand-edited bad row */
    }
  }
  return out;
}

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

/** A short line naming what the check guards. */
export function describeCheck(c) {
  if (c.kind === "forbidden-command") return `never run ${c.families.join(" / ")}`;
  if (c.kind === "forbidden-pattern") return `never write ${c.globs.join(" / ")}`;
  if (c.kind === "required-convention") return `after touching ${c.scope.join(" / ")}, run ${c.require.join(" / ")}`;
  return `after touching ${c.scope.join(" / ")}, mention "${c.phrases.join('" / "')}"`;
}

/**
 * Judge one session against one check.
 * @param {{kind:string}} check a makeCheck() result
 * @param {{events:{id?:number, tool:string, family:string|null, path_hash:string|null}[], transcript?:string[]|null}} session
 *   events in order; transcript = the session's assistant texts, null when none is stored
 * @returns {"irrelevant"|"pass"|"violation"|"unmeasured"}
 */
export function judge(check, { events = [], transcript = null } = {}) {
  if (check.kind === "forbidden-command") {
    if (!events.some((e) => e.family)) return "irrelevant";
    const bad = new Set(check.families);
    return events.some((e) => e.family && bad.has(e.family)) ? "violation" : "pass";
  }
  if (check.kind === "forbidden-pattern") {
    const writes = events.filter((e) => e.path_hash && WRITE_TOOLS.has(e.tool));
    if (!writes.length) return "irrelevant";
    const bad = new Set(check.globs.map(hashGlob));
    return writes.some((e) => bad.has(e.path_hash)) ? "violation" : "pass";
  }
  const scope = new Set(check.scope.map(hashGlob));
  let last = -1;
  events.forEach((e, i) => {
    if (e.path_hash && scope.has(e.path_hash)) last = i;
  });
  if (last < 0) return "irrelevant";
  if (check.kind === "required-convention") {
    const need = new Set(check.require);
    return events.slice(last).some((e) => e.family && need.has(e.family)) ? "pass" : "violation";
  }
  if (!Array.isArray(transcript) || !transcript.length) return "unmeasured";
  const text = transcript.join("\n").toLowerCase();
  return check.phrases.some((p) => text.includes(p)) ? "pass" : "violation";
}

function transcriptOf(handle, sessionId) {
  try {
    const rows = handle.all("SELECT text FROM messages WHERE session_id = ? AND type = 'assistant' AND text IS NOT NULL ORDER BY ord", [sessionId]);
    return rows.length ? rows.map((r) => r.text) : null;
  } catch {
    return null;
  }
}

const rate = (v, r) => (r ? v / r : null);

/**
 * The repeat-mistake rate over the last `weeks` ISO weeks. (`_judge` is for the mutation tests.)
 * @returns {{measurable:boolean, reason?:string, checks:number, weeks:any[], perCheck:any[], total:{relevant:number, violations:number, unmeasured:number, rate:number|null}, unattributed:number}}
 */
export function repeatMistakeRate(handle, { weeks = 4, now = Date.now(), checks, _judge = judge } = {}) {
  const cs = checks ?? readChecks(handle);
  const empty = (reason) => ({ measurable: false, reason, checks: cs.length, weeks: [], perCheck: [], total: { relevant: 0, violations: 0, unmeasured: 0, rate: null }, unattributed: 0 });
  if (!toolEventsEnabled(handle)) return empty("tool-events-off");
  if (!cs.length) return empty("no-checks");
  const windows = weekWindows(weeks, now);
  const from = windows[0].from;
  const to = windows[windows.length - 1].to;
  let rows;
  try {
    // Every event of each session seen in the window, so a session that began earlier is
    // judged whole and filed under the week of its true first event.
    rows = handle.all(
      `SELECT id, at, session_id, tool, family, path_hash FROM tool_events
        WHERE (session_id IS NULL AND at >= ? AND at < ?)
           OR session_id IN (SELECT DISTINCT session_id FROM tool_events WHERE session_id IS NOT NULL AND at >= ? AND at < ?)
        ORDER BY at, id`,
      [from, to, from, to]
    );
  } catch {
    return empty("tool-events-off");
  }
  const sessions = new Map();
  let unattributed = 0;
  for (const r of rows) {
    if (!r.session_id) {
      unattributed++;
      continue;
    }
    if (!sessions.has(r.session_id)) sessions.set(r.session_id, []);
    sessions.get(r.session_id).push(r);
  }
  const byWeek = new Map(windows.map((w) => [w.key, { week: w.key, from: w.from, relevant: 0, violations: 0, unmeasured: 0 }]));
  const perCheck = new Map(cs.map((c) => [c.id, { id: c.id, kind: c.kind, what: describeCheck(c), relevant: 0, violations: 0, unmeasured: 0 }]));
  for (const [sid, events] of sessions) {
    const w = byWeek.get(isoWeek(Date.parse(events[0].at)).key);
    if (!w) continue;
    let transcript;
    for (const c of cs) {
      if (c.kind === "must-mention" && transcript === undefined) transcript = transcriptOf(handle, sid);
      const v = _judge(c, { events, transcript: transcript ?? null });
      if (v === "irrelevant") continue;
      const pc = perCheck.get(c.id);
      if (v === "unmeasured") {
        w.unmeasured++;
        pc.unmeasured++;
        continue;
      }
      w.relevant++;
      pc.relevant++;
      if (v === "violation") {
        w.violations++;
        pc.violations++;
      }
    }
  }
  const weeksOut = [...byWeek.values()].map((w) => ({ ...w, rate: rate(w.violations, w.relevant) }));
  const sum = (k) => weeksOut.reduce((s, w) => s + w[k], 0);
  const total = { relevant: sum("relevant"), violations: sum("violations"), unmeasured: sum("unmeasured") };
  return {
    measurable: true,
    checks: cs.length,
    weeks: weeksOut,
    perCheck: [...perCheck.values()].map((p) => ({ ...p, rate: rate(p.violations, p.relevant) })),
    total: { ...total, rate: rate(total.violations, total.relevant) },
    unattributed,
  };
}

const pct = (x) => (x === null ? "–" : `${Math.round(x * 100)}%`);

/** What a non-measurable result says instead of a number. */
export function cannotMeasure(reason, command = (v) => `ad ${v}`) {
  if (reason === "tool-events-off") return `Cannot measure: the tool-event log is off, so there is nothing to check sessions against (turn on: ${command("config tool-events on")}).`;
  return `Nothing to measure yet: no checks (add one: ${command("memory regress add forbidden-command <program>")}).`;
}

/** The report's lines for the rate (indented like the rest of the report). */
export function regressLines(r, { share = false, command } = {}) {
  if (!r) return [];
  if (!r.measurable) return [`  Repeat-mistake rate         ${cannotMeasure(r.reason, command)}`];
  const lines = [`  Repeat-mistake rate         ${r.total.violations} of ${r.total.relevant} relevant (${pct(r.total.rate)}, lower is better; ${r.checks} check${r.checks === 1 ? "" : "s"}; this machine, every project)`];
  lines.push(`    by week                   ${r.weeks.map((w) => `${w.week} ${pct(w.rate)}`).join(", ")}`);
  if (r.total.unmeasured) lines.push(`    unmeasured (no transcript) ${r.total.unmeasured}`);
  if (!share) for (const p of r.perCheck.filter((p) => p.violations)) lines.push(`    ${p.id} ${p.what}: ${p.violations} of ${p.relevant}`);
  return lines;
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

/** The rate with no check text (program names, globs, phrases): for --share. */
export function shareSafe(r) {
  return r ? { ...r, perCheck: r.perCheck.map(({ what, ...rest }) => rest) } : r;
}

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
