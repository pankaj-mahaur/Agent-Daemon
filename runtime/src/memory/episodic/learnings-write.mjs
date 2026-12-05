// Episodic memory: learnings-write (split out of episodic.mjs, plan H2; episodic.mjs re-exports it).

import { learningContentHash, normKey, scopedContentHash } from "../sqlite.mjs";
import { redactSecrets } from "../../security/secret-patterns.mjs";
import { projectIdOf } from "../projects.mjs";
import { db } from "./connection.mjs";

/* ------------------------------------------------------------------ */
/* Learnings                                                           */
/* ------------------------------------------------------------------ */

/**
 * Honcho-inspired derivation tier, computed deterministically from category.
 * Honcho types observations as explicit / deductive / inductive via an LLM; we
 * collapse the two inferred kinds into 'inferred' because telling deductive
 * from inductive reliably needs an LLM (truth over a fake 3-way split). The one
 * generalized category we emit is 'pattern' ("we always X", conventions) →
 * 'inferred'; everything else is a directly-stated fact → 'explicit'.
 *
 * @param {string} category
 * @returns {'explicit'|'inferred'}
 */
export function deriveTier(category) {
  return category === "pattern" ? "inferred" : "explicit";
}

/**
 * Insert one learning row. Returns the new id, or null if the driver isn't loaded.
 *
 * @param {{
 *   sessionId?: string,
 *   projectSlug?: string,
 *   category: string,                 // 'correction' | 'pattern' | 'gotcha' | 'tool' | 'preference' | 'fact' | 'confirmation'
 *   text: string,
 *   evidence?: string,
 *   confidence?: number,
 *   tags?: string[],
 *   appliedTo?: string                // 'memory.md' | 'skill:debug-triage' | etc.
 * }} learning
 * @returns {Promise<number | null>}
 */
export async function insertLearning(learning) {
  const handle = await db();
  if (!handle) return null;
  return writeLearning(handle, learning);
}

/**
 * One note per project (P5.2): the same note already in the learning's project
 * (by norm_key, or by its text under the plain or the project-scoped hash) is a
 * re-observation — the strongest confirmation signal we get — so it is
 * reinforced instead of stored again. A new project row gets a content hash
 * scoped to its project, so the same text in another project is its own row.
 * Returns the new id, or null (a re-observation; callers count inserts by it).
 */
export function writeLearning(handle, raw) {
  const l = redactLearning(raw);
  // A note that records its folder takes that folder's project id (not the slug's).
  if (!l.projectId && l.projectSlug && l.projectPath) l.projectId = projectIdOf(l.projectPath);
  const nk = normKey(l.text);
  const same = sameNote(handle, l.projectSlug, l.text, nk, l.projectId);
  if (same) {
    // Seeing a note again never accepts it: only the review service does (trust.mjs).
    // An agent saying something again is no confirmation: only other origins reinforce.
    if (l.origin !== "agent") reinforceById(handle, same.id);
    return null;
  }
  // Scoped by the project id when the writer knows it (P7.1a), so two folders that
  // share a slug never share a note; else by the slug, as before.
  const contentHash = scopedContentHash(l.projectId || l.projectSlug, l.text);
  // INSERT OR IGNORE: a 3.0 row holding this text under the plain hash
  // collides on the partial unique index `idx_learnings_content_hash` (OR
  // IGNORE because SQLite's UPSERT can't target a partial index).
  const result = handle.run(INSERT_LEARNING_SQL, learningRow(l, contentHash, nk));
  if (!result.changes) {
    if (l.origin !== "agent") reinforceLearning(handle, contentHash);
    return null;
  }
  return result.lastInsertRowid;
}

/**
 * The row holding this note in `projectKey` (null = global), or null. With a project
 * id: that project's rows, and rows of the slug that have no id yet.
 */
export function sameNote(handle, projectKey, text, nk = normKey(text), projectId = null) {
  try {
    if (projectId) {
      return handle.get(
        `SELECT id, status, origin, capture_ref FROM learnings
          WHERE (project_id = ? OR (project_id IS NULL AND project_slug IS ?)) AND (norm_key = ? OR content_hash IN (?, ?, ?)) ORDER BY id LIMIT 1`,
        [projectId, projectKey || null, nk, learningContentHash(text), scopedContentHash(projectKey, text), scopedContentHash(projectId, text)]
      ) ?? null;
    }
    return handle.get(
      `SELECT id, status, origin, capture_ref FROM learnings
        WHERE project_slug IS ? AND (norm_key = ? OR content_hash IN (?, ?)) ORDER BY id LIMIT 1`,
      [projectKey || null, nk, learningContentHash(text), scopedContentHash(projectKey, text)]
    ) ?? null;
  } catch {
    return null; // a store without the P5.2 columns: the unique index still deduplicates
  }
}

// Every learning write redacts secrets in text, evidence and tags first.
// status: 'pending' (waits for the user in review; the default) or 'quarantined'
// (held back: injection screen, secrets). Only the review service accepts a note
// (memory/review-service.mjs), so no writer here stores 'active': older ad, which
// reads status = 'active', would serve it unreviewed.
const INSERT_LEARNING_SQL = `INSERT OR IGNORE INTO learnings
  (session_id, project_slug, category, text, evidence, confidence, tags, applied_to, content_hash, derivation, status, origin, quarantine_reason, promote_request, norm_key, capture_ref, project_path, project_id, provenance)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const LEARNING_STATUSES = new Set(["pending", "quarantined"]);
// Where a note came from (L5 decision 14). Only user-prompt (a first-party typed prompt)
// and user-cli (CLI remember with the review token) are the user's proven words; every
// other value, and an unknown one (stored NULL), is not.
export const PROVENANCES = Object.freeze(["user-prompt", "prompt", "headless", "user-cli", "agent", "buffered", "digest", "tool", `import`, "transcript", "instruction-file"]); // `import` in backticks: the package closure scanner reads a quoted "import" as a module specifier

function redactLearning(l) {
  const r = (s) => (typeof s === "string" ? redactSecrets(s).text : s);
  return { ...l, text: r(l.text), evidence: r(l.evidence), tags: Array.isArray(l.tags) ? l.tags.map(r) : l.tags };
}

function learningRow(l, contentHash, nk) {
  return [
    l.sessionId || null,
    l.projectSlug || null,
    l.category,
    l.text,
    l.evidence || null,
    l.confidence ?? 0.5,
    l.tags ? JSON.stringify(l.tags) : null,
    l.appliedTo || null,
    contentHash,
    deriveTier(l.category),
    LEARNING_STATUSES.has(l.status) ? l.status : "pending",
    ["user", "agent", "unknown"].includes(l.origin) ? l.origin : null,
    l.quarantineReason || null,
    l.promoteRequest || null,
    nk,
    typeof l.captureRef === "string" && l.captureRef ? redactSecrets(l.captureRef.slice(0, 160)).text : null,
    l.projectPath || null,
    // A project row whose writer knows the id; else the insert trigger fills it from the slug.
    l.projectSlug && typeof l.projectId === "string" && l.projectId.startsWith("prj_") ? l.projectId : null,
    PROVENANCES.includes(l.provenance) ? l.provenance : null,
  ];
}

function reinforceById(handle, id) {
  handle.run(
    `UPDATE learnings SET confidence = MIN(0.95, confidence + 0.1), observed_count = observed_count + 1, last_verified_at = ?
      WHERE id = ? AND status IN ('active', 'pending')`,
    [new Date().toISOString(), id]
  );
}

/**
 * Bump confidence + observed_count on a re-observed learning (content-hash
 * collision). Confidence saturates at 0.95 — certainty stays earned, never
 * absolute.
 *
 * @param {import("../sqlite.mjs").Db} handle
 * @param {string} contentHash
 */
function reinforceLearning(handle, contentHash) {
  try {
    handle.run(
      `UPDATE learnings
          SET confidence = MIN(0.95, confidence + 0.1),
              observed_count = observed_count + 1,
              last_verified_at = ?
        WHERE content_hash = ? AND status IN ('active', 'pending')`,
      [new Date().toISOString(), contentHash]
    );
  } catch { /* evolution columns missing on a pre-migration DB — best-effort */ }
}

/**
 * Insert many learnings inside a single transaction.
 *
 * @param {Parameters<typeof insertLearning>[0][]} learnings
 * @returns {Promise<number[]>}
 */
export async function insertLearnings(learnings) {
  const handle = await db();
  if (!handle) return [];
  const ids = [];
  handle.transaction(() => {
    for (const raw of learnings) ids.push(writeLearning(handle, raw));
  });
  return ids;
}
