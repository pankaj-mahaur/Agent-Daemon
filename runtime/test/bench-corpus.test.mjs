// The recall held-out v2 corpus stays frozen: bench/recall-heldout-v2/check-corpus.mjs matches
// its files to MANIFEST.json, and runs (it once imported a module that was deleted).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "bench", "recall-heldout-v2", "check-corpus.mjs");

test("the held-out v2 corpus matches its manifest", () => {
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ok\s+notes\.jsonl: 96 items/);
  assert.match(r.stdout, /ok\s+prompts\.jsonl: 80 items/);
});
