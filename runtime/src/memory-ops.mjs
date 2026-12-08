// ad's review / maintenance / safety callers on agent-daemon-memory's public API (B1 stage 4,
// group 2). The store comes from memory-api.mjs (one shared createMemory, appId "ad"); the
// CLI verbs the package owns (held, assign, consolidate) run through its runCli, named
// "ad memory". The review gates inside read the real terminal and process.env: nothing here
// passes a TTY or a token through.

import os from "node:os";
import { adRoot } from "./ad-root.mjs";
import { PRODUCT } from "./product.mjs";
import { memory, storeAvailable, withStore } from "./memory-api.mjs";

/** The one-time check of older notes (long-lived commands; never a hook). What ran, or null. */
export async function safetyScanOnce({ err = process.stderr } = {}) {
  try {
    const r = await withStore((m) => m.safety.scan({ once: true }), null);
    if (r && !r.skipped && !r.busy && r.learnings + r.facts > 0) err.write(`agent-daemon: checked older memory notes: ${r.learnings + r.facts} held back (ad memory held)\n`);
    return r;
  } catch (e) {
    err.write(`agent-daemon: the memory check didn't run (${e.message}); ad memory scan runs it\n`);
    return null;
  }
}

/** `ad memory scan`: the check run now (its own "already checked" / busy answers), or null without a store. */
export async function safetyScanNow() {
  return withStore((m) => m.safety.scan({ once: false }), null);
}

/** The one-time upkeep after an upgrade; what ran, or null without a store (never throws). */
export async function maintenanceRun(opts = {}) {
  try {
    return await withStore((m) => m.maintenance.run(opts), null);
  } catch {
    return null;
  }
}

/** What waits for review in the project at cwd ({ waiting, ownNew, ... }), or null without a store. */
export async function reviewCounts(cwd) {
  return withStore((m) => m.review.counts({ cwd }), null);
}

/** `ad memory promote fact:<id>`: the exit code (1 without a store). */
export async function promote(ref, io) {
  if (!(await storeAvailable())) {
    console.error("agent-daemon: better-sqlite3 not installed — no episodic store");
    return 1;
  }
  return memory().review.promote({ ref, io });
}

const NO_STORE = {
  held: "agent-daemon: better-sqlite3 not installed — no episodic store",
  assign: "agent-daemon: better-sqlite3 not installed — no episodic store",
  consolidate: "agent-daemon: better-sqlite3 not installed — consolidation unavailable",
};

/** `ad memory held|assign|consolidate …`: the package's verb, named "ad memory"; the exit code. */
// runCli has no cwd: the verbs read process.cwd(), so ad's --cwd / CLAUDE_PROJECT_DIR folder is
// entered for the call and left after.
export async function memoryVerb(verb, argv, { cwd = process.cwd() } = {}) {
  if (!(await storeAvailable())) {
    console.error(NO_STORE[verb]);
    return 1;
  }
  const { runCli } = await import(`${PRODUCT.package}/cli`);
  const before = process.cwd();
  if (cwd !== before) process.chdir(cwd);
  try {
    const { code } = await runCli([verb, ...argv], { root: adRoot(), home: os.homedir(), env: process.env, commandName: "ad memory" });
    return code ?? 0;
  } finally {
    if (process.cwd() !== before) process.chdir(before);
  }
}
