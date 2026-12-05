// Episodic memory: helpers (split out of episodic.mjs, plan H2; episodic.mjs re-exports it).

import path from "node:path";

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/**
 * Normalize a project path into the slug we use as project_slug.
 * Same scheme Claude Code uses for ~/.claude/projects/<encoded>.
 */
export function projectSlug(absPath) {
  return path.normalize(absPath).replace(/[\\/:]/g, "-");
}

/**
 * FTS5 MATCH queries reject quotes/specials. Sanitize by extracting word-ish
 * tokens and OR-ing them. Returns null if nothing usable.
 *
 * @param {string} q
 */
export function sanitizeFtsQuery(q) {
  if (!q) return null;
  const tokens = (q.match(/[\p{L}\p{N}_]{2,}/gu) || []).map(t => `"${t.replace(/"/g, '""')}"`);
  if (tokens.length === 0) return null;
  return tokens.join(" OR ");
}
