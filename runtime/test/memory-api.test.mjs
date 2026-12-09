// ad's shared memory instance (src/memory-api.mjs): one createMemory per ad root, rebuilt when
// AD_ROOT changes, and the no-driver fallbacks ad's own readers had. Temp roots only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { memory, memoryStats, withStore, closeMemory } from "../src/memory-api.mjs";

async function withRoot(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ad-memory-api-"));
  const saved = process.env.AD_ROOT;
  process.env.AD_ROOT = path.join(dir, "state");
  try {
    await fn(process.env.AD_ROOT);
  } finally {
    closeMemory();
    if (saved === undefined) delete process.env.AD_ROOT; else process.env.AD_ROOT = saved;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test("memory() is shared per root and rebuilt when AD_ROOT changes", async () => {
  await withRoot(async () => {
    const a = memory();
    assert.equal(memory(), a);
    await withRoot(async () => {
      assert.notEqual(memory(), a);
    });
  });
});

test("memoryStats reads the store under ad's root, without the API's project key", async () => {
  await withRoot(async (root) => {
    const s = await memoryStats();
    if (!s.driver) return; // no SQLite driver on this machine: the old { driver: false } shape
    assert.equal(path.dirname(s.dbPath), root);
    assert.equal(typeof s.counts.learnings, "number");
    assert.equal("project" in s, false);
  });
});

test("withStore passes the shared memory, and route stats start empty", async () => {
  await withRoot(async () => {
    const empty = { rows: [], totals: { advised: 0, followed: 0, diverged: 0, ignored: 0 }, constraintOverrides: 0 };
    const s = await withStore((mem) => mem.routeAdvice.stats({ days: 30 }), empty);
    assert.deepEqual(s.rows, []);
    assert.equal(s.totals.advised, 0);
    assert.equal(await withStore((mem) => mem.store.sessions.digestInfo("none"), null), null);
  });
});
