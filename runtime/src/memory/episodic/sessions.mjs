// Episodic memory: sessions (split out of episodic.mjs, plan H2; episodic.mjs re-exports it).

import { projectIdOf } from "../projects.mjs";
import { db } from "./connection.mjs";
import { projectSlug } from "./helpers.mjs";

/* ------------------------------------------------------------------ */
/* Sessions                                                            */
/* ------------------------------------------------------------------ */

/**
 * Upsert a session row. Idempotent on `id`.
 *
 * @param {{
 *   id: string,
 *   projectPath: string,
 *   agentType?: string,
 *   startedAt: string,
 *   endedAt?: string,
 *   userTurns?: number,
 *   assistantTurns?: number,
 *   toolCalls?: number,
 *   edits?: number,
 *   transcriptPath?: string,
 *   digestStatus?: string,
 *   digestReason?: string
 * }} row
 */
export async function upsertSession(row) {
  const handle = await db();
  if (!handle) return;
  const slug = projectSlug(row.projectPath);
  // The folder's project id when the registry knows it (P7.1a); the backfill fills the rest.
  const projectId = row.projectPath ? projectIdOf(row.projectPath) : null;
  const durationMs = (row.startedAt && row.endedAt)
    ? Math.max(0, new Date(row.endedAt) - new Date(row.startedAt))
    : null;

  handle.run(
    `INSERT INTO sessions
       (id, project_path, project_slug, agent_type, started_at, ended_at, duration_ms,
        user_turns, assistant_turns, tool_calls, edits, transcript_path, digest_status, digest_reason, digested_at, project_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       project_id      = COALESCE(sessions.project_id, excluded.project_id),
       ended_at        = COALESCE(excluded.ended_at, sessions.ended_at),
       duration_ms     = COALESCE(excluded.duration_ms, sessions.duration_ms),
       user_turns      = excluded.user_turns,
       assistant_turns = excluded.assistant_turns,
       tool_calls      = excluded.tool_calls,
       edits           = excluded.edits,
       digest_status   = excluded.digest_status,
       digest_reason   = excluded.digest_reason,
       digested_at     = excluded.digested_at`,
    [
      row.id, row.projectPath, slug, row.agentType || "claude-code",
      row.startedAt, row.endedAt || null, durationMs,
      row.userTurns ?? 0, row.assistantTurns ?? 0, row.toolCalls ?? 0, row.edits ?? 0,
      row.transcriptPath || null,
      row.digestStatus || "digested",
      row.digestReason || null,
      new Date().toISOString(),
      projectId
    ]
  );
}

/**
 * True when a session id is already recorded as digested. Used by the
 * digest-sweep command to skip transcripts that were already processed
 * (transcript filename stem = session UUID).
 *
 * @param {string} sessionId
 * @returns {Promise<boolean>}
 */
export const SETTLED_DIGEST_STATUSES = new Set(["digested", "triaged-skip", "no-block", "no-learnings"]);

export async function isSessionDigested(sessionId) {
  const info = await sessionDigestInfo(sessionId);
  return !!info && SETTLED_DIGEST_STATUSES.has(info.status);
}

/**
 * Digest bookkeeping for one session: { status, digestedAt } or null when
 * the session has never been seen. digest-sweep uses digestedAt to detect
 * transcripts that grew after their last digest (resumed sessions).
 *
 * @param {string} sessionId
 * @returns {Promise<{ status: string|null, digestedAt: string|null } | null>}
 */
export async function sessionDigestInfo(sessionId) {
  const handle = await db();
  if (!handle || !sessionId) return null;
  const row = handle.get(
    `SELECT digest_status AS status, digested_at AS digestedAt
       FROM sessions WHERE id = ? LIMIT 1`,
    [sessionId]
  );
  return row || null;
}

/**
 * ISO timestamp of the most recent digested session for a project slug,
 * or null. Feeds the doctor freshness check.
 *
 * @param {string} projectSlug
 * @returns {Promise<string | null>}
 */
export async function latestDigestedAt(projectSlug) {
  const handle = await db();
  if (!handle) return null;
  const row = handle.get(
    `SELECT MAX(digested_at) AS latest FROM sessions
      WHERE project_slug = ? AND digest_status = 'digested'`,
    [projectSlug]
  );
  return row?.latest || null;
}
