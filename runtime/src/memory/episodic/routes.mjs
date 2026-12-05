// Episodic memory: routes (split out of episodic.mjs, plan H2; episodic.mjs re-exports it).

import { db } from "./connection.mjs";
import { projectSlug } from "./helpers.mjs";

/**
 * Record a capability route advice event. Kept separate from skill_executions
 * so GEPA failure sampling is not polluted by "recommended but not invoked" rows.
 *
 * @param {{
 *   sessionId: string,
 *   cwd: string,
 *   taskSize: string,
 *   recommendedCapability: string | null,
 *   explicit_agent?: boolean,
 *   explicit_constraint?: boolean,
 * }} event
 */
export async function recordRouteAdvice(event) {
  const handle = await db();
  if (!handle) return null;
  const slug = event.cwd ? projectSlug(event.cwd) : null;
  const capType = event.recommendedCapability ? "skill" : null;
  handle.run(
    `INSERT INTO skill_route_events
       (session_id, project_slug, task_size, prompt_intent, recommended_capability_type,
        recommended_capability, recommendation_source, explicit_agent_request, explicit_capability_constraint)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      event.sessionId || "",
      slug,
      event.taskSize || null,
      event.promptIntent || null,
      capType,
      event.recommendedCapability || null,
      event.recommendationSource || "capability-route-advice",
      event.explicit_agent ? 1 : 0,
      event.explicit_constraint ? 1 : 0,
    ]
  );
}

/**
 * Correlate a skill invocation back to the route advice that recommended it.
 * Two passes: (1) exact match — the advice named this skill → "followed";
 * (2) any open advice in the window → "diverged" (a different skill ran).
 *
 * @param {{ sessionId: string, skillName: string, windowMinutes?: number }} opts
 * @returns {Promise<"followed" | "diverged" | null>}
 */
export async function correlateRouteInvocation({ sessionId, skillName, windowMinutes = 15 }) {
  const handle = await db();
  if (!handle || !sessionId || !skillName) return null;
  const now = new Date().toISOString();
  const window = `-${Math.max(1, windowMinutes | 0)} minutes`;

  const exact = handle.run(
    `UPDATE skill_route_events
        SET invoked_skill = ?, invoked_at = ?
      WHERE id = (
        SELECT id FROM skill_route_events
         WHERE session_id = ? AND invoked_skill IS NULL
           AND recommended_capability = ?
           AND created_at >= datetime('now', ?)
         ORDER BY id DESC LIMIT 1
      )`,
    [skillName, now, sessionId, skillName, window]
  );
  if (exact.changes > 0) return "followed";

  const diverged = handle.run(
    `UPDATE skill_route_events
        SET invoked_skill = ?, invoked_at = ?
      WHERE id = (
        SELECT id FROM skill_route_events
         WHERE session_id = ? AND invoked_skill IS NULL
           AND recommended_capability IS NOT NULL
           AND created_at >= datetime('now', ?)
         ORDER BY id DESC LIMIT 1
      )`,
    [skillName, now, sessionId, window]
  );
  return diverged.changes > 0 ? "diverged" : null;
}

/**
 * Advice effectiveness per skill: advised / followed / diverged / ignored.
 *
 * @param {{ days?: number }} [opts]
 * @returns {Promise<{ rows: Array<object>, totals: object, constraintOverrides: number }>}
 */
export async function routeAdviceStats({ days = 30 } = {}) {
  const handle = await db();
  if (!handle) return { rows: [], totals: { advised: 0, followed: 0, diverged: 0, ignored: 0 }, constraintOverrides: 0 };
  const since = `-${Math.max(1, days | 0)} days`;

  const rows = handle.all(
    `SELECT recommended_capability AS skill,
            COUNT(*) AS advised,
            SUM(CASE WHEN invoked_skill = recommended_capability THEN 1 ELSE 0 END) AS followed,
            SUM(CASE WHEN invoked_skill IS NOT NULL AND invoked_skill <> recommended_capability THEN 1 ELSE 0 END) AS diverged,
            SUM(CASE WHEN invoked_skill IS NULL THEN 1 ELSE 0 END) AS ignored
       FROM skill_route_events
      WHERE created_at >= datetime('now', ?) AND recommended_capability IS NOT NULL
      GROUP BY recommended_capability
      ORDER BY advised DESC`,
    [since]
  );

  const totals = rows.reduce(
    (a, r) => ({
      advised: a.advised + r.advised,
      followed: a.followed + r.followed,
      diverged: a.diverged + r.diverged,
      ignored: a.ignored + r.ignored
    }),
    { advised: 0, followed: 0, diverged: 0, ignored: 0 }
  );

  const constraintOverrides = handle.get(
    `SELECT COUNT(*) AS n FROM skill_route_events
      WHERE created_at >= datetime('now', ?) AND explicit_capability_constraint = 1`,
    [since]
  ).n;

  return { rows, totals, constraintOverrides };
}
