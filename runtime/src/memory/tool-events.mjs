// Opt-in tool-event log (plan G2.0): which tool ran, its command family and a hashed
// path glob, so later checks (G4.2's claim checker) can ask "did a test command run
// this turn?" without keeping what was typed. Off by default: nothing is written until
// the user runs `config tool-events on` (memory_settings `tool_events`).
//
// What a row keeps, and nothing more:
//   tool       the tool's name (Bash, Edit, Write, ...), [A-Za-z0-9_.:-], 64 chars max
//   family     the command's program name only ("npm", "git", "pytest"), never its
//              arguments, flags, paths or env assignments; "other" when it doesn't look
//              like a plain program name. Three subcommands are kept, as their own
//              family, because a commit or push claim needs them (G4.2): "git commit",
//              "git push", "gh pr" (one extra row per such step of a chained command)
//   path_hash  16 hex chars of SHA-256 over the file's glob (its folder and extension,
//              "src/memory/*.mjs"; "<outside>/*.md" outside the project), never the
//              file name; NULL without a path
//   session_id the host's opaque session id, to group a turn
// Rows older than 180 days are deleted on every write and by pruneToolEvents().

import { createHash } from "node:crypto";
import path from "node:path";
import { getSetting, putSetting } from "./l5-tables.mjs";

export const TOOL_EVENTS_SETTING = "tool_events";
export const TOOL_EVENTS_RETENTION_DAYS = 180;
// When this store first recorded "git commit" / "git push" / "gh pr" as their own family.
// A bare "git" / "gh" row from before then may have been a commit or a push (legacy row).
export const SUBCOMMANDS_SINCE_SETTING = "tool_events_subcommands_since";
const DAY_MS = 86_400_000;

/**
 * Schema v6 (numbered, additive, idempotent): the tool_events table and its index.
 * Older versions of the package ignore the table.
 * @param {any} raw
 */
export function migrateToolEvents(raw) {
  const done = () => raw.prepare("SELECT 1 FROM schema_version WHERE version = 6").get();
  if (done()) return;
  raw.transaction(() => {
    if (done()) return;
    raw.exec(`
      CREATE TABLE IF NOT EXISTS tool_events (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        at         TEXT NOT NULL,
        session_id TEXT,
        tool       TEXT NOT NULL,
        family     TEXT,
        path_hash  TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_tool_events_at ON tool_events(at);
      CREATE INDEX IF NOT EXISTS idx_tool_events_session ON tool_events(session_id, at);
      INSERT OR IGNORE INTO schema_version (version) VALUES (6);`);
  }).immediate();
}

/** Whether the user turned the log on (anything but an exact "on" reads as off). */
export function toolEventsEnabled(handle) {
  try {
    return getSetting(handle, TOOL_EVENTS_SETTING) === "on";
  } catch {
    return false;
  }
}

/** When subcommand families began here (ISO), or null: every older row is a legacy row. */
export function subcommandsSince(handle) {
  try {
    return getSetting(handle, SUBCOMMANDS_SINCE_SETTING) ?? null;
  } catch {
    return null;
  }
}

/** Turn the log on or off. Off also deletes every row already kept. */
export function setToolEvents(handle, mode, { now = new Date() } = {}) {
  if (!["on", "off"].includes(mode)) throw new Error("tool events: on or off");
  putSetting(handle, TOOL_EVENTS_SETTING, mode, { now });
  if (mode === "off") handle.run("DELETE FROM tool_events");
  return mode;
}

const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const WRAPPERS = new Set(["sudo", "env", "time", "nice", "nohup", "command", "exec", "npx", "bunx", "pnpx"]);

/** The program name of a shell command: no arguments, no path, no env values. */
export function commandFamily(command) {
  const tokens = String(command ?? "").trim().split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < tokens.length && (ENV_ASSIGN.test(tokens[i]) || WRAPPERS.has(tokens[i]))) i++;
  const first = tokens[i];
  if (!first) return tokens.length ? "other" : null;
  // A flag here may take a value ("sudo -u alice"): never guess past it.
  if (first.startsWith("-")) return "other";
  const name = first.replace(/^["']|["']$/g, "").split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
  return /^[a-z0-9][a-z0-9._+-]{0,31}$/.test(name) ? name : "other";
}

// The only subcommands a family may carry: never any other word of the command.
const SUBCOMMANDS = { git: new Set(["commit", "push"]), gh: new Set(["pr"]) };
// git's global options that take a value as the next word.
const VALUE_OPTS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);

/** "git commit" | "git push" | "gh pr" for one simple command, or null. */
function subFamily(segment) {
  const fam = commandFamily(segment);
  const subs = SUBCOMMANDS[fam];
  if (!subs) return null;
  const tokens = segment.trim().split(/\s+/).filter(Boolean);
  let i = tokens.findIndex((t) => t.replace(/^["']|["']$/g, "").split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "") === fam) + 1;
  if (i <= 0) return null;
  while (i < tokens.length && tokens[i].startsWith("-")) i += VALUE_OPTS.has(tokens[i]) ? 2 : 1;
  const sub = tokens[i];
  if (!sub || !subs.has(sub)) return null;
  // "gh pr view" is no push: only a PR being opened or merged counts.
  if (fam === "gh" && !["create", "merge"].includes(tokens[i + 1])) return null;
  return `${fam} ${sub}`;
}

/**
 * The families one shell command records: its program (commandFamily, refined to
 * "git commit" / "git push" / "gh pr" when that is the first step) and any of those three
 * later in a chain ("git add -A && git commit -m x"). First entry = the row's family.
 */
export function commandFamilies(command) {
  const base = commandFamily(command);
  if (!base) return [];
  // Quoted text and heredoc bodies are data, never steps ("echo 'x; git push'").
  const bare = String(command)
    .replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?\n\s*\2\s*(?:\n|$)/g, "\n")
    .replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''");
  const steps = bare.split(/&&|\|\||[;|\n]/);
  const out = [subFamily(steps[0]) ?? base];
  for (const s of steps.slice(1)) {
    const f = subFamily(s);
    if (f && !out.includes(f)) out.push(f);
  }
  return out;
}

/** The glob a path falls under: its folder (relative to cwd when inside it) and extension. */
export function pathGlob(filePath, cwd = "") {
  if (!filePath) return null;
  let p = String(filePath).replace(/\\/g, "/");
  const base = String(cwd || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (base && p.startsWith(base + "/")) p = p.slice(base.length + 1);
  else if (/^(\/|[A-Za-z]:\/|~)/.test(p)) p = `<outside>/${path.posix.basename(p)}`; // no folder outside the project
  const dir = path.posix.dirname(p);
  const ext = path.posix.extname(p).toLowerCase();
  return `${dir === "." ? "" : dir + "/"}*${ext}`;
}

export const hashGlob = (glob) => (glob ? createHash("sha256").update(glob).digest("hex").slice(0, 16) : null);

function cleanTool(tool) {
  const t = String(tool ?? "").slice(0, 64);
  return /^[A-Za-z0-9_.:-]+$/.test(t) ? t : null;
}

/** Delete rows past retention. → rows deleted */
export function pruneToolEvents(handle, { now = new Date(), days = TOOL_EVENTS_RETENTION_DAYS } = {}) {
  const cutoff = new Date(now.getTime() - days * DAY_MS).toISOString();
  return handle.run("DELETE FROM tool_events WHERE at < ?", [cutoff]).changes ?? 0;
}

/**
 * Record one tool call when the user opted in. Returns the stored row, or null (off,
 * no usable tool name, or any store error: the log never blocks a hook).
 */
export function recordToolEvent(handle, { tool, command = null, filePath = null, cwd = "", sessionId = null, now = new Date() } = {}) {
  try {
    if (!handle || !toolEventsEnabled(handle)) return null;
    const name = cleanTool(tool);
    if (!name) return null;
    const families = command ? commandFamilies(command) : [];
    const row = {
      at: now.toISOString(),
      session_id: sessionId ? String(sessionId).slice(0, 128) : null,
      tool: name,
      family: families[0] ?? null,
      path_hash: hashGlob(pathGlob(filePath, cwd))
    };
    handle.transaction(() => {
      if (!getSetting(handle, SUBCOMMANDS_SINCE_SETTING)) putSetting(handle, SUBCOMMANDS_SINCE_SETTING, row.at, { now });
      handle.run("INSERT INTO tool_events (at, session_id, tool, family, path_hash) VALUES (?, ?, ?, ?, ?)",
        [row.at, row.session_id, row.tool, row.family, row.path_hash]);
      for (const f of families.slice(1))
        handle.run("INSERT INTO tool_events (at, session_id, tool, family, path_hash) VALUES (?, ?, ?, ?, NULL)", [row.at, row.session_id, row.tool, f]);
    });
    pruneToolEvents(handle, { now });
    return row;
  } catch {
    return null;
  }
}

/** The hook side: map a PostToolUse payload to recordToolEvent. */
export function toolEventFromHook(input) {
  const ti = input?.tool_input ?? {};
  return {
    tool: input?.tool_name,
    command: typeof ti.command === "string" ? ti.command : null,
    filePath: ti.file_path || ti.notebook_path || ti.path || null,
    cwd: input?.cwd || "",
    sessionId: input?.session_id || null
  };
}
