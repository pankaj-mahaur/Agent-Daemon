// F5 "Skills that learn" (plugin-skills-workflows 05 §6): skill.use events and attribution.
//
// skill.use: a flows run reports which skills it used (flow_finish's `skills`, `flows runs
// finish --skill`, or `flows skills use`). Only the name is kept, never the skill's text.
// Attribution: a skill's evidence is the outcomes of the runs that used it (flow_runs) and
// the review decisions on the lessons those runs' retros saved (learnings tagged
// flows-run:<id>). A lesson counts as accepted only once the user accepted it in review.
// Nothing here writes a skill: /flow:evolve turns this evidence into a review-gated proposal
// (skills/copy.mjs).

import { RunError } from "./flow-runs.mjs";
import { statusSql } from "./trust.mjs";

/** A skill name as hosts show it: kebab-ish, optionally `plugin:skill`. Names only. */
export const USE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}(?::[a-z0-9][a-z0-9._-]{0,63})?$/;
export const USE_SOURCES = Object.freeze(["finish", "shell"]);
export const MAX_SKILLS_PER_RUN = 16;
const MAX_LESSON_TEXT = 300;

/** The lines this module prints (tests check every output against them). */
export const SKILL_PATTERNS = Object.freeze([
  /^flow-skill: used [a-z0-9._:-]+ [A-Za-z0-9-]{6,64}$/,
  /^flow-skill: [a-z0-9._:-]+ runs=\d+ done=\d+ stopped=\d+ dropped=\d+ running=\d+ braked=\d+ lessons-accepted=\d+ lessons-pending=\d+ lessons-rejected=\d+$/,
  /^flow-skill-lesson: accepted #\d+ .+$/,
]);

const fail = (code) => {
  throw new RunError(code);
};

/** Check a list of names before anything is written. → the deduplicated list. */
export function checkSkillNames(skills) {
  if (skills === undefined || skills === null) return [];
  if (!Array.isArray(skills) || skills.length > MAX_SKILLS_PER_RUN) fail("too-many-skills");
  const out = [];
  for (const s of skills) {
    if (typeof s !== "string" || !USE_NAME.test(s)) fail("bad-skill");
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * Record skill.use events for a run (idempotent per run and skill). The run must exist.
 * @param {any} h @param {{run_id:string, skills:string[], source?:string, now?:Date}} a
 * @returns {{lines:string[]}}
 */
export function recordSkillUses(h, { run_id, skills, source = "shell", now = new Date() }) {
  const names = checkSkillNames(skills);
  if (!USE_SOURCES.includes(source)) fail("bad-source");
  return h.transaction(() => {
    if (!h.get("SELECT 1 AS x FROM flow_runs WHERE run_id = ?", [run_id])) fail("no-run");
    const have = h.get("SELECT COUNT(*) AS n FROM flow_skill_uses WHERE run_id = ?", [run_id]).n;
    const fresh = names.filter((s) => !h.get("SELECT 1 AS x FROM flow_skill_uses WHERE run_id = ? AND skill = ?", [run_id, s]));
    if (have + fresh.length > MAX_SKILLS_PER_RUN) fail("too-many-skills");
    for (const s of fresh) h.run("INSERT INTO flow_skill_uses (run_id, skill, source, used_at) VALUES (?, ?, ?, ?)", [run_id, s, source, now.toISOString()]);
    return { lines: names.map((s) => `flow-skill: used ${s} ${run_id}`) };
  });
}

const oneLine = (t) => String(t ?? "").replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, MAX_LESSON_TEXT);

/**
 * A skill's evidence: its runs' outcomes and its runs' lessons by review status.
 * accepted: the lesson texts the user accepted (reviewed text, safe to show the agent).
 * @param {any} h @param {string} skill
 */
export function skillEvidence(h, skill) {
  if (typeof skill !== "string" || !USE_NAME.test(skill)) fail("bad-skill");
  const runs = h.all("SELECT r.run_id, r.outcome, r.braked, r.finished_at FROM flow_skill_uses u JOIN flow_runs r ON r.run_id = u.run_id WHERE u.skill = ? ORDER BY r.started_at, r.run_id", [skill]);
  const ev = { skill, runs: runs.length, done: 0, stopped: 0, dropped: 0, running: 0, braked: 0, lessonsAccepted: 0, lessonsPending: 0, lessonsRejected: 0, accepted: [], runIds: runs.map((r) => r.run_id) };
  for (const r of runs) {
    if (!r.finished_at) ev.running++;
    else if (Object.hasOwn(ev, r.outcome) && ["done", "stopped", "dropped"].includes(r.outcome)) ev[r.outcome]++;
    if (r.braked) ev.braked++;
    // Run ids are [A-Za-z0-9-] only (flow-runs RUN_ID), so the LIKE pattern has no wildcards in it.
    const rows = h.all(`SELECT id, text, ${statusSql()} AS status FROM learnings WHERE tags LIKE ? ORDER BY id`, [`%"flows-run:${r.run_id}"%`]);
    for (const l of rows) {
      if (l.status === "active") {
        ev.lessonsAccepted++;
        if (!ev.accepted.some((a) => a.id === l.id)) ev.accepted.push({ id: l.id, text: oneLine(l.text) });
      } else if (l.status === "pending") ev.lessonsPending++;
      else if (l.status === "rejected") ev.lessonsRejected++;
    }
  }
  return ev;
}

/** The evidence as report lines: one summary line, then each accepted lesson. */
export function evidenceLines(ev) {
  return [
    `flow-skill: ${ev.skill} runs=${ev.runs} done=${ev.done} stopped=${ev.stopped} dropped=${ev.dropped} running=${ev.running} braked=${ev.braked} lessons-accepted=${ev.lessonsAccepted} lessons-pending=${ev.lessonsPending} lessons-rejected=${ev.lessonsRejected}`,
    ...ev.accepted.map((a) => `flow-skill-lesson: accepted #${a.id} ${a.text}`),
  ];
}
