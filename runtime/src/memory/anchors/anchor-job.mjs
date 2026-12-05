#!/usr/bin/env node
// The detached anchor job (G2.2): `node anchor-job.mjs <repository root> <project key>...`.
// session.start starts it (hooks/detached.mjs, single-flight per root) and never waits
// for it. It accepts only a folder that is itself a repository root (never the home
// folder or one above it), runs git read-only and offline there (git.mjs), writes the
// verdicts to the store, and always exits 0.

import path from "node:path";
import { open } from "../sqlite.mjs";
import { repoRoot } from "../repo-head.mjs";
import { clearJobMarker, jobAllowed } from "../recall-context.mjs";
import { gitRunner } from "./git.mjs";
import { runAnchors } from "./job.mjs";

const [dir, ...keys] = process.argv.slice(2);
let handle = null;
try {
  if (dir && path.isAbsolute(dir) && keys.length) {
    const found = repoRoot(dir, { stopAt: dir });
    if (found && path.resolve(found.root) === path.resolve(dir) && jobAllowed(found.root)) {
      handle = await open();
      if (handle) runAnchors(handle, { root: found.root, keys, run: gitRunner(found.root) });
    }
  }
} catch {
  // best-effort: the next session start tries again
} finally {
  try {
    handle?.close();
  } catch {
    // already closed
  }
  try {
    clearJobMarker(); // the marker session-recall wrote for this pid
  } catch {
    // a stale marker is pruned by the next context job
  }
}
process.exit(0);
