// Episodic memory: retrieval (split out of episodic.mjs, plan H2; episodic.mjs re-exports it).

import { db } from "./connection.mjs";
import { projectSlug } from "./helpers.mjs";

/* ------------------------------------------------------------------ */
/* Retrieval telemetry (measurement-first — Phase 1)                   */
/* ------------------------------------------------------------------ */

/**
 * Record one retrieval decision (what was considered vs injected vs cut).
 *
 * @param {{
 *   sessionId?: string,
 *   cwd?: string,
 *   source: 'session-start' | 'query-retrieve',
 *   consideredBytes: number,
 *   injectedBytes: number,
 *   truncated: boolean,
 *   groups?: Array<{label: string, bytesIn: number, bytesKept: number, truncated: boolean}>
 * }} event
 */
export async function recordRetrievalEvent(event) {
  const handle = await db();
  if (!handle) return;
  handle.run(
    `INSERT INTO retrieval_events
       (session_id, project_slug, source, considered_bytes, injected_bytes, truncated, groups_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      event.sessionId || null,
      event.cwd ? projectSlug(event.cwd) : null,
      event.source,
      event.consideredBytes | 0,
      event.injectedBytes | 0,
      event.truncated ? 1 : 0,
      event.groups ? JSON.stringify(event.groups) : null
    ]
  );
}

/**
 * Retrieval write-back: bump retrieval_count + last_retrieved_at for learnings
 * that were actually injected. Feeds freshness-aware ranking.
 *
 * @param {number[]} ids
 */
export async function markRetrieved(ids) {
  const handle = await db();
  if (!handle || !ids || ids.length === 0) return;
  try {
    const now = new Date().toISOString();
    const stmt = `UPDATE learnings
                     SET retrieval_count = retrieval_count + 1,
                         last_retrieved_at = ?
                   WHERE id = ?`;
    handle.transaction(() => {
      for (const id of ids) handle.run(stmt, [now, id]);
    });
  } catch { /* evolution columns missing on a pre-migration DB — best-effort */ }
}
