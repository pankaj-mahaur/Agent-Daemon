// The temp-folder leak check (FINAL-PLAN W7): how it groups what a run left behind.

import { test } from "node:test";
import assert from "node:assert/strict";
import { groupLeftovers, isOurs, prefixOf } from "../scripts/check-temp-leaks.mjs";

test("leftovers are grouped by prefix; only ad's own count as leaks", () => {
  assert.equal(prefixOf("ad-drain-xDwZqq"), "ad-drain");
  assert.equal(prefixOf("ad-test-locks"), "ad-test-locks", "a name without a mkdtemp suffix stays whole");
  assert.equal(prefixOf("agent-daemon-launch-AbC123"), "agent-daemon-launch");
  assert.equal(isOurs("ad-uph"), true);
  assert.equal(isOurs("agent-daemon-launch"), true);
  assert.equal(isOurs("node-compile-cache"), false);
  assert.deepEqual(groupLeftovers(["ad-uph-aaaaaa", "ad-uph-bbbbbb", "node-compile-cache", "ad-drain-cccccc"]), [
    { prefix: "ad-uph", count: 2, ours: true },
    { prefix: "ad-drain", count: 1, ours: true },
    { prefix: "node-compile-cache", count: 1, ours: false },
  ]);
});
