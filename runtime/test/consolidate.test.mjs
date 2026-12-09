// Tests for the memory-evolution loop: reinforcement on dedup, consolidation
// analysis (merges / stale / contradictions), and user_facts observation.
//
// All sqlite handles close before assertions (see digest-sweep.test.mjs note).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as ep from "../src/memory/episodic.mjs";
import { acceptAllPending, testReviewToken } from "../testkit/memory-trust.mjs";

// One shared episodic module — closeDb() between tests resets the singleton
// so the next db() call re-opens under the new tmp HOME (consolidate.mjs uses
// the same module instance, so they always agree on the active DB).
async function withTmpHome(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ad-consolidate-"));
  const prevHome = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  process.env.HOME = root;
  process.env.USERPROFILE = root;
  ep.closeDb();
  try {
    await fn(root, ep);
  } finally {
    ep.closeDb();
    process.env.HOME = prevHome;
    process.env.USERPROFILE = prevProfile;
    try {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
    } catch { /* leave for OS tmp cleaner */ }
  }
}

test("re-observed learning reinforces: confidence bump + observed_count", async () => {
  await withTmpHome(async (root, ep) => {
    const text = "always run the full suite before claiming a fix works in this repo";
    const id = await ep.insertLearning({ category: "pattern", text, confidence: 0.5 });
    assert.ok(id, "first insert returns an id");

    const dup = await ep.insertLearning({ category: "pattern", text, confidence: 0.5 });
    assert.equal(dup, null, "dedup signalled");

    const handle = await ep.db();
    const row = handle.get("SELECT confidence, observed_count, last_verified_at FROM learnings WHERE id = ?", [id]);
    ep.closeDb();
    assert.equal(row.observed_count, 2, "observation counted");
    assert.ok(Math.abs(row.confidence - 0.6) < 1e-9, `confidence reinforced (got ${row.confidence})`);
    assert.ok(row.last_verified_at, "verification stamped");
  });
});




test("user fact observation upserts: re-observation bumps count and accrues projects", async () => {
  await withTmpHome(async (root, ep) => {
    const first = await ep.observeUserFact({
      category: "preference",
      text: "prefers pnpm over npm in every project",
      confidence: 0.6,
      projectSlug: "proj-a"
    });
    assert.equal(first.observed, 1);

    const second = await ep.observeUserFact({
      category: "preference",
      text: "prefers pnpm over npm in every project",
      confidence: 0.6,
      projectSlug: "proj-b"
    });
    assert.equal(second.observed, 2);
    assert.deepEqual(second.projects.sort(), ["proj-a", "proj-b"], "cross-project provenance accrues");

    acceptAllPending(await ep.db()); // served once accepted
    const top = await ep.topUserFacts({ limit: 3 });
    ep.closeDb();
    assert.equal(top.length, 1);
    assert.equal(top[0].observed_count, 2);
  });
});
