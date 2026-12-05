// Episodic memory: stats (split out of episodic.mjs, plan H2; episodic.mjs re-exports it).

import { db } from "./connection.mjs";

/* ------------------------------------------------------------------ */
/* Stats (for doctor / analytics)                                      */
/* ------------------------------------------------------------------ */

export async function stats() {
  const handle = await db();
  if (!handle) return { driver: false };
  const counts = {};
  for (const t of ["sessions", "learnings", "skill_executions", "tool_calls", "user_facts", "skill_variants", "proposals"]) {
    counts[t] = handle.get(`SELECT COUNT(*) AS n FROM ${t}`).n;
  }

  // Retrieval telemetry aggregates (last 7 days) — best-effort on pre-migration DBs
  let retrieval = null;
  try {
    const r = handle.get(
      `SELECT COUNT(*) AS events,
              SUM(truncated) AS truncatedEvents,
              CAST(AVG(injected_bytes) AS INTEGER) AS avgInjectedBytes
         FROM retrieval_events
        WHERE ts >= datetime('now', '-7 days')`
    );
    if (r && r.events > 0) {
      retrieval = {
        events: r.events,
        truncatedEvents: r.truncatedEvents || 0,
        truncationRate: (r.truncatedEvents || 0) / r.events,
        avgInjectedBytes: r.avgInjectedBytes || 0
      };
    }
  } catch { /* table missing — fine */ }

  return { driver: true, dbPath: handle.path, counts, retrieval };
}

/* ------------------------------------------------------------------ */
/* user_facts — cross-project user profile                             */
/* ------------------------------------------------------------------ */
