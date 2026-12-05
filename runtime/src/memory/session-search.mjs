// Opt-in session search (plan G3.2): the prompts you typed in your own Claude Code and
// Codex sessions, kept as redacted snippets you can search from this project. Off by
// default: nothing is read or kept until the user runs `memory sessions on` in their own
// terminal (memory_settings `session_search`).
//
// What a row keeps, and nothing more:
//   project_id  the project the session ran in (searches stay inside it unless asked)
//   host        "claude" or "codex"
//   session_id  the host's opaque session id
//   source_id   the prompt's own id in the transcript (indexing twice adds nothing)
//   at          when the prompt was typed
//   snippet     the prompt, secrets masked with the shared secret patterns, the home
//               folder written as ~, at most SNIPPET_CHARS characters; a prompt that
//               still looks like a secret after masking is not kept at all
// Agent replies, tool calls and tool output are never read. Rows older than 90 days are
// deleted on every index and search. Turning the search off, or `memory sessions delete`,
// wipes the rows with SQLite's secure_delete on, then VACUUMs and truncates the WAL, so the
// deleted text does not stay in free pages.

import { createHash } from "node:crypto";
import os from "node:os";
import { getSetting, putSetting } from "./l5-tables.mjs";
import { redactForExport } from "./learnings-file.mjs";

export const SESSION_SEARCH_SETTING = "session_search";
export const SESSION_INDEXED_SETTING = "session_search_indexed_at";
export const SESSION_RETENTION_DAYS = 90;
export const SNIPPET_CHARS = 600;
const DAY_MS = 86_400_000;

export { migrateSessionSearch } from "./sqlite.mjs";

/** The project as one FTS token, so the index itself narrows a search to the project. */
export const scopeToken = (projectId) => `p${createHash("sha256").update(String(projectId)).digest("hex").slice(0, 16)}`;

/** Whether the user turned session search on (anything but an exact "on" reads as off). */
export function sessionSearchEnabled(handle) {
  try {
    return getSetting(handle, SESSION_SEARCH_SETTING) === "on";
  } catch {
    return false;
  }
}

/** Turn session search on or off. Off wipes every snippet (secureDeleteSessions). → {mode, deleted, compacted} */
export function setSessionSearch(handle, mode, { now = new Date() } = {}) {
  if (!["on", "off"].includes(mode)) throw new Error("session search: on or off");
  putSetting(handle, SESSION_SEARCH_SETTING, mode, { now });
  return mode === "off" ? { mode, ...secureDeleteSessions(handle) } : { mode, deleted: 0, compacted: true };
}

/** A prompt as it may be kept: secrets masked, home as ~, clipped; null when not keepable. */
export function snippetOf(text, { home = os.homedir() } = {}) {
  const t = redactForExport(String(text ?? ""), { home });
  if (!t) return null;
  return t.length > SNIPPET_CHARS ? `${t.slice(0, SNIPPET_CHARS - 1)}…` : t;
}

/** Run fn with secure_delete on, restoring the connection's earlier setting. */
function withSecureDelete(raw, fn) {
  // Plain PRAGMA statements: both drivers (better-sqlite3, node:sqlite) run them.
  const prior = Object.values(raw.prepare("PRAGMA secure_delete").get() ?? {})[0];
  raw.exec("PRAGMA secure_delete = ON");
  try {
    return fn();
  } finally {
    raw.exec(`PRAGMA secure_delete = ${Number(prior) === 1 ? "ON" : "OFF"}`);
  }
}

/**
 * Delete rows past retention, with secure_delete on and the FTS index merged so the
 * expired text is not left in free pages or old index segments. → rows deleted
 */
export function pruneSessions(handle, { now = new Date(), days = SESSION_RETENTION_DAYS } = {}) {
  const cutoff = new Date(now.getTime() - days * DAY_MS).toISOString();
  return withSecureDelete(handle.raw, () => {
    const n = handle.run("DELETE FROM session_snippets WHERE at < ?", [cutoff]).changes ?? 0;
    if (n) handle.raw.exec("INSERT INTO session_snippets_fts(session_snippets_fts) VALUES ('optimize')");
    return n;
  });
}

/**
 * Wipe snippets (one project's, or all) so the text is gone from the file: secure_delete
 * zeroes freed content, the FTS index is merged so no old segment keeps a term, VACUUM
 * rewrites the file and the WAL is truncated. → {deleted, compacted}
 */
export function secureDeleteSessions(handle, { projectId = null } = {}) {
  const raw = handle.raw;
  const n = withSecureDelete(raw, () => {
    const d = projectId
      ? handle.run("DELETE FROM session_snippets WHERE project_id = ?", [projectId]).changes
      : handle.run("DELETE FROM session_snippets").changes;
    // The next index reads every transcript again (within retention).
    handle.run("DELETE FROM memory_settings WHERE key = ? OR key LIKE ?", projectId ? [`${SESSION_INDEXED_SETTING}:${projectId}`, ""] : [SESSION_INDEXED_SETTING, `${SESSION_INDEXED_SETTING}:%`]);
    raw.exec("INSERT INTO session_snippets_fts(session_snippets_fts) VALUES ('optimize')");
    return d ?? 0;
  });
  try {
    raw.exec("VACUUM");
    raw.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    return { deleted: n, compacted: true };
  } catch {
    // Another connection holds the file: rows are gone and freed pages were zeroed, but
    // the file was not rewritten; the caller says so and a re-run finishes it.
    return { deleted: n, compacted: false };
  }
}

/**
 * Add the typed prompts of this project's transcripts (newer than the last index, within
 * retention). Does nothing while search is off.
 * @param {object} handle
 * @param {{projectId:string, cwd:string, env?:object, home?:string, now?:Date,
 *   list?:Function, read?:Function}} o  list/read: history.mjs listSources/readPrompts (tests inject)
 * → {added, skipped} | null when off
 */
export async function indexSessions(handle, o) {
  if (!sessionSearchEnabled(handle)) return null;
  const now = o.now ?? new Date();
  const home = o.home ?? os.homedir();
  const H = o.list && o.read ? null : await import("../mistakes/history.mjs");
  const list = o.list ?? H.listSources;
  const read = o.read ?? H.readPrompts;
  pruneSessions(handle, { now });
  const cutoff = now.getTime() - SESSION_RETENTION_DAYS * DAY_MS;
  const key = `${SESSION_INDEXED_SETTING}:${o.projectId}`;
  const last = Number(getSetting(handle, key)) || 0;
  const mark = Date.now();
  const src = list({ env: o.env, home, cwd: o.cwd });
  const fresh = (f) => f.mtimeMs >= Math.max(last, cutoff);
  const sources = { ...src, claude: { ...src.claude, files: src.claude.files.filter(fresh) }, codex: { ...src.codex, files: src.codex.files.filter(fresh) } };
  const { prompts } = read(sources);
  let added = 0;
  let skipped = 0;
  const ins = handle.raw.prepare("INSERT OR IGNORE INTO session_snippets (project_id, host, session_id, source_id, at, snippet, scope) VALUES (?, ?, ?, ?, ?, ?, ?)");
  handle.raw.transaction(() => {
    for (const p of prompts) {
      if (!p?.id || !Number.isFinite(p.ts) || p.ts < cutoff) continue;
      const snippet = snippetOf(p.text, { home });
      if (!snippet) {
        skipped++;
        continue;
      }
      added += ins.run(o.projectId, p.host === "codex" ? "codex" : "claude", p.session ? String(p.session).slice(0, 128) : null, String(p.id), new Date(p.ts).toISOString(), snippet, scopeToken(o.projectId)).changes;
    }
  })();
  // The time the files were listed: a prompt written while reading is read next time.
  putSetting(handle, key, String(Math.min(mark, now.getTime())), { now });
  return { added, skipped };
}

/** Words of a query as an FTS5 AND query, or null. */
export function ftsQuery(q) {
  const tokens = String(q ?? "").match(/[\p{L}\p{N}_]{2,}/gu) ?? [];
  return tokens.length ? `snippet : (${tokens.slice(0, 12).map((t) => `"${t}"`).join(" ")})` : null;
}

/**
 * Search snippets, newest first: this project's only, unless allProjects. → rows {host, session_id, at, project_id, text}
 * Returns [] while search is off.
 */
export function searchSessions(handle, { query, projectId, allProjects = false, limit = 20, now = new Date() } = {}) {
  if (!sessionSearchEnabled(handle)) return [];
  const q = ftsQuery(query);
  if (!q || (!allProjects && !projectId)) return [];
  const cutoff = new Date(now.getTime() - SESSION_RETENTION_DAYS * DAY_MS).toISOString();
  const n = Math.max(1, Math.min(100, Number(limit) || 20));
  // Newest first: FTS5 walks its index in rowid order and stops at the limit.
  const match = allProjects ? q : `scope : ${scopeToken(projectId)} AND ${q}`;
  const scope = allProjects ? "" : "AND s.project_id = ?";
  const params = allProjects ? [match, cutoff, n] : [match, cutoff, projectId, n];
  return handle.all(
    `SELECT s.host, s.session_id, s.at, s.project_id,
            snippet(session_snippets_fts, 0, '[', ']', '…', 16) AS text
       FROM session_snippets_fts f JOIN session_snippets s ON s.id = f.rowid
      WHERE session_snippets_fts MATCH ? AND s.at >= ? ${scope}
      ORDER BY f.rowid DESC
      LIMIT ?`, params);
}

/** Counts for the status line. */
export function sessionStats(handle, { projectId } = {}) {
  const all = handle.get("SELECT COUNT(*) AS n FROM session_snippets")?.n ?? 0;
  const here = projectId ? handle.get("SELECT COUNT(*) AS n FROM session_snippets WHERE project_id = ?", [projectId])?.n ?? 0 : 0;
  return { all, here };
}
