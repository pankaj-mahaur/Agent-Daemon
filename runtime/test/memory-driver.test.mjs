// P5.3: memory/driver.mjs — node:sqlite behind the slice of better-sqlite3's
// API the memory store uses, so the memory package needs no native build.
// Every case runs on each driver that loads here.

import { after, test } from "node:test";
import { existsSync as existsTemp, rmSync as rmTemp } from "node:fs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { availableDrivers, hasFts5, openDatabase, wrapNodeSqlite } from "../src/memory/driver.mjs";

// Every temp folder this file makes goes when its tests are done (FINAL-PLAN W7).
const madeTemp = [];
const track = (dir) => (madeTemp.push(dir), dir);
// A hook's detached background work (a store upgrade) may still write for a moment: retry until gone.
after(async () => {
  for (const dir of madeTemp) {
    for (let i = 0; i < 50 && existsTemp(dir); i++) {
      try {
        rmTemp(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        // still being written: try again
      }
      if (existsTemp(dir)) await new Promise((r) => setTimeout(r, 200));
    }
  }
});

const drivers = await availableDrivers();
const tmp = () => path.join(track(fs.mkdtempSync(path.join(os.tmpdir(), "ad-driver-"))), "t.db");
const env = (d) => ({ AD_SQLITE_DRIVER: d });

test("node:sqlite is available on this Node (the memory package's driver)", () => {
  assert.ok(drivers.includes("node:sqlite"), `drivers: ${drivers}`);
});

test("a built-in SQLite without full-text search (Node 22.13–22.15) is no driver", () => {
  class NoFts {
    exec(sql) {
      if (/fts5/.test(sql)) throw Object.assign(new Error("no such module: fts5"), { code: "ERR_SQLITE_ERROR" });
    }
    close() {}
  }
  class WithFts {
    exec() {}
    close() {}
  }
  assert.equal(hasFts5(NoFts), false);
  assert.equal(hasFts5(WithFts), true);
});

// A run pinned to one driver (the memory-install CI job: node:sqlite) tests only that
// one: better-sqlite3 11 aborts at process exit on Node 24 (a destructor assertion in
// Node's environment teardown), which that job's Node 24 leg would otherwise hit.
const pinned = process.env.AD_SQLITE_DRIVER;
for (const d of drivers.filter((x) => !pinned || x === pinned)) {
  test(`${d}: run/get/all, plain rows, undefined binds as NULL`, async () => {
    const db = await openDatabase(":memory:", { env: env(d) });
    assert.equal(db.driver, d);
    db.exec("CREATE TABLE t (a INTEGER, b TEXT)");
    const r = db.prepare("INSERT INTO t VALUES (?, ?)").run(1, "x");
    assert.equal(r.changes, 1);
    assert.equal(Number(r.lastInsertRowid), 1);
    const row = db.prepare("SELECT a, b FROM t").get();
    assert.deepEqual(row, { a: 1, b: "x" }, "a plain object");
    assert.equal(Object.getPrototypeOf(row), Object.prototype);
    assert.equal(db.prepare("SELECT a FROM t WHERE a = ?").get(99), undefined);
    if (d === "node:sqlite") {
      db.prepare("INSERT INTO t VALUES (?, ?)").run(2, undefined);
      assert.equal(db.prepare("SELECT b FROM t WHERE a = 2").get().b, null);
    }
    assert.deepEqual(db.prepare("SELECT a FROM t ORDER BY a").all().map((x) => x.a).slice(0, 1), [1]);
    db.close();
  });

  test(`${d}: transactions commit, roll back, nest, and pass arguments and results`, async () => {
    const db = await openDatabase(tmp(), { env: env(d) });
    db.exec("CREATE TABLE t (a INTEGER)");
    const ins = db.prepare("INSERT INTO t VALUES (?)");
    assert.equal(db.transaction((x) => (ins.run(x), x * 2))(1), 2);
    assert.throws(() => db.transaction(() => {
      ins.run(2);
      throw new Error("boom");
    })(), /boom/);
    // Nested: the inner failure rolls back only the inner part.
    db.transaction(() => {
      ins.run(3);
      try {
        db.transaction(() => {
          ins.run(4);
          throw new Error("inner");
        })();
      } catch {
        // expected
      }
      ins.run(5);
      // A nested transaction that succeeds keeps its rows.
      db.transaction(() => ins.run(6))();
    }).immediate();
    assert.deepEqual(db.prepare("SELECT a FROM t ORDER BY a").all().map((x) => x.a), [1, 3, 5, 6]);
    db.close();
  });
}

test("node:sqlite: a locked database throws code SQLITE_BUSY, as better-sqlite3 names it", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const file = tmp();
  const a = wrapNodeSqlite(new DatabaseSync(file, { timeout: 0 }));
  const b = wrapNodeSqlite(new DatabaseSync(file, { timeout: 0 }));
  a.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (a)");
  a.exec("BEGIN IMMEDIATE");
  assert.throws(() => b.transaction(() => b.prepare("INSERT INTO t VALUES (1)").run())(), (e) => e.code === "SQLITE_BUSY");
  a.exec("ROLLBACK");
  a.close();
  b.close();
});

test("AD_SQLITE_DRIVER picks the driver, and only that one", async () => {
  const db = await openDatabase(":memory:", { env: env("node:sqlite") });
  assert.equal(db.driver, "node:sqlite");
  // Concurrent writers wait up to 5 s on every Node version (the open option is newer than 22.13).
  assert.equal(Object.values(db.prepare("PRAGMA busy_timeout").get())[0], 5000);
  db.close();
  const pref = await openDatabase(":memory:", { prefer: "node:sqlite", env: {} });
  assert.equal(pref.driver, "node:sqlite");
  pref.close();
});

test("the memory store opens on node:sqlite: schema, migrations, search", async () => {
  const sqlite = await import("../src/memory/sqlite.mjs");
  const handle = await sqlite.open({ dbPath: tmp(), prefer: "node:sqlite" });
  if (process.env.AD_SQLITE_DRIVER && process.env.AD_SQLITE_DRIVER !== "node:sqlite") return handle.close();
  assert.equal(handle.driver, "node:sqlite");
  handle.run("INSERT INTO learnings (category, text, content_hash) VALUES ('tool', 'we deploy with dockers compose', 'x1')");
  const hits = handle.all("SELECT l.id, -bm25(learnings_fts) AS s FROM learnings_fts JOIN learnings l ON l.id = learnings_fts.rowid WHERE learnings_fts MATCH ?", ['"docker"']);
  assert.equal(hits.length, 1, "porter stemming");
  assert.ok(handle.get("SELECT version FROM schema_version WHERE version = 2"));
  handle.close();
});
