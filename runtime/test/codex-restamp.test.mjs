// A pin bump re-stamps the Apache headers and the notices file, so
// attribution.test.mjs and notices.test.mjs stay green in the weekly
// engine-upgrade PR (they failed every week until the workflow ran this).

import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ATTRIBUTED_FILES, ENGINE } from "../src/engine/attribution.mjs";
import { restamp } from "../scripts/codex-restamp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PINNED = JSON.parse(readFileSync(path.join(ROOT, "runtime", "package.json"), "utf8")).dependencies[ENGINE.npmPackage];
const NEXT = PINNED.replace(/\d+$/, (n) => String(Number(n) + 1)); // a pin that is not the current one

function scratchRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), "ad-restamp-"));
  for (const rel of [...ATTRIBUTED_FILES.map((f) => f.file), "THIRD_PARTY_NOTICES.md"]) {
    mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    cpSync(path.join(ROOT, rel), path.join(dir, rel));
  }
  return dir;
}

const head = (dir, rel) => readFileSync(path.join(dir, rel), "utf8").split("\n").slice(0, 10).join("\n");

test("a simulated bump leaves every attributed header and the notices naming the new pin", () => {
  const dir = scratchRepo();
  try {
    const changed = restamp({ root: dir, from: PINNED, to: NEXT });
    assert.deepEqual(changed.sort(), [...ATTRIBUTED_FILES.map((f) => f.file), "THIRD_PARTY_NOTICES.md"].sort());
    for (const { file, header } of ATTRIBUTED_FILES) {
      const h = head(dir, file);
      assert.ok(h.includes(NEXT), `${file} names ${NEXT}`);
      assert.ok(!h.includes(PINNED), `${file} no longer names ${PINNED}`);
      assert.match(h, header, `${file} keeps its Apache header`);
    }
    const notices = readFileSync(path.join(dir, "THIRD_PARTY_NOTICES.md"), "utf8");
    assert.ok(notices.includes(NEXT) && !notices.includes(PINNED));
    assert.ok(notices.includes(`rust-v${NEXT}`));
    // Idempotent, and a second run on the new pin changes nothing.
    assert.deepEqual(restamp({ root: dir, from: PINNED, to: NEXT }), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only the old pin is replaced: an older 'unchanged since' version and longer versions stay", () => {
  const dir = scratchRepo();
  try {
    const file = ATTRIBUTED_FILES[0].file;
    const p = path.join(dir, file);
    writeFileSync(p, `// Codex ${PINNED} x, verbatim from openai/codex (Apache-2.0) at rust-v${PINNED} (unchanged since rust-v0.1.0; also ${PINNED}0 and 1${PINNED}).\n${"//\n".repeat(10)}const a = "${PINNED}";\n`);
    restamp({ root: dir, from: PINNED, to: NEXT });
    const text = readFileSync(p, "utf8");
    assert.ok(text.startsWith(`// Codex ${NEXT} x, verbatim from openai/codex (Apache-2.0) at rust-v${NEXT} (unchanged since rust-v0.1.0; also ${PINNED}0 and 1${PINNED}).`));
    assert.ok(text.includes(`const a = "${PINNED}"`), "code below the header line limit is never touched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the CLI re-stamps a scratch repo, and refuses a non-release version", () => {
  const dir = scratchRepo();
  try {
    const script = path.join(ROOT, "runtime", "scripts", "codex-restamp.mjs");
    const ok = spawnSync(process.execPath, [script, "--root", dir, "--from", PINNED, "--to", NEXT], { encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /re-stamped/);
    assert.ok(head(dir, ATTRIBUTED_FILES[0].file).includes(NEXT));
    const bad = spawnSync(process.execPath, [script, "--root", dir, "--from", PINNED, "--to", "latest"], { encoding: "utf8" });
    assert.notEqual(bad.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
