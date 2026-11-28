// A per-process scratch folder for code that runs under `node --test` with the
// user's real home (lock.mjs and the engine home module): it stands in for a folder
// under ~/.agent-daemon, so no test ever writes the user's own. Each process
// removes its folder when it exits (FINAL-PLAN W7: test runs left one per test
// process in the temp folder). A killed process can still leave one behind.

import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const made = new Set();
let hooked = false;

function cleanUp() {
  for (const dir of made) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
    } catch {
      // best effort at exit
    }
  }
  made.clear();
}

/** join(tmpdir(), `${name}-${pid}`), removed when this process exits. */
export function testScratchDir(name) {
  const dir = join(tmpdir(), `${name}-${process.pid}`);
  made.add(dir);
  if (!hooked) {
    hooked = true;
    process.once("exit", cleanUp);
  }
  return dir;
}
