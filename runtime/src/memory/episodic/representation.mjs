// Episodic memory: representation (split out of episodic.mjs, plan H2; episodic.mjs re-exports it).

import { acceptedSql } from "../trust.mjs";
import { db } from "./connection.mjs";
import { factVisibility, keysOf, learningVisibility } from "./learnings-read.mjs";
import { projectSlug } from "./helpers.mjs";

/**
 * Build a deterministic "how this user works" representation — the no-LLM
 * analog of Honcho's dialectic/representation. Rolls up cross-project
 * `user_facts` plus high-confidence project learnings (preferring directly
 * stated 'explicit' facts) into a small structured profile. Pure data; callers
 * render + neutralize via representationToMarkdown.
 *
 * @param {{ projectSlug?: string, factLimit?: number, learningLimit?: number, scope?: "any"|"global" }} [opts]
 *   scope "global" (session start, L6): global notes only; this project's come through the brief, tagged
 * @returns {Promise<{identity:string[],preferences:string[],tools:string[],conventions:string[],gotchas:string[],counts:object,ids:number[]}|null>}
 */
export async function buildUserRepresentation({ projectSlug, projectKeys, factLimit = 8, learningLimit = 12, scope = "any" } = {}) {
  const handle = await db();
  if (!handle) return null;
  const keys = keysOf({ projectKeys, projectSlug });

  // scope "global" (L6): global facts only, and a note the agent asked to forget is never
  // sent untagged here.
  const fvis = scope === "global" ? { sql: "global_accepted_at IS NOT NULL", params: [] } : factVisibility("", keys);
  const inUse = scope === "global" ? "(status = 'active' AND accepted_by IS NOT NULL)" : acceptedSql();
  const facts = handle.all(
    `SELECT category, text FROM user_facts WHERE ${inUse} AND ${fvis.sql}
      ORDER BY confidence DESC, observed_count DESC LIMIT ?`,
    [...fvis.params, factLimit]
  );

  const vis = learningVisibility("", keys, scope);
  const where = `${inUse} AND confidence >= 0.6 AND ${vis.sql}`;
  const params = [...vis.params];
  // Explicit (stated) facts first, then by confidence + reinforcement.
  const learnings = handle.all(
    `SELECT id, category, text FROM learnings
      WHERE ${where}
      ORDER BY (CASE WHEN derivation = 'explicit' THEN 1 ELSE 0 END) DESC,
               confidence DESC, observed_count DESC
      LIMIT ?`,
    [...params, learningLimit]
  );

  const profile = { identity: [], preferences: [], tools: [], conventions: [], gotchas: [], counts: {} };
  for (const f of facts) {
    if (f.category === "identity") profile.identity.push(f.text);
    else if (f.category === "tool") profile.tools.push(f.text);
    else if (f.category === "anti-preference") profile.preferences.push(`avoid: ${f.text}`);
    else profile.preferences.push(f.text);            // preference / project
  }
  for (const l of learnings) {
    if (l.category === "tool") profile.tools.push(l.text);
    else if (l.category === "gotcha") profile.gotchas.push(l.text);
    else if (l.category === "pattern" || l.category === "decision") profile.conventions.push(l.text);
    else profile.preferences.push(l.text);            // correction / fact / confirmation
  }
  for (const k of ["identity", "preferences", "tools", "conventions", "gotchas"]) {
    profile[k] = [...new Set(profile[k])].slice(0, 6);  // dedup + cap each bucket
  }
  profile.counts = { facts: facts.length, learnings: learnings.length };
  // The learnings actually kept (a duplicate or a capped bucket drops some).
  const kept = new Set([...profile.preferences, ...profile.tools, ...profile.conventions, ...profile.gotchas]);
  profile.ids = learnings.filter((l) => kept.has(l.text)).map((l) => l.id);
  profile.items = learnings.filter((l) => kept.has(l.text)).map((l) => ({ id: l.id, text: l.text }));

  const total = profile.identity.length + profile.preferences.length +
                profile.tools.length + profile.conventions.length + profile.gotchas.length;
  return total > 0 ? profile : null;
}

/**
 * Render a representation profile to markdown. `compact` produces one line per
 * non-empty bucket (for the SessionStart budget); full produces a section per
 * bucket. Pass `neutralize` (e.g. sanitize.neutralizeText) so transcript-derived
 * text can't break out at the injection surface.
 *
 * @param {ReturnType<typeof buildUserRepresentation> extends Promise<infer T> ? T : never} profile
 * @param {{ compact?: boolean, neutralize?: (s: string) => string }} [opts]
 * @returns {string}
 */
export function representationToMarkdown(profile, { compact = false, neutralize = (s) => s } = {}) {
  if (!profile) return "";
  const clean = (t) => neutralize(String(t)).replace(/\s+/g, " ").trim();
  const sections = [
    ["Identity", profile.identity],
    ["Prefers", profile.preferences],
    ["Tools", profile.tools],
    ["Conventions", profile.conventions],
    ["Watch out", profile.gotchas]
  ];
  const lines = [];
  for (const [label, items] of sections) {
    if (!items || items.length === 0) continue;
    const shown = compact ? items.slice(0, 3) : items;
    if (compact) {
      lines.push(`- **${label}:** ${shown.map(clean).join("; ")}`);
    } else {
      lines.push(`### ${label}`);
      for (const t of shown) lines.push(`- ${clean(t)}`);
    }
  }
  return lines.join("\n");
}
