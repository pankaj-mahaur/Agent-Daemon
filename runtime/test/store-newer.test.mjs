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
