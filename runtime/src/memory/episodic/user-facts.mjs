// Episodic memory: user-facts (split out of episodic.mjs, plan H2; episodic.mjs re-exports it).

import { learningContentHash } from "../sqlite.mjs";
import { redactSecrets } from "../../security/secret-patterns.mjs";
import { idOfKeys, slugOfKeys } from "../projects.mjs";
import { acceptedSql } from "../trust.mjs";
import { db } from "./connection.mjs";
import { VERDICT_VALUE } from "./ranking.mjs";
import { factVisibility, keysOf, learningVisibility } from "./learnings-read.mjs";
import { projectSlug } from "./helpers.mjs";

/**
 * Observe a user-profile fact. Upserts on content_hash: a re-observation
 * bumps observed_count + confidence and appends the project slug to the
 * provenance list. Facts observed in ≥2 distinct projects are surfaced by
 * `ad memory consolidate` as promotion candidates.
 *
 * @param {{
 *   category: string,        // 'identity' | 'preference' | 'tool' | 'anti-preference'
 *   text: string,
 *   evidence?: string,
 *   confidence?: number,
 *   sessionId?: string,
 *   projectSlug?: string
 * }} fact
 * @returns {Promise<{ id: number | null, observed: number, projects: string[] } | null>}
 */
export async function observeUserFact(input) {
  // Agent-written text never becomes a fact about the user.
  if (input.origin === "agent") return null;
  const handle = await db();
  if (!handle) return null;
  const fact = { ...input, text: redactSecrets(input.text).text, evidence: redactSecrets(input.evidence).text };
  const contentHash = learningContentHash(fact.text);
  const now = new Date().toISOString();

  const existing = handle.get(
    `SELECT id, observed_count, projects, confidence, status, accepted_by FROM user_facts
      WHERE content_hash = ? AND status IN ('active', 'pending') LIMIT 1`,
    [contentHash]
  );

  if (existing) {
    let projects = [];
    try { projects = JSON.parse(existing.projects || "[]"); } catch { /* reset */ }
    // A fact's projects are where it is served. An accepted fact stays where the user
    // accepted it: seeing it in another project counts, but only review widens it
    // (ad memory promote). A pending fact isn't served anywhere yet.
    const accepted = existing.status === "active" && existing.accepted_by;
    if (fact.projectSlug && !projects.includes(fact.projectSlug) && !accepted) projects.push(fact.projectSlug);
    handle.run(
      `UPDATE user_facts
          SET observed_count = observed_count + 1,
              confidence = MIN(0.95, confidence + 0.05),
              last_observed_at = ?,
              projects = ?
        WHERE id = ?`,
      [now, JSON.stringify(projects), existing.id]
    );
    return { id: existing.id, observed: existing.observed_count + 1, projects };
  }

  const projects = fact.projectSlug ? [fact.projectSlug] : [];
  const r = handle.run(
    `INSERT INTO user_facts (category, text, evidence, confidence, source_session, observed_count, last_observed_at, projects, content_hash, origin, status)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 'pending')`,
    [
      fact.category,
      fact.text,
      fact.evidence || null,
      fact.confidence ?? 0.5,
      fact.sessionId || null,
      now,
      JSON.stringify(projects),
      contentHash,
      fact.origin === "user" ? "user" : "unknown"
    ]
  );
  return { id: r.lastInsertRowid, observed: 1, projects };
}

/**
 * Top active user facts for SessionStart injection (tiny budget).
 *
 * @param {{ limit?: number }} [opts]
 */
export async function topUserFacts({ limit = 5, projectKeys, projectSlug } = {}) {
  const handle = await db();
  if (!handle) return [];
  const vis = factVisibility("", keysOf({ projectKeys, projectSlug }));
  return handle.all(
    `SELECT id, category, text, confidence, observed_count
       FROM user_facts WHERE ${acceptedSql()} AND ${vis.sql}
      ORDER BY confidence DESC, observed_count DESC
      LIMIT ?`,
    [...vis.params, limit]
  );
}

/** Learnings and user facts visible to a reader bound to projectKeys (memory_stats). */
export async function projectStats({ projectKeys }) {
  const handle = await db();
  if (!handle) return null;
  const keys = keysOf({ projectKeys }) ?? [];
  const lv = learningVisibility("", keys);
  const fv = factVisibility("", keys);
  return {
    learnings: handle.get(`SELECT COUNT(*) AS n FROM learnings WHERE ${acceptedSql()} AND ${lv.sql}`, lv.params).n,
    facts: handle.get(`SELECT COUNT(*) AS n FROM user_facts WHERE ${acceptedSql()} AND ${fv.sql}`, fv.params).n,
  };
}

/**
 * User facts visible to a reader bound to projectKeys (the MCP
 * `user_facts_list` tool): facts observed in one of those projects, or
 * accepted as global.
 */
export async function listUserFacts({ projectKeys, limit = 20 } = {}) {
  const handle = await db();
  if (!handle) return [];
  const vis = factVisibility("", keysOf({ projectKeys }) ?? []);
  return handle.all(
    `SELECT id, category, text, confidence, observed_count, last_observed_at
       FROM user_facts WHERE ${acceptedSql()} AND ${vis.sql}
      ORDER BY confidence DESC, observed_count DESC LIMIT ?`,
    [...vis.params, limit]
  );
}

/**
 * Record usefulness feedback on a learning the reader can see. An id from
 * another project (or a held-back row) changes nothing.
 *
 * usefulness is a running average in [-1, 1]: useful=+1, stale=-0.5, wrong=-1.
 *
 * @param {{id:number|string, verdict:"useful"|"stale"|"wrong", projectKeys:string[]}} opts
 * @returns {Promise<{changed:boolean}>}
 */
export async function recordFeedback({ id, verdict, projectKeys }) {
  const handle = await db();
  const lid = Number(id);
  if (!handle || !Number.isInteger(lid)) return { changed: false };
  const delta = VERDICT_VALUE[verdict] ?? 0;
  if (!delta) return { changed: false };
  const keys = keysOf({ projectKeys }) ?? [];
  const vis = learningVisibility("", keys);
  const row = handle.get(`SELECT id, project_slug FROM learnings WHERE id = ? AND ${acceptedSql()} AND ${vis.sql}`, [lid, ...vis.params]);
  if (!row) return { changed: false };
  // Every verdict is kept per calling project (P5.5); a project lesson's own value
  // moves too: the first verdict sets it, later ones average in.
  try {
    handle.run("INSERT INTO feedback (project_slug, project_id, learning_id, verdict) VALUES (?, ?, ?, ?)", [slugOfKeys(keys), idOfKeys(keys), lid, verdict]);
  } catch {
    // a store without the table (older schema): the row's value still moves below
  }
  if (row.project_slug !== null) {
    handle.run(
      `UPDATE learnings
          SET usefulness = CASE WHEN usefulness IS NULL THEN ? ELSE (usefulness + ?) / 2.0 END,
              last_verified_at = CASE WHEN ? > 0 THEN ? ELSE last_verified_at END
        WHERE id = ?`,
      [delta, delta, delta, new Date().toISOString(), lid]
    );
  }
  return { changed: true };
}

