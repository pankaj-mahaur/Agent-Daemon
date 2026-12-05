// Episodic memory: ranking (split out of episodic.mjs, plan H2; episodic.mjs re-exports it).

import { projectClause } from "../projects.mjs";

export const VERDICT_VALUE = Object.freeze({ useful: 1, stale: -0.5, wrong: -1 });

/** SQL for the ranking factor 1 + 0.3·u (0.7 … 1.3); see searchLearnings. */
export function usefulnessFactor(alias, keys) {
  const a = `${alias}.`;
  const verdicts = `CASE f.verdict WHEN 'useful' THEN 1.0 WHEN 'stale' THEN -0.5 WHEN 'wrong' THEN -1.0 END`;
  const here = keys?.length ? projectClause("f", keys) : null;
  const globalU = here ? { sql: `(SELECT AVG(${verdicts}) FROM feedback f WHERE f.learning_id = ${a}id AND ${here.sql})`, params: [...here.params] } : { sql: "NULL", params: [] };
  return {
    sql: `(1 + 0.3 * MAX(-1.0, MIN(1.0, COALESCE(CASE WHEN ${a}project_slug IS NULL THEN ${globalU.sql} ELSE ${a}usefulness END, 0))))`,
    params: globalU.params,
  };
}
