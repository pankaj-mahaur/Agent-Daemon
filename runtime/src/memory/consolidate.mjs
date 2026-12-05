// Memory consolidation — the Hermes-style evolution pass (`ad memory consolidate`).
//
// Deterministic, no LLM. Three sweeps over the learnings table:
//   1. Near-duplicate merge candidates: same category + project scope, token
//      Jaccard ≥ 0.8 → proposal to keep the highest-confidence survivor and
//      mark the rest superseded (observed_count summed onto the survivor).
//   2. Stale-archive candidates: not retrieved or verified in 90 days AND
//      confidence < 0.4 → proposal to archive.
//   3. Contradiction candidates (conservative): two active learnings in the
//      same category+project where one is the negation of the other
//      ("X" vs "not/never/don't X") → flagged for review.
//
// NOTHING auto-applies. Every finding becomes a proposal markdown in
// <cwd>/.agent-daemon/proposed/ gated by `ad review` — the user stays the
// acceptance gate. `--apply` executes accepted merge/archive actions from a
// previously reviewed run (used by review tooling later).

import fs from "node:fs/promises";
import path from "node:path";
import { db } from "./episodic.mjs";
import { createHash } from "node:crypto";
import { acceptedSql } from "./trust.mjs";
import { hasAnchorTables, reanchor } from "./anchors/tables.mjs";
import { isReviewToken, supersedeLearnings, archiveStale } from "./review-service.mjs";
import { recordEvent } from "./l5-tables.mjs";

const JACCARD_THRESHOLD = 0.8;
const STALE_DAYS = 90;
const STALE_CONFIDENCE = 0.4;
const MAX_CLUSTER_SCAN = 2000;  // most-recent rows scanned per run — keeps the pass O(bounded)

const NEGATION_RE = /\b(not|never|don'?t|no longer|avoid|stop)\b/i;

/**
 * Porter-free token set (lowercased word chars ≥3 long).
 * @param {string} text
 * @returns {Set<string>}
 */
function tokens(text) {
  return new Set((String(text).toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) || []));
}

function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * Run the consolidation analysis.
 *
 * @param {{ projectSlug?: string | null, handle?: object }} [opts] - limit to one project (null/undefined = all)
 * @returns {Promise<{
 *   driver: boolean,
 *   scanned: number,
 *   mergeClusters: Array<{ survivor: object, duplicates: object[], similarity: number }>,
 *   staleCandidates: object[],
 *   contradictions: Array<{ a: object, b: object }>
 * }>}
 */
export async function analyzeConsolidation(opts = {}) {
  // opts.handle: an open store (the hygiene pass, tests); else the default one.
  const handle = opts.handle ?? await db();
  if (!handle) return { driver: false, scanned: 0, mergeClusters: [], staleCandidates: [], contradictions: [] };

  let where = `${acceptedSql()} AND COALESCE(applied_to, '') NOT LIKE 'quarantined%'`;
  const params = [];
  if (opts.projectSlug) {
    where += " AND project_slug = ?";
    params.push(opts.projectSlug);
  }

  const rows = handle.all(
    `SELECT id, project_slug, category, text, confidence, observed_count,
            retrieval_count, last_retrieved_at, last_verified_at, created_at
       FROM learnings
      WHERE ${where}
      ORDER BY created_at DESC
      LIMIT ?`,
    [...params, MAX_CLUSTER_SCAN]
  );

  // 1. Near-duplicate clusters within (category, project_slug) groups.
  const groups = new Map();
  for (const r of rows) {
    const key = `${r.category}|${r.project_slug || ""}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...r, _tokens: tokens(r.text) });
  }

  const mergeClusters = [];
  const clustered = new Set();
  for (const group of groups.values()) {
    for (let i = 0; i < group.length; i++) {
      if (clustered.has(group[i].id)) continue;
      const cluster = [group[i]];
      for (let j = i + 1; j < group.length; j++) {
        if (clustered.has(group[j].id)) continue;
        const sim = jaccard(group[i]._tokens, group[j]._tokens);
        if (sim >= JACCARD_THRESHOLD) cluster.push({ ...group[j], _sim: sim });
      }
      if (cluster.length > 1) {
        // Survivor: highest confidence, tie-break most-observed then oldest (stable id)
        const sorted = [...cluster].sort((a, b) =>
          b.confidence - a.confidence ||
          (b.observed_count || 1) - (a.observed_count || 1) ||
          a.id - b.id
        );
        const survivor = sorted[0];
        const duplicates = sorted.slice(1);
        for (const c of cluster) clustered.add(c.id);
        mergeClusters.push({
          survivor: strip(survivor),
          duplicates: duplicates.map(strip),
          similarity: Math.min(...duplicates.map(d => d._sim ?? 1))
        });
      }
    }
  }

  // 2. Stale candidates.
  const staleCutoff = new Date(Date.now() - STALE_DAYS * 86400000).toISOString();
  // L7 D2: a learning with a rule is in use (its rule stops commands): never stale.
  const ruled = new Set();
  try {
    for (const r of handle.all("SELECT DISTINCT learning_id AS id FROM rules WHERE learning_id IS NOT NULL")) ruled.add(r.id);
  } catch {
    // an older store with no rules table
  }
  const staleCandidates = rows
    .filter(r =>
      !ruled.has(r.id) &&
      r.confidence < STALE_CONFIDENCE &&
      (r.last_retrieved_at || r.created_at) < staleCutoff &&
      (r.last_verified_at || r.created_at) < staleCutoff &&
      !clustered.has(r.id)
    )
    .map(strip);

  // 3. Conservative contradictions: one text negates the other within a group.
  const contradictions = [];
  for (const group of groups.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i], b = group[j];
        const aNeg = NEGATION_RE.test(a.text);
        const bNeg = NEGATION_RE.test(b.text);
        if (aNeg === bNeg) continue;  // both plain or both negated — not our pattern
        const pos = aNeg ? b : a;
        const neg = aNeg ? a : b;
        const negStripped = tokens(neg.text.replace(NEGATION_RE, " "));
        if (jaccard(pos._tokens, negStripped) >= 0.7) {
          contradictions.push({ a: strip(pos), b: strip(neg) });
        }
      }
    }
  }

  return { driver: true, scanned: rows.length, mergeClusters, staleCandidates, contradictions };
}

function strip(row) {
  const { _tokens, _sim, ...rest } = row;
  return rest;
}

/**
 * Write proposal markdowns for an analysis. Returns paths written.
 *
 * @param {Awaited<ReturnType<typeof analyzeConsolidation>>} analysis
 * @param {{ cwd: string, dryRun?: boolean }} opts
 * @returns {Promise<string[]>}
 */
export async function writeConsolidationProposals(analysis, { cwd, dryRun }) {
  const proposedDir = path.join((await import("./project-dir.mjs")).projectDataDir(cwd), "proposed");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const paths = [];

  const renderRow = (r) =>
    `  - [id ${r.id}] (conf ${Number(r.confidence).toFixed(2)}, seen ${r.observed_count || 1}×, retrieved ${r.retrieval_count || 0}×) ${r.text.slice(0, 160)}`;

  if (analysis.mergeClusters.length > 0) {
    const lines = [
      "# Proposal — memory-consolidate (merge near-duplicates)",
      "",
      `_Generated: ${new Date().toISOString()}_`,
      "",
      `${analysis.mergeClusters.length} duplicate cluster(s) found (token similarity ≥ ${JACCARD_THRESHOLD}).`,
      "Accepting merges each cluster: survivor keeps the summed observed_count; duplicates become status=superseded.",
      ""
    ];
    for (const c of analysis.mergeClusters) {
      lines.push(`## Cluster (similarity ${(c.similarity * 100).toFixed(0)}%)`);
      lines.push("", "KEEP:", renderRow(c.survivor), "", "SUPERSEDE:");
      for (const d of c.duplicates) lines.push(renderRow(d));
      lines.push("");
    }
    lines.push("## Action", "", "Apply with: `ad memory consolidate --apply-merges` — or reject by deleting this file.", "");
    const p = path.join(proposedDir, `memory-consolidate-merges-${stamp}.md`);
    if (!dryRun) {
      await fs.mkdir(proposedDir, { recursive: true });
      await fs.writeFile(p, lines.join("\n"), "utf8");
    }
    paths.push(p);
  }

  if (analysis.staleCandidates.length > 0) {
    const lines = [
      "# Proposal — memory-consolidate (archive stale learnings)",
      "",
      `_Generated: ${new Date().toISOString()}_`,
      "",
      `${analysis.staleCandidates.length} learning(s) below confidence ${STALE_CONFIDENCE} with no retrieval/verification in ${STALE_DAYS} days:`,
      "",
      ...analysis.staleCandidates.map(renderRow),
      "",
      "## Action",
      "",
      "Apply with: `ad memory consolidate --apply-stale` — or reject by deleting this file.",
      ""
    ];
    const p = path.join(proposedDir, `memory-consolidate-stale-${stamp}.md`);
    if (!dryRun) {
      await fs.mkdir(proposedDir, { recursive: true });
      await fs.writeFile(p, lines.join("\n"), "utf8");
    }
    paths.push(p);
  }

  if (analysis.contradictions.length > 0) {
    const lines = [
      "# Proposal — memory-consolidate (possible contradictions)",
      "",
      `_Generated: ${new Date().toISOString()}_`,
      "",
      "These pairs look like one learning negates the other. Review and either",
      "mark one superseded (edit its status), merge them into a corrected fact,",
      "or delete this file if both are valid in context.",
      ""
    ];
    for (const { a, b } of analysis.contradictions) {
      lines.push("## Pair", "", renderRow(a), renderRow(b), "");
    }
    const p = path.join(proposedDir, `memory-consolidate-contradictions-${stamp}.md`);
    if (!dryRun) {
      await fs.mkdir(proposedDir, { recursive: true });
      await fs.writeFile(p, lines.join("\n"), "utf8");
    }
    paths.push(p);
  }

  return paths;
}

/**
 * Execute merge actions: survivor absorbs observed_count, duplicates →
 * status=superseded + superseded_by pointer. Used by --apply-merges after a
 * reviewed proposal.
 *
 * @param {Awaited<ReturnType<typeof analyzeConsolidation>>} analysis
 * @returns {Promise<number>} rows superseded
 */
export async function applyMerges(analysis, token) {
  const handle = await db();
  if (!handle) return 0;
  // Retiring accepted notes is the review service's (a review token, like an accept).
  const { supersedeLearnings } = await import("./review-service.mjs");
  return supersedeLearnings(handle, token, analysis.mergeClusters);
}

/**
 * Execute stale-archive actions (status='archived').
 *
 * @param {Awaited<ReturnType<typeof analyzeConsolidation>>} analysis
 * @returns {Promise<number>} rows archived
 */
export async function applyStaleArchive(analysis, token) {
  const handle = await db();
  if (!handle) return 0;
  const { archiveStale } = await import("./review-service.mjs");
  return archiveStale(handle, token, analysis.staleCandidates.map((r) => r.id));
}

// ── Hygiene (G2.3) ──────────────────────────────────────────────────────────
// Kept in this file (not modules of their own) so the memory package closure stays in budget.
// The hygiene pass (FINAL-PLAN G2.3): what tidying accepted memory would do, as grouped
// proposals the user accepts one group at a time (`ad memory hygiene`).
//
//   consolidate      one group per near-duplicate cluster (consolidate.mjs): keep the
//                    survivor, mark the rest superseded by it. The rows stay (status
//                    'superseded', superseded_by → survivor) and a 'reviewed' event
//                    records the merge, so where a note came from is never lost.
//   anchors-changed  notes whose code anchor (G2.2) says the code they name changed:
//                    re-anchor them on the code as it is now, or archive them.
//   anchors-detached notes whose code is gone: archive them.
//   expired          accepted notes past their valid_until: archive them.
//
// Reading the groups changes nothing. Applying one needs a review token (review-service:
// the user's own terminal, never the agent's shell), and every write goes through the
// review service's own functions. A group's id is a hash of its kind and note ids, so an
// accept by id applies only the group the user saw; a group that changed since is gone.


export const KINDS = Object.freeze(["consolidate", "anchors-changed", "anchors-detached", "expired"]);

/** The choices of each kind; the first is the default the prompt names. */
export const ACTIONS = Object.freeze({
  consolidate: ["merge"],
  "anchors-changed": ["reanchor", "archive"],
  "anchors-detached": ["archive"],
  expired: ["archive"],
});

export const ACTION_TEXT = Object.freeze({
  merge: "keep the first note, mark the others superseded by it (kept for history)",
  reanchor: "the notes still hold: anchor them on the code as it is now",
  archive: "archive the notes (no longer recalled, still listed)",
});

const TITLE = Object.freeze({
  consolidate: "Near-duplicate notes",
  "anchors-changed": "Notes whose code changed",
  "anchors-detached": "Notes whose code is gone",
  expired: "Notes past their expiry date",
});

const groupId = (kind, ids) => `${kind}-${createHash("sha256").update(`${kind}:${ids.join(",")}`).digest("hex").slice(0, 8)}`;

const note = (r) => ({ id: r.id, text: String(r.text ?? ""), confidence: r.confidence ?? null, observed_count: r.observed_count ?? 1 });

function group(kind, notes, extra = {}) {
  return { id: groupId(kind, notes.map((n) => n.id)), kind, title: TITLE[kind], actions: [...ACTIONS[kind]], notes, ...extra };
}

/**
 * The grouped proposals for one project (projectSlug) or every project (null). Reads only.
 * → Promise<Array<{ id, kind, title, actions, notes: [{id, text, confidence, observed_count}], survivor? }>>
 */
export async function hygieneGroups(handle, { projectSlug = null, now = Date.now() } = {}) {
  if (!handle) return [];
  const groups = [];
  const analysis = await analyzeConsolidation({ handle, projectSlug });
  // A note in a merge cluster waits for that group (its survivor may be archived next run, alone);
  // a note with a rule is never archived (L7 D2).
  const skip = ruledIds(handle);
  for (const c of analysis.mergeClusters) {
    for (const x of [c.survivor, ...c.duplicates]) skip.add(x.id);
    groups.push(group("consolidate", [c.survivor, ...c.duplicates].map(note), { survivor: c.survivor.id, similarity: c.similarity }));
  }
  const scope = projectSlug ? " AND l.project_slug = ?" : "";
  const params = projectSlug ? [projectSlug] : [];
  const accepted = acceptedSql("l");
  if (hasAnchorTables(handle)) {
    let rows = [];
    try {
      rows = handle.all(
        `SELECT l.id, l.text, l.confidence, l.observed_count, MAX(CASE a.status WHEN 'detached' THEN 2 ELSE 1 END) AS worst
           FROM learnings l JOIN learning_anchors a ON a.learning_id = l.id
          WHERE a.status IN ('changed','detached') AND ${accepted}${scope}
          GROUP BY l.id ORDER BY l.id`,
        params
      );
    } catch {
      // unreadable anchors: no anchor groups this time
    }
    rows = rows.filter((r) => !skip.has(r.id));
    const changed = rows.filter((r) => r.worst === 1).map(note);
    const detached = rows.filter((r) => r.worst === 2).map(note);
    if (changed.length) groups.push(group("anchors-changed", changed));
    if (detached.length) groups.push(group("anchors-detached", detached));
  }
  const expired = handle.all(
    `SELECT l.id, l.text, l.confidence, l.observed_count FROM learnings l
      WHERE l.valid_until IS NOT NULL AND l.valid_until <> '' AND l.valid_until < ? AND ${accepted}${scope} ORDER BY l.id`,
    [new Date(now).toISOString(), ...params]
  ).filter((r) => !skip.has(r.id)).map(note);
  if (expired.length) groups.push(group("expired", expired));
  return groups;
}

/**
 * Apply one accepted group. token: a review token (throws without one). action: one of
 * the group's actions (default its first). → rows changed.
 */
export function applyHygieneGroup(handle, token, g, action = g?.actions?.[0], { now = new Date() } = {}) {
  if (!isReviewToken(token)) throw new Error("hygiene: applying a group needs a review token (ad memory hygiene accept, in your own terminal)");
  if (!g || !ACTIONS[g.kind]?.includes(action)) throw new Error(`hygiene: "${action}" is not a choice for ${g?.kind ?? "this group"}`);
  // Re-read each note now: a group was listed before the prompt, and an earlier group of
  // this run (or another terminal) may have changed it. Only notes still active count, and a
  // note with a rule is never archived (L7 D2); events name only the rows that changed.
  const active = new Set(handle.all(
    `SELECT id FROM learnings WHERE status = 'active' AND accepted_by IS NOT NULL AND id IN (${g.notes.map(() => "?").join(",")})`,
    g.notes.map((x) => x.id)
  ).map((r) => r.id));
  let n = 0;
  handle.transaction(() => {
    if (action === "merge") {
      const survivor = g.notes.find((x) => x.id === g.survivor);
      const duplicates = g.notes.filter((x) => x.id !== g.survivor && active.has(x.id));
      if (!survivor || !active.has(survivor.id) || !duplicates.length) return;
      n = supersedeLearnings(handle, token, [{ survivor, duplicates }]);
      for (const d of duplicates) recordEvent(handle, { kind: "reviewed", learningId: d.id, actor: "review", detail: { hygiene: "consolidate", superseded_by: survivor.id }, at: now });
      return;
    }
    let ids = g.notes.map((x) => x.id).filter((id) => active.has(id));
    if (action === "reanchor") {
      n = reanchor(handle, ids);
    } else {
      const ruled = ruledIds(handle);
      ids = ids.filter((id) => !ruled.has(id));
      n = archiveStale(handle, token, ids);
    }
    for (const id of ids) recordEvent(handle, { kind: "reviewed", learningId: id, actor: "review", detail: { hygiene: g.kind, action }, at: now });
  });
  return n;
}

function ruledIds(handle) {
  try {
    return new Set(handle.all("SELECT DISTINCT learning_id AS id FROM rules WHERE learning_id IS NOT NULL").map((r) => r.id));
  } catch {
    return new Set(); // an older store with no rules table
  }
}

/** One line for the review checklist when hygiene groups wait, else null. */
export async function hygieneHint(handle, projectSlug, command = (v) => `ad ${v}`) {
  try {
    const groups = await hygieneGroups(handle, { projectSlug });
    if (!groups.length) return null;
    return `Memory hygiene: ${groups.length} group${groups.length === 1 ? "" : "s"} to tidy (duplicates, stale code anchors, expired notes): ${command("memory hygiene")}`;
  } catch {
    return null;
  }
}

// `ad memory hygiene [--json] [--all-projects]` lists the grouped hygiene proposals
// (above); reading changes nothing. `ad memory hygiene accept [<group id>...]` asks
// for the review token (your own terminal) and then for each group: nothing applies until
// you say yes to that group.


const clip = (s, n = 100) => {
  const t = String(s ?? "").replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

function show(out, g, i) {
  out(`${i + 1}. ${g.title} [${g.id}] (${g.notes.length} note${g.notes.length === 1 ? "" : "s"})`);
  for (const n of g.notes.slice(0, 8)) out(`     #${n.id}${g.survivor === n.id ? " (keep)" : ""}  ${clip(n.text)}`);
  if (g.notes.length > 8) out(`     … and ${g.notes.length - 8} more`);
  out(`     accept: ${g.actions.map((a) => `${a} — ${ACTION_TEXT[a]}`).join("; or ")}`);
}

/**
 * o: { handle, projectSlug, json, accept, ids, out, ask, getToken, command, afterApply }
 *   getToken: () => Promise<{token}|{refused}>; afterApply(token): rebuild what follows
 *   the notes (the rules snapshot). → exit code.
 */
export async function hygieneMain(o) {
  const out = o.out ?? ((l) => console.log(l));
  const command = o.command ?? ((v) => `ad ${v}`);
  const groups = await hygieneGroups(o.handle, { projectSlug: o.projectSlug ?? null });
  if (!o.accept) {
    if (o.json) {
      out(JSON.stringify({ groups }, null, 2));
      return 0;
    }
    if (!groups.length) {
      out("Memory hygiene: nothing to tidy.");
      return 0;
    }
    out(`Memory hygiene: ${groups.length} group${groups.length === 1 ? "" : "s"} proposed. Nothing changes until you accept a group.`);
    groups.forEach((g, i) => show(out, g, i));
    out(`Decide in your own terminal: ${command("memory hygiene accept")} [group id ...]`);
    return 0;
  }
  const wanted = (o.ids ?? []).filter(Boolean);
  const picked = wanted.length ? groups.filter((g) => wanted.includes(g.id)) : groups;
  const missing = wanted.filter((id) => !groups.some((g) => g.id === id));
  for (const id of missing) out(`No group ${id} now (the notes changed since it was listed); run ${command("memory hygiene")} again.`);
  if (!picked.length) {
    if (!missing.length) out("Memory hygiene: nothing to tidy.");
    return missing.length ? 1 : 0;
  }
  const gate = await o.getToken();
  if (!gate?.token) {
    out(`${command("memory hygiene accept")}: ${gate?.refused ?? "not your own terminal"}`);
    return 2;
  }
  let applied = 0;
  for (const [i, g] of picked.entries()) {
    show(out, g, i);
    const choices = g.actions.length === 1 ? `[y/N]` : `[${g.actions.map((a) => a[0]).join("/")}/N]`;
    const a = String((await o.ask(`   Apply? ${choices} `)) ?? "").trim().toLowerCase();
    const action = g.actions.length === 1 ? (a === "y" || a === "yes" ? g.actions[0] : null) : g.actions.find((x) => a && (x === a || x[0] === a)) ?? null;
    if (!action) {
      out("   skipped");
      continue;
    }
    const n = applyHygieneGroup(o.handle, gate.token, g, action);
    applied++;
    out(`   ${action}: ${n} note${n === 1 ? "" : "s"} changed`);
  }
  if (applied && o.afterApply) await o.afterApply(gate.token);
  out(`Memory hygiene: ${applied} of ${picked.length} group${picked.length === 1 ? "" : "s"} applied.`);
  return 0;
}
