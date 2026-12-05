// Opt-in action-ledger extras (plan G4.3): per session, which tests ran and which files
// were touched, for receipts and the claim checker (claims.mjs). Off by default: nothing
// is written until the user runs `config receipts on` (memory_settings `session_extras`).
//
// What a row keeps, and nothing more:
//   session_id the host's opaque session id
//   kind       "test" | "file" | "git"
//   label      a fixed label from a closed list, never typed text:
//                test: "npm test", "pytest", "go test", ... (TEST_COMMANDS below)
//                file: "edit" | "write"
//                git:  "git commit" | "git push" | "gh pr"
//   path_hash  file rows only: 16 hex chars of HMAC-SHA-256 over the project-relative
//              path, keyed by a random per-store salt (so the hash can't be looked up
//              in a table of common paths, or matched across machines); NULL otherwise
// No command arguments, no file names, no contents, no outputs. Rows older than 180
// days are deleted on every write; turning it off deletes every row and the salt.

import { createHmac, randomBytes } from "node:crypto";
import { getSetting, putSetting } from "./l5-tables.mjs";

export const SESSION_EXTRAS_SETTING = "session_extras";
const SALT_SETTING = "session_extras_salt";
export const SESSION_EXTRAS_RETENTION_DAYS = 180;
const DAY_MS = 86_400_000;

/**
 * Schema v7 (numbered, additive, idempotent): the session_extras table.
 * Older versions of the package ignore the table.
 */
export function migrateSessionExtras(raw) {
  const done = () => raw.prepare("SELECT 1 FROM schema_version WHERE version = 7").get();
  if (done()) return;
  raw.transaction(() => {
    if (done()) return;
    raw.exec(`
      CREATE TABLE IF NOT EXISTS session_extras (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        at         TEXT NOT NULL,
        session_id TEXT,
        kind       TEXT NOT NULL,
        label      TEXT NOT NULL,
        path_hash  TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_session_extras_session ON session_extras(session_id, at);
      CREATE INDEX IF NOT EXISTS idx_session_extras_at ON session_extras(at);
      INSERT OR IGNORE INTO schema_version (version) VALUES (7);`);
  }).immediate();
}

export function sessionExtrasEnabled(handle) {
  try {
    return getSetting(handle, SESSION_EXTRAS_SETTING) === "on";
  } catch {
    return false;
  }
}

/** Turn the extras on or off. Off deletes every row and the salt. */
export function setSessionExtras(handle, mode, { now = new Date() } = {}) {
  if (!["on", "off"].includes(mode)) throw new Error("receipts: on or off");
  putSetting(handle, SESSION_EXTRAS_SETTING, mode, { now });
  if (mode === "off") {
    handle.run("DELETE FROM session_extras");
    handle.run("DELETE FROM memory_settings WHERE key = ?", [SALT_SETTING]);
  }
  return mode;
}

function salt(handle, { create = false, now = new Date() } = {}) {
  let s = getSetting(handle, SALT_SETTING);
  if (!s && create) {
    s = randomBytes(16).toString("hex");
    putSetting(handle, SALT_SETTING, s, { now });
  }
  return s || null;
}

/** A path as the project sees it: forward slashes, relative to cwd when inside it, lower-case drive. */
export function normalPath(filePath, cwd = "") {
  let p = String(filePath ?? "").replace(/\\/g, "/").replace(/^\.\//, "");
  const base = String(cwd || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (base && p.startsWith(base + "/")) p = p.slice(base.length + 1);
  return p;
}

/** The keyed hash of a path, or null when the store has no salt yet. */
export function pathKey(handle, filePath, cwd = "", opts = {}) {
  const p = normalPath(filePath, cwd);
  if (!p) return null;
  const s = salt(handle, opts);
  return s ? createHmac("sha256", s).update(p).digest("hex").slice(0, 16) : null;
}

// Test commands, matched on the whole command line and stored only as their label.
// Each pattern anchors on a program at the start of a shell segment.
export const TEST_COMMANDS = Object.freeze([
  ["npm test", /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?:[:\s]|$)/],
  ["node --test", /^node\s+(?:\S+\s+)*--test(?:\s|=|$)/],
  ["npx test runner", /^(?:npx|pnpx|bunx)\s+(?:-y\s+)?(?:jest|vitest|mocha|playwright\s+test|ava|tap)\b/],
  ["jest", /^(?:jest|vitest|mocha|ava)\b/],
  ["pytest", /^(?:pytest|py\.test|(?:python3?|uv\s+run|poetry\s+run)\s+(?:-m\s+)?pytest|tox|nox)\b/],
  ["python unittest", /^python3?\s+-m\s+unittest\b/],
  ["go test", /^go\s+test\b/],
  ["cargo test", /^cargo\s+(?:test|nextest)\b/],
  ["dotnet test", /^dotnet\s+test\b/],
  ["make test", /^make\s+(?:\S+\s+)*(?:test|check)\b/],
  ["maven/gradle test", /^(?:mvn|\.\/mvnw|gradle|\.\/gradlew)\s+(?:\S+\s+)*(?:test|check|verify)\b/],
  ["rspec", /^(?:bundle\s+exec\s+)?(?:rspec|rake\s+test)\b/],
  ["phpunit", /^(?:vendor\/bin\/)?phpunit\b/],
  ["deno test", /^deno\s+test\b/]
]);

const ENV_ASSIGN = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/;
/** Shell segments of a command line (split on ; && || |), env prefixes and cd dropped. */
function segments(command) {
  return String(command ?? "")
    .split(/&&|\|\||;|\||\n/)
    .map((s) => s.trim().replace(ENV_ASSIGN, "").replace(/^(?:sudo|time|nice|command|exec)\s+/, "").trim())
    .filter(Boolean);
}

/** The labels a Bash command earns: test runs and git commit/push. */
export function commandLabels(command) {
  const out = [];
  for (const seg of segments(command)) {
    const t = TEST_COMMANDS.find(([, re]) => re.test(seg));
    if (t) out.push({ kind: "test", label: t[0] });
    const g = /^git\s+(?:-\S+\s+(?:\S+\s+)?)*?(commit|push)\b/.exec(seg);
    if (g) out.push({ kind: "git", label: `git ${g[1]}` });
    if (/^gh\s+pr\s+(?:create|merge)\b/.test(seg)) out.push({ kind: "git", label: "gh pr" });
  }
  return out;
}

export function pruneSessionExtras(handle, { now = new Date(), days = SESSION_EXTRAS_RETENTION_DAYS } = {}) {
  const cutoff = new Date(now.getTime() - days * DAY_MS).toISOString();
  return handle.run("DELETE FROM session_extras WHERE at < ?", [cutoff]).changes ?? 0;
}

/**
 * Record the extras one PostToolUse payload earns when the user opted in.
 * → the rows stored ([] when off or on any error: never blocks a hook)
 */
export function recordSessionExtras(handle, input, { now = new Date() } = {}) {
  try {
    if (!handle || !sessionExtrasEnabled(handle)) return [];
    const tool = String(input?.tool_name ?? "");
    const ti = input?.tool_input ?? {};
    const sessionId = input?.session_id ? String(input.session_id).slice(0, 128) : null;
    const at = now.toISOString();
    const rows = [];
    if (/^(?:Bash|PowerShell|shell|exec_command)$/.test(tool) && typeof ti.command === "string") {
      for (const l of commandLabels(ti.command)) rows.push({ ...l, path_hash: null });
    } else if (/^(?:Edit|Write|MultiEdit|NotebookEdit|apply_patch)$/.test(tool)) {
      const file = ti.file_path || ti.notebook_path || ti.path;
      const h = file ? pathKey(handle, file, input?.cwd, { create: true, now }) : null;
      rows.push({ kind: "file", label: tool === "Write" ? "write" : "edit", path_hash: h });
    }
    for (const r of rows) {
      handle.run("INSERT INTO session_extras (at, session_id, kind, label, path_hash) VALUES (?, ?, ?, ?, ?)",
        [at, sessionId, r.kind, r.label, r.path_hash]);
    }
    if (rows.length) pruneSessionExtras(handle, { now });
    return rows;
  } catch {
    return [];
  }
}

/** One session's receipt: test labels with counts, distinct files touched, git actions. */
export function sessionReceipt(handle, sessionId) {
  const rows = handle.all("SELECT kind, label, path_hash FROM session_extras WHERE session_id IS ? ORDER BY id", [sessionId ?? null]);
  const count = (kind) => {
    const m = new Map();
    for (const r of rows.filter((x) => x.kind === kind)) m.set(r.label, (m.get(r.label) ?? 0) + 1);
    return [...m].map(([label, n]) => ({ label, n }));
  };
  const files = new Set(rows.filter((r) => r.kind === "file").map((r) => r.path_hash ?? "?"));
  return { sessionId: sessionId ?? null, tests: count("test"), git: count("git"), filesTouched: files.size, rows: rows.length };
}

/** The most recent sessions with extras, newest first. */
export function recentSessions(handle, limit = 5) {
  return handle.all("SELECT session_id, MAX(at) AS last FROM session_extras GROUP BY session_id ORDER BY last DESC LIMIT ?", [limit]);
}
