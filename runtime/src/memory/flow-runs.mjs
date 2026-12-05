// Flows that remember (plugin-skills-workflows F2): the run ledger in the memory store
// (schema v6, flow_runs and flow_lessons) and the brakes in code. One module for both
// surfaces: the `flows` MCP pack (flow_start, flow_step, flow_finish, flow_runs;
// mcp/flow-tools.mjs) and the `flows runs` verb Codex's presets call from its shell. The brakes are the
// same everywhere: the caps come from the shipped tier table (flow-caps.mjs), lowered by the user's saved
// caps, never raised by an argument; a step past a cap answers `stop` and the run stays
// stopped. Nothing here applies anything: lessons go to the pending journal (the user
// reviews them), a profile proposal is only recorded (the user sets a profile in their own
// terminal), and every printed lesson's hash is kept so a pasted lesson never reads as typed
// (FD28). Every line it prints follows REPORT_PATTERNS: tokens, numbers and ids only.

import CAPS from "./flow-caps.mjs";
import { normKey } from "./sqlite.mjs";

export const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9-]{5,63}$/;
export const RUN_HOSTS = Object.freeze(["claude-code", "codex"]);
export const RUN_PROFILES = Object.freeze(["default", "quality", "budget", "inherit"]);
export const STEP_KINDS = Object.freeze(["round", "spawn", "part"]);
export const OUTCOMES = Object.freeze(["done", "stopped", "dropped"]);
export const MAX_LESSONS = 3;
export const MAX_LESSON_CHARS = 300;
export const MAX_LIST = 20;

/** The lines this module prints, and nothing else (tests check every output against them). */
export const REPORT_PATTERNS = Object.freeze([
  /^flow-start: (?:ok|exists) [A-Za-z0-9-]{6,64} preset=[a-z]+ host=[a-z-]+ profile=[a-z]+ caps=wave:\d+,perRun:\d+,rounds:\d+,perRound:(?:\d+|-),parts:(?:\d+|-)$/,
  /^flow-step: (?:go|stop [a-z-]+) [A-Za-z0-9-]{6,64} rounds=\d+\/\d+ spawns=\d+\/\d+ parts=\d+\/(?:\d+|-)$/,
  /^flow-run: [A-Za-z0-9-]{6,64} preset=[a-z]+ host=[a-z-]+ profile=[a-z]+ (?:outcome=[a-z]+|running) rounds=\d+ spawns=\d+ parts=\d+ braked=(?:[a-z-]+|none) lessons=\d+ proposal=(?:[a-z]+|none) day=(?:\d{4}-\d{2}-\d{2})$/,
  /^flow-lesson: saved for review [0-9a-f]{16}$/,
  /^flow-proposal: profile [a-z]+ \(not applied: set it yourself with `[a-z0-9@./ -]+ flows profile set [a-z]+`\)$/,
  /^flow-runs: (?:none|\d+ runs?)$/,
  /^flow-error: [a-z-]+$/,
]);

export class RunError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const fail = (code) => {
  throw new RunError(code);
};

/**
 * The caps a run gets: the shipped preset's, with the saved wave lowering the wave (never raising it).
 * @param {string} preset
 * @param {{wave?: number}|null} saved
 */
export function capsFor(preset, saved = null, presets = CAPS) {
  const c = Object.hasOwn(presets, preset) ? presets[preset] : null;
  if (!c) fail("unknown-preset");
  const wave = Number.isInteger(saved?.wave) && saved.wave >= 1 && saved.wave < c.wave ? saved.wave : c.wave;
  return { wave, perRun: c.perRun, rounds: c.rounds, perRound: c.perRound ?? null, parts: c.parts ?? null };
}

const capsText = (c) => `wave:${c.wave},perRun:${c.perRun},rounds:${c.rounds},perRound:${c.perRound ?? "-"},parts:${c.parts ?? "-"}`;
const getRun = (h, runId) => h.get("SELECT * FROM flow_runs WHERE run_id = ?", [runId]);
const checkId = (runId) => {
  if (typeof runId !== "string" || !RUN_ID.test(runId)) fail("bad-run-id");
};
const stepLine = (r, caps, verdict) => `flow-step: ${verdict} ${r.run_id} rounds=${r.rounds}/${caps.rounds} spawns=${r.spawns}/${caps.perRun} parts=${r.parts}/${caps.parts ?? "-"}`;

/**
 * Start (or rejoin) a run. A run id seen before answers `exists` with its stored caps: a
 * restart never resets the counters.
 * @param {any} h the memory store handle
 * @param {{run_id:string, preset:string, host:string, saved?:{profile?:string, caps?:{wave?:number}}, now?:Date}} a
 */
export function startRun(h, { run_id, preset, host, saved = {}, now = new Date() }) {
  checkId(run_id);
  if (!RUN_HOSTS.includes(host)) fail("bad-host");
  const caps = capsFor(preset, saved.caps ?? null);
  // The profile is the user's saved one: an argument never picks it (FD33's enforcement reads the same).
  const profile = RUN_PROFILES.includes(saved.profile) ? saved.profile : "default";
  const old = getRun(h, run_id);
  if (old) {
    if (old.preset !== preset) fail("run-id-taken");
    return { line: `flow-start: exists ${run_id} preset=${old.preset} host=${old.host} profile=${old.profile} caps=${capsText(JSON.parse(old.caps))}`, run: old };
  }
  h.run("INSERT INTO flow_runs (run_id, preset, host, profile, caps, started_at) VALUES (?, ?, ?, ?, ?, ?)", [run_id, preset, host, profile, JSON.stringify(caps), now.toISOString()]);
  return { line: `flow-start: ok ${run_id} preset=${preset} host=${host} profile=${profile} caps=${capsText(caps)}`, run: getRun(h, run_id) };
}

/**
 * One brake check: count a round, `n` spawns or a part, or answer stop. The check and the
 * count are one transaction, so two callers can't both pass the last free slot.
 * @param {{run_id:string, kind:string, n?:number}} a
 * @returns {{go:boolean, reason:string|null, line:string}}
 */
export function stepRun(h, { run_id, kind, n = 1 }) {
  checkId(run_id);
  if (!STEP_KINDS.includes(kind)) fail("bad-kind");
  if (!Number.isInteger(n) || n < 1 || n > 64) fail("bad-count");
  return h.transaction(() => {
    const r = getRun(h, run_id);
    if (!r) fail("no-run");
    const caps = JSON.parse(r.caps);
    // A cap on the whole run (rounds, agents, parts) stops it for good; a too-big wave or a
    // full round only refuses this spawn (fewer agents, or the next round, may still go).
    const refuse = (reason) => ({ go: false, reason, line: stepLine(r, caps, `stop ${reason}`) });
    const stop = (reason) => {
      if (!r.braked && !r.finished_at) h.run("UPDATE flow_runs SET braked = ? WHERE run_id = ?", [reason, run_id]);
      return { go: false, reason: r.braked ?? reason, line: stepLine(r, caps, `stop ${r.braked ?? reason}`) };
    };
    if (r.finished_at) return { go: false, reason: "finished", line: stepLine(r, caps, "stop finished") };
    if (r.braked) return stop(r.braked);
    const next = { ...r };
    if (kind === "round") {
      if (r.rounds + 1 > caps.rounds) return stop("rounds");
      next.rounds = r.rounds + 1;
      next.round_spawns = 0;
    } else if (kind === "spawn") {
      if (n > caps.wave) return refuse("wave");
      if (r.spawns + n > caps.perRun) return stop("agents");
      if (caps.perRound != null && r.round_spawns + n > caps.perRound) return refuse("agents-per-round");
      next.spawns = r.spawns + n;
      next.round_spawns = r.round_spawns + n;
    } else {
      if (caps.parts == null || r.parts + 1 > caps.parts) return stop("parts");
      next.parts = r.parts + 1;
    }
    h.run("UPDATE flow_runs SET rounds = ?, spawns = ?, round_spawns = ?, parts = ? WHERE run_id = ?", [next.rounds, next.spawns, next.round_spawns, next.parts, run_id]);
    return { go: true, reason: null, line: stepLine(next, caps, "go") };
  });
}

/** The hash a printed lesson is kept under: normKey's (case, spacing and end punctuation don't count). */
export const lessonHash = (text) => normKey(text);

/** Was this text printed by a retro as a lesson? (A store without the table: no.) */
export function printedLesson(h, text) {
  try {
    return Boolean(h.get("SELECT 1 AS x FROM flow_lessons WHERE hash = ?", [lessonHash(text)]));
  } catch {
    return false;
  }
}

const runLine = (r) =>
  `flow-run: ${r.run_id} preset=${r.preset} host=${r.host} profile=${r.profile} ${r.finished_at ? `outcome=${r.outcome}` : "running"} rounds=${r.rounds} spawns=${r.spawns} parts=${r.parts} braked=${r.braked ?? "none"} lessons=${r.lessons} proposal=${r.proposal ?? "none"} day=${String(r.started_at).slice(0, 10)}`;

/**
 * Finish a run: its outcome, the retro's lessons (each saved as a pending candidate through
 * the journal, its hash kept) and an optional profile proposal (recorded, never applied).
 * @param {{run_id:string, outcome:string, lessons?:string[], propose_profile?:string|null, now?:Date,
 *   journal:(entries:object[])=>Promise<{ok?:boolean}|any>, pkg?:string}} a
 * @returns {Promise<{lines:string[]}>}
 */
export async function finishRun(h, { run_id, outcome, lessons = [], propose_profile = null, now = new Date(), journal, pkg = "ad" }) {
  checkId(run_id);
  if (!OUTCOMES.includes(outcome)) fail("bad-outcome");
  if (!Array.isArray(lessons) || lessons.length > MAX_LESSONS) fail("too-many-lessons");
  const texts = lessons.map((l) => String(l ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
  if (texts.some((t) => t.length > MAX_LESSON_CHARS)) fail("lesson-too-long");
  if (propose_profile !== null && propose_profile !== undefined && !RUN_PROFILES.includes(propose_profile)) fail("bad-profile");
  const r = getRun(h, run_id);
  if (!r) fail("no-run");
  if (r.finished_at) fail("already-finished");
  const lines = [];
  const at = now.toISOString();
  // Candidates through the pending journal (the drain stores them as pending, from the agent):
  // the review gate is the only way any of them becomes a note.
  // The hashes go in first: a lesson in the journal always has its hash (a failed journal write removes them).
  for (const text of texts) h.run("INSERT OR IGNORE INTO flow_lessons (hash, run_id, printed_at) VALUES (?, ?, ?)", [lessonHash(text), run_id, at]);
  if (texts.length) {
    const entries = texts.map((text) => ({ ts: at, type: "pattern", text, evidence_quote: text, confidence: 0.5, rule_id: "flows-retro", tags: ["flows-retro", `flows-run:${run_id}`], sessionId: "", source_speaker: "agent", prompt_source: "flows-retro", provisional_eligible: false }));
    let res;
    try {
      res = await journal(entries);
    } catch {
      res = { ok: false };
    }
    if (res && res.ok === false) {
      h.run("DELETE FROM flow_lessons WHERE run_id = ? AND printed_at = ?", [run_id, at]);
      fail("journal");
    }
  }
  const proposal = propose_profile && propose_profile !== r.profile ? propose_profile : null;
  h.transaction(() => {
    h.run("UPDATE flow_runs SET outcome = ?, lessons = ?, proposal = ?, finished_at = ? WHERE run_id = ?", [outcome, texts.length, proposal, at, run_id]);
  });
  lines.push(runLine(getRun(h, run_id)));
  for (const text of texts) lines.push(`flow-lesson: saved for review ${lessonHash(text)}`);
  if (proposal) lines.push(`flow-proposal: profile ${proposal} (not applied: set it yourself with \`${pkg} flows profile set ${proposal}\`)`);
  return { lines };
}

/** The newest runs, as report lines, with a count line first. */
export function listRuns(h, { limit = 10 } = {}) {
  const n = Number.isInteger(limit) && limit >= 1 ? Math.min(limit, MAX_LIST) : 10;
  const rows = h.all("SELECT * FROM flow_runs ORDER BY started_at DESC, run_id LIMIT ?", [n]);
  return { lines: [rows.length ? `flow-runs: ${rows.length} run${rows.length === 1 ? "" : "s"}` : "flow-runs: none", ...rows.map(runLine)] };
}

/** The counters a report shows: runs, braked runs, lessons saved, open proposals. */
export function runCounters(h) {
  try {
    const g = h.get(`SELECT COUNT(*) AS runs, SUM(CASE WHEN braked IS NOT NULL THEN 1 ELSE 0 END) AS braked,
      COALESCE(SUM(lessons), 0) AS lessons, SUM(CASE WHEN proposal IS NOT NULL THEN 1 ELSE 0 END) AS proposals FROM flow_runs`);
    return { runs: g?.runs ?? 0, braked: g?.braked ?? 0, lessons: g?.lessons ?? 0, proposals: g?.proposals ?? 0 };
  } catch {
    return { runs: 0, braked: 0, lessons: 0, proposals: 0 };
  }
}

/** An error as its one report line (never a stack or a path). */
export const errorLine = (e) => `flow-error: ${e instanceof RunError ? e.code : "internal"}`;
