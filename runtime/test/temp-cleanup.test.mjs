// testkit/temp-cleanup.mjs: a test's temp folders go, and a folder that can't be
// removed (Windows EBUSY on an open database) never fails the test file.

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTempDirs } from "../testkit/temp-cleanup.mjs";

test("removes every folder; a missing one or an empty entry is fine", async () => {
  const a = mkdtempSync(join(tmpdir(), "ad-cleanup-"));
  const b = mkdtempSync(join(tmpdir(), "ad-cleanup-"));
  writeFileSync(join(a, "x.db"), "1");
  mkdirSync(join(b, "deep", "er"), { recursive: true });
  assert.deepEqual(await removeTempDirs([a, b, join(a, "never"), undefined]), []);
  assert.equal(existsSync(a) || existsSync(b), false);
});

test("stableMs: a folder recreated after the first removal is removed again", async () => {
  const a = mkdtempSync(join(tmpdir(), "ad-cleanup-"));
  setTimeout(() => mkdirSync(join(a, "late"), { recursive: true }), 150);
  const left = await removeTempDirs([a], { stableMs: 600, delayMs: 50 });
  assert.deepEqual(left, []);
  assert.equal(existsSync(a), false);
});

test("a folder that can't be removed: no throw, it is returned (and left to the exit pass)", { skip: (process.platform === "win32" || process.getuid?.() === 0) && "needs a POSIX permission denial" }, async () => {
  const root = mkdtempSync(join(tmpdir(), "ad-cleanup-"));
  const stuck = join(root, "stuck");
  mkdirSync(join(stuck, "inner"), { recursive: true });
  writeFileSync(join(stuck, "inner", "f"), "1");
  chmodSync(stuck, 0o500); // its entries can't be unlinked
  try {
    const left = await removeTempDirs([stuck], { timeoutMs: 300, delayMs: 50 });
    assert.deepEqual(left, [stuck]);
  } finally {
    chmodSync(stuck, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});
