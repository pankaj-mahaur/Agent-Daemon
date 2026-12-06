// Two processes opening one new store at once (a hook's detached store creation
// and the next hook) both read a column as missing and both add it: the slower
// one used to fail with "duplicate column name" (a Windows CI flake).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { open } from "../src/memory/sqlite.mjs";
import { addColumn } from "../src/memory/tables.mjs";

const SQLITE = pathToFileURL(join(import.meta.dirname, "..", "src", "memory", "sqlite.mjs")).href;

test("addColumn: a column another opener already added is not an error; other errors still throw", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ad-open-race-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = await open({ dbPath: join(dir, "episodic.db") });
  if (!store) return t.skip("no SQLite driver");
  try {
    // The racer's view: PRAGMA said missing, but the column is there by now.
    addColumn(store.raw, "learnings", "promote_request", "TEXT");
    addColumn(store.raw, "learnings", "race_probe", "TEXT");
    addColumn(store.raw, "learnings", "race_probe", "TEXT");
    assert.ok(store.all("PRAGMA table_info(learnings)").some((c) => c.name === "race_probe"));
    assert.throws(() => addColumn(store.raw, "no_such_table", "x", "TEXT"), /no such table/);
  } finally {
    store.close();
  }
});

test("eight processes opening one new store at once all succeed", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ad-open-race-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, "episodic.db");
  const code = `import(${JSON.stringify(SQLITE)}).then(async (m) => { const s = await m.open({ dbPath: ${JSON.stringify(db)} }); s?.close(); })
    .catch((e) => { console.log(e.message); process.exit(1); });`;
  const runs = await Promise.all(Array.from({ length: 8 }, () => new Promise((resolve) => {
    const c = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.on("exit", (status) => resolve({ status, out: out.trim() }));
  })));
  assert.deepEqual(runs.filter((r) => r.status !== 0), []);
});
