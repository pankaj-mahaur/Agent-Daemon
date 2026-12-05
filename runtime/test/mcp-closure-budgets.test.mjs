// Phase D, H3: each shipped tree stays within its size budget and imports nothing on
// its forbidden lists. Runs on Linux, macOS and Windows in CI (the npm test job and the
// memory-install job's mcp-* run).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUDGETS, checkBudget, closureSize, fileBytes } from "../scripts/closure-budgets.mjs";
import { closure, ENTRIES } from "../scripts/build-memory-package.mjs";
import { SERVER_ENTRIES } from "../scripts/build-host-packages.mjs";

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ad-closure-budget-test-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }));

const TREES = { "memory-package": ENTRIES, "plugin-server": SERVER_ENTRIES };

for (const [name, entries] of Object.entries(TREES)) {
  test(`${name}: within its size budget and forbidden lists`, () => {
    const c = closure(entries);
    assert.deepEqual(c.problems, []);
    assert.deepEqual(checkBudget(name, c, RUNTIME), [], `${name}: ${JSON.stringify(closureSize(c.files, RUNTIME))}`);
  });
}

test("every budget names a size and its forbidden lists; the plugin's is the stricter", () => {
  for (const b of Object.values(BUDGETS)) {
    assert.ok(b.maxFiles > 0 && b.maxBytes > 0 && b.forbiddenPaths.length && b.forbiddenBare.length);
  }
  const mem = BUDGETS["memory-package"];
  const srv = BUDGETS["plugin-server"];
  assert.ok(srv.maxBytes < mem.maxBytes && srv.maxFiles < mem.maxFiles);
  for (const re of mem.forbiddenPaths) assert.ok(srv.forbiddenPaths.some((r) => r.source === re.source), `plugin-server forbids ${re}`);
  for (const b of mem.forbiddenBare) assert.ok(srv.forbiddenBare.includes(b));
});

test("a closure over budget or reaching a forbidden file or package is reported", () => {
  fs.mkdirSync(path.join(TMP, "src", "engine"), { recursive: true });
  fs.writeFileSync(path.join(TMP, "src", "a.mjs"), "x".repeat(100));
  fs.writeFileSync(path.join(TMP, "src", "engine", "b.mjs"), "y");
  const tight = { t: { maxFiles: 1, maxBytes: 50, forbiddenPaths: [/^src\/engine\//], forbiddenBare: ["chokidar"] } };
  const problems = checkBudget("t", { files: ["src/a.mjs", "src/engine/b.mjs"], bare: ["chokidar"] }, TMP, tight);
  assert.equal(problems.length, 4, problems.join("; "));
  assert.match(problems.join("; "), /src\/engine\/b\.mjs is forbidden/);
  assert.match(problems.join("; "), /imports chokidar/);
  assert.match(problems.join("; "), /2 files, over the budget of 1/);
  assert.match(problems.join("; "), /101 bytes, over the budget of 50/);
  assert.throws(() => checkBudget("nope", { files: [], bare: [] }, TMP), /no closure budget/);
});

test("bytes count CRLF as LF, so every OS measures the same", () => {
  fs.writeFileSync(path.join(TMP, "lf.txt"), "a\nb\n");
  fs.writeFileSync(path.join(TMP, "crlf.txt"), "a\r\nb\r\n");
  assert.equal(fileBytes(path.join(TMP, "crlf.txt")), fileBytes(path.join(TMP, "lf.txt")));
  assert.equal(fileBytes(path.join(TMP, "lf.txt")), 4);
});
