// A store written by a newer ad (schema version above this one's) is never opened,
// migrated or written: open() rejects with StoreNewerError (AD_STORE_NEWER), the MCP
// record path saves to the project's journal instead, and doctor names the fix.
// Temp HOME and AD_ROOT only.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ad-newer-"));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.env.AD_ROOT = path.join(HOME, ".agent-daemon");
process.env.AGENT_DAEMON_DISABLE_SWEEP = "1";
for (const k of ["AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "AD_HOOK_NO_MIGRATE", "AD_WORKER"]) delete process.env[k];
after(() => fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }));

const { open, SCHEMA_VERSION, StoreNewerError } = await import("../src/memory/sqlite.mjs");

const NEWER = SCHEMA_VERSION + 1;
const digest = (p) => createHash("sha256").update(fs.readFileSync(p)).digest("hex");

/** A store at NEWER: built current, a version row added, a table a newer ad dropped. */
async function newerStore(dbPath) {
  const db = await open({ dbPath, noMigrate: false });
  db.raw.exec(`INSERT INTO schema_version (version) VALUES (${NEWER})`);
  db.raw.exec("DROP TABLE IF EXISTS retrieval_events");
  db.raw.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  for (const x of ["-wal", "-shm"]) fs.rmSync(dbPath + x, { force: true });
}

test("open() refuses a newer store and changes nothing", async () => {
  const dbPath = path.join(HOME, "a", "episodic.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  await newerStore(dbPath);
  const before = digest(dbPath);
  await assert.rejects(open({ dbPath, noMigrate: false }), (e) => {
    assert.ok(e instanceof StoreNewerError);
    assert.equal(e.code, "AD_STORE_NEWER");
    assert.equal(e.version, NEWER);
    assert.equal(e.expected, SCHEMA_VERSION);
    return true;
  });
  assert.equal(digest(dbPath), before, "the store's bytes are unchanged");
  // The in-connection check (the race past the read-only one) also refuses.
  await assert.rejects(open({ dbPath, noMigrate: false, skipPrecheck: true }), { code: "AD_STORE_NEWER" });
});

test("a newer ad can't upgrade the store between open()'s version check and its first write", async () => {
  const dbPath = path.join(HOME, "race", "episodic.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  (await open({ dbPath, noMigrate: false })).close();
  const { DatabaseSync } = await import("node:sqlite");
  let other = null;
  const db = await open({
    dbPath,
    noMigrate: false,
    // The same SQLite library as the other connection: two copies in one process don't see each other's locks.
    prefer: "node:sqlite",
    afterVersionRead: () => {
      // Another process, mid-open: it tries to stamp the store newer right now.
      const c = new DatabaseSync(dbPath, { timeout: 0 });
      try {
        c.exec(`INSERT INTO schema_version (version) VALUES (${NEWER})`);
        other = "wrote";
      } catch (e) {
        other = String(e?.message);
      } finally {
        c.close();
      }
    }
  });
  db.close();
  assert.match(other, /locked|busy/i, "the version check holds the write lock until the migrations are done");
});

test("concurrent openers of the same version all succeed", async () => {
  const dbPath = path.join(HOME, "many", "episodic.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const dbs = await Promise.all(Array.from({ length: 6 }, () => open({ dbPath, noMigrate: false })));
  for (const d of dbs) d.close();
});

test("doctor shows the store is newer than this ad", async () => {
  const root = path.join(HOME, "doc-root");
  fs.mkdirSync(root, { recursive: true });
  await newerStore(path.join(root, "episodic.db"));
  const { doctor } = await import("../src/memory-install/doctor.mjs");
  const lines = [];
  const code = await doctor({ root, home: HOME, env: { ...process.env, AD_ROOT: root }, cwd: HOME, json: true, out: (l) => lines.push(l) });
  assert.equal(code, 1);
  const checks = JSON.parse(lines.join(""));
  const row = checks.find((c) => c.code === "db.schema");
  assert.ok(row, "a db.schema row");
  assert.equal(row.ok, false);
  assert.match(row.note, /store is newer than this ad.*update ad/);
});

test("an MCP record on a newer store goes to the project's journal", async () => {
  const dbPath = path.join(HOME, "mcp", "episodic.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  await newerStore(dbPath);
  const before = digest(dbPath);
  process.env.AD_MEMORY_DB = dbPath;
  const project = path.join(HOME, "work", "app");
  fs.mkdirSync(project, { recursive: true });
  const { captureExplicit, createLimiter } = await import("../src/memory/capture.mjs");
  const { readJournal } = await import("../src/hooks/journal.mjs");
  const scope = { kind: "project", keys: ["app"], dir: project, source: "test" };
  const r = await captureExplicit({ kind: "learning", fields: { text: "the build uses pnpm workspaces", kind: "decision" }, scope, mode: "tools", limiter: createLimiter() });
  assert.equal(r.status, "journaled");
  const j = await readJournal({ cwd: project });
  assert.ok(j.entries.some((e) => e.text === "the build uses pnpm workspaces"));
  assert.equal(digest(dbPath), before, "the store's bytes are unchanged");
  delete process.env.AD_MEMORY_DB;
});

test("on a newer store the journal fallback keeps the store's rules: duplicates, the limiter, hooks active, the note's kind and files", async () => {
  const dbPath = path.join(HOME, "rules", "episodic.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  // Hooks ran here a minute ago (heartbeat), then a newer ad took the store.
  const db = await open({ dbPath, noMigrate: false });
  db.run("INSERT INTO capture_heartbeats (host, project_slug, capture_ref, last_seen) VALUES (?, ?, ?, ?)", ["claude-code", "rules-app", null, new Date(Date.now() - 60_000).toISOString()]);
  db.close();
  await newerStore(dbPath);
  process.env.AD_MEMORY_DB = dbPath;
  const project = path.join(HOME, "work", "rules-app");
  fs.mkdirSync(project, { recursive: true });
  const { captureExplicit, createLimiter } = await import("../src/memory/capture.mjs");
  const { readJournal } = await import("../src/hooks/journal.mjs");
  const scope = { kind: "project", keys: ["rules-app"], dir: project, source: "test" };
  try {
    const auto = await captureExplicit({ kind: "learning", fields: { text: "hooks already capture this note", kind: "gotcha" }, scope, host: "claude-code", mode: "auto", limiter: createLimiter() });
    assert.equal(auto.status, "hooks-active");
    const fields = { text: "deploys go through the staging branch first", kind: "decision", files: ["deploy/ci.yml"] };
    const a = await captureExplicit({ kind: "learning", fields, scope, mode: "tools", limiter: createLimiter() });
    assert.equal(a.status, "journaled");
    const b = await captureExplicit({ kind: "learning", fields, scope, mode: "tools", limiter: createLimiter() });
    assert.equal(b.status, "duplicate");
    const none = { take: () => false };
    const c = await captureExplicit({ kind: "learning", fields: { text: "another note past the save limit", kind: "pattern" }, scope, mode: "tools", limiter: none });
    assert.equal(c.status, "rate-limited");
    const j = await readJournal({ cwd: project });
    assert.equal(j.entries.length, 1);
    assert.equal(j.entries[0].type, "decision");
    assert.ok(j.entries[0].tags.includes("deploy/ci.yml"));
  } finally {
    delete process.env.AD_MEMORY_DB;
  }
});

test("a drain outside the hooks leaves the journal whole on a newer store", async () => {
  const dbPath = path.join(HOME, "drain", "episodic.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  await newerStore(dbPath);
  const project = path.join(HOME, "work", "drain-app");
  fs.mkdirSync(project, { recursive: true });
  const { appendLearnings, readJournal } = await import("../src/hooks/journal.mjs");
  await appendLearnings({ cwd: project, entries: [{ type: "pattern", text: "a note waiting for the newer ad", scope: "project" }] });
  process.env.AD_MEMORY_DB = dbPath;
  try {
    const { drainJournal } = await import("../src/hooks/journal-drain.mjs");
    const r = await drainJournal({ cwd: project });
    assert.equal(r.deferred, "newer");
    assert.equal(r.drained, 0);
    const j = await readJournal({ cwd: project });
    assert.equal(j.entries.length, 1, "the journal is not claimed or archived");
  } finally {
    delete process.env.AD_MEMORY_DB;
  }
});

test("better-sqlite3: a migration's own transaction nests inside open()'s", async (t) => {
  const { availableDrivers } = await import("../src/memory/driver.mjs");
  if (!(await availableDrivers()).includes("better-sqlite3")) return t.skip("better-sqlite3 not installed");
  const dbPath = path.join(HOME, "nested", "episodic.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = await open({ dbPath, noMigrate: false, prefer: "better-sqlite3" });
  // An older store's trigger: the next open rewrites it in its own .immediate() transaction.
  db.raw.exec(`DROP TRIGGER learnings_fts_update;
    CREATE TRIGGER learnings_fts_update AFTER UPDATE ON learnings BEGIN
      INSERT INTO learnings_fts(learnings_fts, rowid, text, evidence, tags) VALUES('delete', old.id, old.text, old.evidence, old.tags);
      INSERT INTO learnings_fts(rowid, text, evidence, tags) VALUES (new.id, new.text, new.evidence, new.tags);
    END;`);
  db.close();
  const again = await open({ dbPath, noMigrate: false, prefer: "better-sqlite3" });
  assert.equal(again.driver, "better-sqlite3");
  assert.match(again.get("SELECT sql FROM sqlite_master WHERE name = 'learnings_fts_update'").sql, /UPDATE OF text, evidence, tags/i);
  again.close();
});
