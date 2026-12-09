// ad's review / maintenance / safety callers on agent-daemon-memory's public API (B1 stage 4,
// group 2). The store comes from memory-api.mjs (one shared createMemory, appId "ad"); the
// CLI verbs the package owns (held, assign, consolidate) run through its runCli, named
// "ad memory". The review gates inside read the real terminal and process.env: nothing here
// passes a TTY or a token through.

import os from "node:os";
import { adRoot } from "./ad-root.mjs";
import { PRODUCT } from "./product.mjs";
import { memory, storeAvailable, storeProblem, withStore } from "./memory-api.mjs";

export { storeProblem };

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

/**
 * The one-time upkeep after an upgrade; what ran, null without a store, or { error } with the
 * cause when the upkeep itself threw (never throws; `ad memory migrate` prints the cause).
 */
export async function maintenanceRun(opts = {}) {
  try {
    return await withStore((m) => m.maintenance.run(opts), null);
  } catch (e) {
    return { error: e?.message || String(e) };
  }
}

/** What waits for review in the project at cwd ({ waiting, ownNew, ... }), or null without a store. */
export async function reviewCounts(cwd) {
  return withStore((m) => m.review.counts({ cwd }), null);
}

/** `ad memory promote fact:<id>`: the exit code (1 without a store). */
export async function promote(ref, io) {
  const problem = await storeProblem();
  if (problem) {
    console.error(problem);
    return 1;
  }
  return memory().review.promote({ ref, io });
}

const counts = (o) => Object.entries(o ?? {}).filter(([, n]) => n);

/**
 * `ad memory migrate`'s project-id step (P7.1a): what is still without a project id, then,
 * in the user's own terminal with a review token, every row that can be placed gets one.
 * Elsewhere (an agent's shell, no terminal) it only reports. The exit code.
 */
export async function memoryMigrate({ cwd = process.cwd(), out = console.log, ask } = {}) {
  if (!(await storeAvailable())) return 0;
  const m = memory();
  const report = await m.projects.migrateReport({ cwd });
  const waiting = counts(report?.unassigned?.store);
  if (!waiting.length) {
    out(`Projects known: ${report?.projects ?? 0}. Every row that can be placed already has its project.`);
    return 0;
  }
  const refused = m.review.guard();
  let token = null;
  if (!refused) {
    let rl = null;
    const question = ask ?? (async (q) => {
      const readline = await import("node:readline/promises");
      rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try { return await rl.question(q); } finally { rl.close(); }
    });
    const g = await m.review.token({ ask: question, out });
    token = g?.token ?? null;
  }
  if (!token) {
    out(`Projects known: ${report.projects}. Rows without a project: ${waiting.map(([t, n]) => `${t} ${n}`).join(", ")}.`);
    out("Placing them needs your own terminal: run ad memory migrate there.");
    return 0;
  }
  const r = await m.projects.migrate(token);
  const moved = counts(r?.updated);
  out(`Projects known: ${r?.projects ?? report.projects}. ${moved.length ? `Rows given a project: ${moved.map(([t, n]) => `${t} ${n}`).join(", ")}.` : "Every row that can be placed already has its project."}`);
  const left = counts(r?.unassigned);
  if (left.length) {
    out(`Rows two folders shared, with nothing to tell them apart (served to neither): ${left.map(([t, n]) => `${t} ${n}`).join(", ")}.`);
    out("Place one by hand: ad memory assign learnings:<id> --project <folder>   (list them: ad memory assign --list)");
  }
  return 0;
}

/** A package CLI command named as ad's (`ad safety …`): runCli with appId "ad"; the exit code. */
export async function memoryCli(argv, { cwd = process.cwd(), commandName = "ad" } = {}) {
  const { runCli } = await import(`${PRODUCT.package}/cli`);
  const { code } = await runCli(argv, { root: adRoot(), home: os.homedir(), env: process.env, appId: "ad", commandName, cwd });
  return code ?? 0;
}

const NO_STORE = {
  held: "better-sqlite3 not installed — no episodic store",
  assign: "better-sqlite3 not installed — no episodic store",
  consolidate: "better-sqlite3 not installed — consolidation unavailable",
};

/** `ad memory held|assign|consolidate …`: the package's verb, named "ad memory"; the exit code. */
// ad's --cwd / CLAUDE_PROJECT_DIR folder reaches the verb through runCli's cwd (no chdir).
export async function memoryVerb(verb, argv, { cwd = process.cwd() } = {}) {
  const problem = await storeProblem(NO_STORE[verb]);
  if (problem) {
    console.error(problem);
    return 1;
  }
  const { runCli } = await import(`${PRODUCT.package}/cli`);
  const { code } = await runCli([verb, ...argv], { root: adRoot(), home: os.homedir(), env: process.env, commandName: "ad memory", appId: "ad", cwd });
  return code ?? 0;
}
