// Episodic memory: learnings-read (split out of episodic.mjs, plan H2; episodic.mjs re-exports it).

import { isProjectId, projectClause } from "../projects.mjs";
import { acceptedSql, pendingSql, statusSql } from "../trust.mjs";
import { db } from "./connection.mjs";
import { usefulnessFactor } from "./ranking.mjs";
import { sanitizeFtsQuery } from "./helpers.mjs";

/* ------------------------------------------------------------------ */
/* Visibility (the memory scope contract, plan §M)                     */
/* ------------------------------------------------------------------ */

// Rows held back from every reader: quarantined by status, or by the 3.0
// marker (applied_to 'quarantined…' on an 'active' row).
const NOT_QUARANTINED = (a) => `COALESCE(${a}applied_to, '') NOT LIKE 'quarantined%'`;

/** The project keys a reader is bound to: projectKeys, else [projectSlug], else null (internal listing). */
export function keysOf(opts = {}) {
  if (Array.isArray(opts.projectKeys)) return opts.projectKeys.filter((k) => typeof k === "string" && k);
  if (opts.projectSlug) return [opts.projectSlug];
  return null;
}

/**
 * SQL for "this learning may be served to a reader bound to `keys`".
 *   - a project row: project_slug IN keys
 *   - a row with no project (NULL slug): accepted as global (global_accepted_at
 *     set), or — 3.0's automatic globals, now "global pending" — its session
 *     belongs to one of keys
 *   scope 'project' → project rows; 'global' → accepted globals; 'any' → both.
 * Without keys (internal listings) only the quarantine rule applies.
 *
 * @returns {{sql: string, params: any[]}}
 */
export function learningVisibility(alias, keys, scope = "any") {
  const a = `${alias || "learnings"}.`;
  const notQ = NOT_QUARANTINED(a);
  if (keys === null) return { sql: notQ, params: [] };
  if (keys.length === 0) return { sql: "0", params: [] };
  // By project id, or by slug for rows without one (projects.mjs projectClause, P7.1a).
  const project = projectClause(alias || "learnings", keys);
  const inSession = projectClause("s", keys);
  const own = `(${a}project_slug IS NOT NULL AND ${project.sql})`;
  const accepted = `(${a}project_slug IS NULL AND ${a}global_accepted_at IS NOT NULL)`;
  const pendingHere = `(${a}project_slug IS NULL AND ${a}global_accepted_at IS NULL AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = ${a}session_id AND ${inSession.sql}))`;
  if (scope === "project") return { sql: `${notQ} AND ${own}`, params: [...project.params] };
  if (scope === "global") return { sql: `${notQ} AND ${accepted}`, params: [] };
  return { sql: `${notQ} AND (${own} OR ${accepted} OR ${pendingHere})`, params: [...project.params, ...inSession.params] };
}

/**
 * SQL for the statuses a bound reader is served: accepted rows; with
 * includePending (the pull tools memory_search and memory_get, P5.2) also this
 * project's own pending notes, which the tools label unreviewed. No push
 * surface passes includePending.
 */
export function servedStatus(alias, keys, includePending = false) {
  const a = `${alias || "learnings"}.`;
  if (!includePending || !keys?.length) return { sql: acceptedSql(alias || "learnings"), params: [] };
  const own = projectClause(alias || "learnings", keys);
  return { sql: `(${acceptedSql(alias || "learnings")} OR (${pendingSql(alias || "learnings")} AND ${a}project_slug IS NOT NULL AND ${own.sql}))`, params: [...own.params] };
}

/** SQL for "this user fact may be served to a reader bound to `keys`". */
export function factVisibility(alias, keys) {
  const a = `${alias || "user_facts"}.`;
  if (keys === null) return { sql: "1", params: [] };
  if (keys.length === 0) return { sql: "0", params: [] };
  // A fact names its projects by slug (projects) and, from P7.1a, by id (project_ids);
  // write-only (~) slugs, a project's collided ones, never match.
  const ids = keys.filter(isProjectId);
  const slugs = keys.filter((k) => !isProjectId(k) && !k.startsWith("~"));
  const parts = [`${a}global_accepted_at IS NOT NULL`];
  if (ids.length) parts.push(`EXISTS (SELECT 1 FROM json_each(COALESCE(${a}project_ids, '[]')) WHERE value IN (${ids.map(() => "?").join(",")}))`);
  if (slugs.length) parts.push(`EXISTS (SELECT 1 FROM json_each(COALESCE(${a}projects, '[]')) WHERE value IN (${slugs.map(() => "?").join(",")}))`);
  return { sql: `(${parts.join(" OR ")})`, params: [...ids, ...slugs] };
}

/**
 * BM25 search over learnings via FTS5.
 *
 * @param {string} query                                     - free text
 * @param {{projectKeys?: string[], projectSlug?: string, scope?: 'project'|'global'|'any', limit?: number, status?: string}} [opts]
 * @returns {Promise<Array<{id: number, text: string, evidence: string|null, category: string, confidence: number, project_slug: string|null, created_at: string, score: number}>>}
 */
export async function searchLearnings(query, opts = {}) {
  const handle = await db();
  if (!handle) return [];

  const limit = opts.limit ?? 5;
  const keys = keysOf(opts);

  // FTS5 "MATCH" syntax — escape special chars by quoting tokens
  const safeQuery = sanitizeFtsQuery(query);
  if (!safeQuery) return [];

  // A bound reader sees accepted rows (and, from the pull tools, this project's pending ones).
  const st = keys ? servedStatus("l", keys, opts.includePending) : opts.status && opts.status !== "active" ? { sql: "l.status = ?", params: [opts.status] } : { sql: acceptedSql("l"), params: [] };
  const vis = learningVisibility("l", keys, opts.scope ?? "any");
  const where = `learnings_fts MATCH ? AND ${st.sql} AND ${vis.sql}`;
  const params = [safeQuery, ...st.params, ...vis.params];

  // Freshness decay at rank time (non-destructive): bm25 score × a half-life
  // factor on the most recent of last_verified_at / last_retrieved_at /
  // created_at. 90-day half-life — stale rows lose rank but keep their data.
  // julianday() arithmetic keeps this deterministic SQL, no JS date math.
  // Ranking = BM25 relevance × 90-day freshness half-life × a small derivation
  // factor (directly-stated facts edge out inferred generalizations on ties).
  // Honcho-inspired, fully deterministic — no embeddings.
  // × usefulness (P5.5): 1 + 0.3·u, u in [-1, 1] from memory_feedback — the row's
  // own value for a project lesson; for a cross-project lesson only the reading
  // project's verdicts, so one project can't sink a lesson for every project.
  const fb = usefulnessFactor("l", keys);
  const rows = handle.all(
    `SELECT l.id, l.text, l.evidence, l.category, l.confidence, l.project_slug, l.created_at, l.derivation, ${statusSql("l")} AS status,
            -bm25(learnings_fts) *
              pow(0.5, (julianday('now') - julianday(
                MAX(COALESCE(l.last_verified_at, l.created_at), COALESCE(l.last_retrieved_at, l.created_at))
              )) / 90.0) *
              (CASE WHEN l.derivation = 'inferred' THEN 0.9 ELSE 1.0 END) *
              ${fb.sql}
              AS score
       FROM learnings_fts
       JOIN learnings l ON l.id = learnings_fts.rowid
      WHERE ${where}
      ORDER BY score DESC, l.confidence DESC
      LIMIT ?`,
    [...fb.params, ...params, limit]
  );
  return rows;
}

/**
 * List the most-recent N learnings for a project.
 *
 * @param {{projectSlug?: string, limit?: number, category?: string}} [opts]
 */
export async function listRecentLearnings(opts = {}) {
  const handle = await db();
  if (!handle) return [];
  const limit = opts.limit ?? 10;
  const vis = learningVisibility("", keysOf(opts), opts.scope ?? "any");
  let where = `${acceptedSql()} AND ${vis.sql}`;
  const params = [...vis.params];
  if (opts.category) {
    where += " AND category = ?";
    params.push(opts.category);
  }
  return handle.all(
    `SELECT id, category, text, evidence, confidence, project_slug, created_at
       FROM learnings
      WHERE ${where}
      ORDER BY created_at DESC
      LIMIT ?`,
    [...params, limit]
  );
}

/**
 * Fetch full learnings by id — the "detail" layer of the progressive-disclosure
 * MCP flow (search returns compact IDs → memory_get fetches the full rows for
 * the few the agent kept). Returns un-clipped text + evidence + provenance
 * (session_id, created_at) + evolution counters. Order matches the input ids
 * is not guaranteed; rows come back id-ascending.
 *
 * A bound reader (projectKeys / projectSlug) gets only rows visible to it:
 * an id from another project returns nothing.
 *
 * @param {Array<number|string>} ids
 * @param {{limit?: number, projectKeys?: string[], projectSlug?: string}} [opts]
 * @returns {Promise<Array<object>>}
 */
export async function getLearningsByIds(ids, opts = {}) {
  const handle = await db();
  if (!handle || !Array.isArray(ids)) return [];
  const cap = Math.min(20, Math.max(1, opts.limit ?? 20));
  const clean = [...new Set(ids.map(n => Number(n)).filter(Number.isInteger))].slice(0, cap);
  if (clean.length === 0) return [];
  const placeholders = clean.map(() => "?").join(",");
  const keys = keysOf(opts);
  // Without keys (--allow-cross-project): every project's accepted notes, and with
  // includePending the waiting ones (labelled); never held-back, hidden or rejected ones.
  const vis = learningVisibility("", keys);
  const st = keys ? servedStatus("", keys, opts.includePending) : { sql: opts.includePending ? `(${acceptedSql()} OR ${pendingSql()})` : acceptedSql(), params: [] };
  return handle.all(
    `SELECT id, session_id, project_slug, category, text, evidence, confidence,
            observed_count, retrieval_count, usefulness, tags, applied_to, ${statusSql()} AS status,
            created_at, last_verified_at, derivation
       FROM learnings
      WHERE id IN (${placeholders}) AND ${st.sql} AND ${vis.sql}
      ORDER BY id ASC`,
    [...clean, ...st.params, ...vis.params]
  );
}

/**
 * Timeline around one learning — the "context" layer of progressive disclosure.
 * Resolves the learning's originating session, that session's metadata, and the
 * sibling learnings extracted from the same session (chronological). Lets the
 * agent see "what else was going on when this was learned" before deciding
 * whether to fetch full detail.
 *
 * @param {number|string} id
 * @param {{limit?: number}} [opts]
 * @returns {Promise<{learning: object, session: object|null, neighbors: object[]} | null>}
 */
export async function learningTimeline(id, opts = {}) {
  const handle = await db();
  if (!handle) return null;
  const lid = Number(id);
  if (!Number.isInteger(lid)) return null;
  const limit = Math.min(50, Math.max(1, opts.limit ?? 10));
  const keys = keysOf(opts);
  // Without keys (--allow-cross-project): accepted notes of every project, nothing held back.
  const vis = learningVisibility("", keys);
  const nvis = vis;

  const learning = handle.get(
    `SELECT id, session_id, project_slug, category, text, confidence, created_at
       FROM learnings WHERE id = ? AND ${acceptedSql()} AND ${vis.sql} LIMIT 1`,
    [lid, ...vis.params]
  );
  if (!learning) return null;

  let session = null;
  let neighbors = [];
  if (learning.session_id) {
    session = handle.get(
      `SELECT id, project_slug, started_at, ended_at, digest_status, transcript_path
         FROM sessions WHERE id = ? LIMIT 1`,
      [learning.session_id]
    ) || null;
    neighbors = handle.all(
      `SELECT id, category, text, confidence, created_at
         FROM learnings
        WHERE session_id = ? AND id != ? AND ${acceptedSql()} AND ${nvis.sql}
        ORDER BY created_at ASC, id ASC
        LIMIT ?`,
      [learning.session_id, lid, ...nvis.params, limit]
    );
  }
  return { learning, session, neighbors };
}

/**
 * File-aware recall: find learnings whose `tags` reference a given file. The
 * digest pipeline tags each learning with the files in play that session
 * (normalized to forward slashes), so this matches either the full normalized
 * path or just the basename. Deterministic LIKE over the JSON-serialized tags
 * column — no FTS tokenizer surprises on paths with dots/slashes.
 *
 * @param {string} file                              - path or basename
 * @param {{projectSlug?: string, scope?: 'project'|'global'|'any', limit?: number, status?: string}} [opts]
 * @returns {Promise<Array<object>>}
 */
export async function searchLearningsByFile(file, opts = {}) {
  const handle = await db();
  if (!handle || !file) return [];
  const limit = opts.limit ?? 5;
  const status = opts.status ?? "active";
  const norm = String(file).replace(/\\/g, "/").trim();
  if (!norm) return [];
  const base = norm.split("/").pop();

  const keys = keysOf(opts);
  const vis = learningVisibility("", keys, opts.scope ?? "any");
  // LIKE wildcards in the path are literal ("%" must not match every tagged row).
  const lit = (v) => v.replace(/[\\%_]/g, (c) => "\\" + c);
  const byStatus = keys || status === "active" ? acceptedSql() : "status = ?";
  const where = `tags IS NOT NULL AND (tags LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\') AND ${byStatus} AND ${vis.sql}`;
  const params = [`%${lit(norm)}%`, `%"${lit(base)}"%`, ...(keys || status === "active" ? [] : [status]), ...vis.params];

  return handle.all(
    `SELECT id, category, text, evidence, confidence, project_slug, created_at, tags
       FROM learnings
      WHERE ${where}
      ORDER BY confidence DESC, created_at DESC
      LIMIT ?`,
    [...params, limit]
  );
}
