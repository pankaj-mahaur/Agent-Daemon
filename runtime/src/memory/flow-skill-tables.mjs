// F5 "Skills that learn" (plugin-skills-workflows 05 §6): the skill.use ledger. One row per
// skill a flows run used: the run id, the skill's NAME (never its body) and how the use was
// reported. Outcomes and lessons are not copied here: attribution joins flow_runs (F2) and the
// learnings a run's retro saved (tag flows-run:<id>), so a later review decision counts too.
// Idempotent, no schema version bump (the L5 and L7 pattern); machine-local, never exported.

export const FLOW_SKILL_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS flow_skill_uses (
  run_id   TEXT NOT NULL,
  skill    TEXT NOT NULL,
  source   TEXT NOT NULL,
  used_at  TEXT NOT NULL,
  PRIMARY KEY (run_id, skill)
);
CREATE INDEX IF NOT EXISTS flow_skill_uses_skill ON flow_skill_uses(skill);`;

/** @param {any} raw a better-sqlite3 database */
export function ensureFlowSkillTables(raw) {
  // Read first: a hook's open must not take the write lock when the table is there already.
  if (raw.prepare("SELECT 1 AS x FROM sqlite_schema WHERE type = 'table' AND name = 'flow_skill_uses'").get()) return;
  raw.exec(FLOW_SKILL_TABLES_SQL);
}
