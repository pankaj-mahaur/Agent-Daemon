// The mock engine home keeps the engine's sandbox off the shared temp root.
//
// On Linux the engine's sandbox mounts each writable root's `.git` read-only; for
// /tmp, which has none, that leaves an empty /tmp/.git behind (seen after the
// real-engine "Part 5" test, 9 and 16 Nov). While it is there every test whose
// temp folder sits under /tmp looks like it is inside a repository, and 5 of them
// fail. So the scratch homes tests hand the engine never make /tmp or $TMPDIR a
// writable root: the project folder is the only one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeMockCodexHome } from "../testkit/mock-responses.mjs";

test("the mock engine home leaves /tmp and $TMPDIR out of the sandbox's writable roots", () => {
  const root = mkdtempSync(join(tmpdir(), "ad-mockhome-"));
  try {
    const home = writeMockCodexHome(join(root, "codex-home"), { url: "http://127.0.0.1:9" });
    const toml = readFileSync(join(home, "config.toml"), "utf8");
    const table = /^\[sandbox_workspace_write\]\n((?:[^\[\n].*\n?)*)/m.exec(toml);
    assert.ok(table, `no [sandbox_workspace_write] table:\n${toml}`);
    assert.match(table[1], /^exclude_slash_tmp = true$/m);
    assert.match(table[1], /^exclude_tmpdir_env_var = true$/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
