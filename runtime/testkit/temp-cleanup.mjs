// Removing a test's temp folders without ever failing the test (FINAL-PLAN W7).
//
// On Windows a file with an open handle can't be deleted (EBUSY/EPERM): an
// in-process store not yet closed, or a detached job a hook started. So the
// removal retries for a while, and what is still there afterwards is left to a
// best-effort pass at process exit. A cleanup problem is never a test failure.
//
//   after(async () => { closeDb(); await removeTempDirs(dirs); });
//   await removeTempDirs(dirs, { stableMs: 2000 }); // also wait until nothing recreates them

import { existsSync, rmSync } from "node:fs";

const atExit = new Set();
let hooked = false;

function removeAtExit(dir) {
  atExit.add(dir);
  if (hooked) return;
  hooked = true;
  process.once("exit", () => {
    for (const d of atExit) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // best effort: a killed or still-busy folder stays behind
      }
    }
  });
}

function tryRemove(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
  } catch {
    // busy (Windows EBUSY/EPERM) or still being written: the caller retries
  }
}

/**
 * Remove every folder in `dirs`, retrying up to `timeoutMs`; with `stableMs`, until
 * they have stayed gone that long (a detached job may recreate one). Never throws.
 * @returns {Promise<string[]>} the folders still there (left for the exit pass)
 */
export async function removeTempDirs(dirs, { timeoutMs = 10_000, delayMs = 200, stableMs = 0 } = {}) {
  const list = [...dirs].filter(Boolean);
  const end = Date.now() + timeoutMs;
  let goneSince = 0;
  for (;;) {
    let left = [];
    try {
      left = list.filter((d) => existsSync(d));
      for (const d of left) tryRemove(d);
      left = left.filter((d) => existsSync(d));
    } catch {
      // never fail the caller
    }
    if (left.length) goneSince = 0;
    else if (!goneSince) goneSince = Date.now();
    const done = !left.length && Date.now() - goneSince >= stableMs;
    if (done) return [];
    if (Date.now() >= end) {
      for (const d of left) removeAtExit(d);
      return left;
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }
}
