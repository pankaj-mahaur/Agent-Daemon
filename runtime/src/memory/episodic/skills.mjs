// Episodic memory: skills (split out of episodic.mjs, plan H2; episodic.mjs re-exports it).

import { redactSecrets } from "../../security/secret-patterns.mjs";
import { db } from "./connection.mjs";

/* ------------------------------------------------------------------ */
/* Skill executions (used by GEPA Stream B)                            */
/* ------------------------------------------------------------------ */

/**
 * Record a skill execution. The GEPA sampler reads from this table.
 *
 * @param {{
 *   sessionId: string,
 *   skillName: string,
 *   skillVersion?: string,
 *   triggerText?: string,
 *   succeeded?: boolean,
 *   failureReason?: string,
 *   tracePath?: string,
 *   invocationSource?: string,
 *   outcomeSource?: string,
 *   completedAt?: string
 * }} row
 */
export async function recordSkillExecution(row) {
  const handle = await db();
  if (!handle) return null;
  const succeeded = row.succeeded === undefined ? null : (row.succeeded ? 1 : 0);
  const r = handle.run(
    `INSERT INTO skill_executions
       (session_id, skill_name, skill_version, trigger_text, succeeded, failure_reason, trace_path, invocation_source, outcome_source, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.sessionId, row.skillName, row.skillVersion || null, row.triggerText ? redactSecrets(row.triggerText).text : null,
      succeeded, row.failureReason ? redactSecrets(row.failureReason).text : null, row.tracePath || null,
      row.invocationSource || null, row.outcomeSource || null, row.completedAt || null
    ]
  );
  return r.lastInsertRowid;
}

/**
 * Mark the latest unresolved skill invocation in a session as failed after a
 * high-confidence user correction. Unknown invocations remain NULL.
 */
export async function markRecentSkillFailure({ sessionId, failureReason, outcomeSource = "user-correction" }) {
  const handle = await db();
  if (!handle || !sessionId || !failureReason) return false;
  const r = handle.run(
    `UPDATE skill_executions
        SET succeeded = 0, failure_reason = ?, outcome_source = ?, completed_at = ?
      WHERE id = (
        SELECT id FROM skill_executions
         WHERE session_id = ? AND succeeded IS NULL
           AND created_at >= datetime('now', '-10 minutes')
         ORDER BY id DESC LIMIT 1
      )`,
    [redactSecrets(failureReason).text, outcomeSource, new Date().toISOString(), sessionId]
  );
  return r.changes > 0;
}

/**
 * Sample skill executions for GEPA — stratified by success/failure, recency-weighted.
 *
 * @param {{skillName: string, total: number}} opts
 * @returns {Promise<Array<{id: number, session_id: string, skill_name: string, succeeded: number|null, failure_reason: string|null, trigger_text: string|null, created_at: string}>>}
 */
export async function sampleSkillExecutions(opts) {
  const handle = await db();
  if (!handle) return [];
  return handle.all(
    `SELECT id, session_id, skill_name, succeeded, failure_reason, trigger_text,
            invocation_source, outcome_source, completed_at, created_at
       FROM skill_executions
      WHERE skill_name = ?
        AND created_at >= datetime('now', '-90 days')
      ORDER BY succeeded ASC, created_at DESC
      LIMIT ?`,
    [opts.skillName, opts.total]
  );
}

/* ------------------------------------------------------------------ */
/* Auto-evolve detection                                               */
/* ------------------------------------------------------------------ */

/**
 * Find skills with N+ recent failures that haven't been evolved yet.
 * Used by digest pipeline to auto-trigger GEPA evolution.
 *
 * @param {{ minFailures?: number, dayWindow?: number }} opts
 * @returns {Promise<Array<{skill_name: string, failure_count: number}>>}
 */
export async function findSkillsNeedingEvolution({ minFailures = 3, dayWindow = 30 } = {}) {
  const handle = await db();
  if (!handle) return [];
  return handle.all(
    `SELECT skill_name, COUNT(*) AS failure_count
       FROM skill_executions
      WHERE succeeded = 0
        AND created_at >= datetime('now', '-${dayWindow} days')
        AND skill_name NOT IN (
          SELECT DISTINCT skill_name FROM skill_variants
          WHERE created_at >= datetime('now', '-7 days')
        )
      GROUP BY skill_name
      HAVING COUNT(*) >= ?
      ORDER BY failure_count DESC`,
    [minFailures]
  );
}
