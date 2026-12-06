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
//
// This module is the read side the report needs (so it ships in the plugin's server/);
// adding and removing checks and the `ad memory regress` command live in regress-cli.mjs.

import { getSetting } from "./l5-tables.mjs";
import { toolEventsEnabled, hashGlob, pathGlob } from "./tool-events.mjs";
import { isoWeek, weekWindows } from "./weekly.mjs";

export const CHECKS_SETTING = "regress_checks";
export const NEXT_SETTING = "regress_checks_next";
export const CHECK_KINDS = ["forbidden-command", "forbidden-pattern", "required-convention", "must-mention"];
export const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch", "edit", "write"]);
const FAMILY = /^[a-z0-9][a-z0-9._+-]{0,31}$/;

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
    return events.some((e) => e.family && (bad.has(e.family) || bad.has(e.family.split(" ")[0]))) ? "violation" : "pass";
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
    return events.slice(last).some((e) => e.family && (need.has(e.family) || need.has(e.family.split(" ")[0]))) ? "pass" : "violation";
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

export const pct = (x) => (x === null ? "–" : `${Math.round(x * 100)}%`);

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

/** The rate with no check text (program names, globs, phrases): for --share. */
export function shareSafe(r) {
  return r ? { ...r, perCheck: r.perCheck.map(({ what, ...rest }) => rest) } : r;
}
