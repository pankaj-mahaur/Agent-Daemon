// Session start's recall part (MCP launch plan L6, design decisions 7, 8, 10): the
// brief, claimed once per session and event, its context job, its local counters.
// session-start.mjs places the block (its own first group) and, for the memory
// product, holds the whole injection to 1,200 tokens.

import { fileURLToPath } from "node:url";
import { buildBrief } from "./recall-brief.mjs";
import { jobKey } from "./recall-context.mjs";
import { recallMode, briefAllowed } from "./recall-mode.mjs";
import { isProjectId } from "./projects.mjs";

export const RECALL_JOB = fileURLToPath(new URL("./recall-context-job.mjs", import.meta.url));
export const JOB_WINDOW_MS = 10 * 60_000;
export const ANCHOR_JOB = fileURLToPath(new URL("./anchors/anchor-job.mjs", import.meta.url));

/** Start the code-anchor job for this repository (G2.2; single-flight per root). */
export async function spawnAnchorJob(cwd, keys) {
  const { repoRoot } = await import("./repo-head.mjs");
  const found = repoRoot(cwd);
  if (!found || !keys?.length) return null;
  const { spawnDetached } = await import("../hooks/detached.mjs");
  const { createHash } = await import("node:crypto");
  const key = `anchors-${createHash("sha256").update(found.root).digest("hex").slice(0, 16)}`;
  // Marked like the context job, so waits for recall jobs (tests, uninstall) also wait for this
  // one: on Windows an open store or a git child in the folder blocks deleting it (EBUSY).
  const { markJobRunning } = await import("./recall-context.mjs");
  return spawnDetached([ANCHOR_JOB, found.root, ...keys], { key, windowMs: JOB_WINDOW_MS, onSpawn: (child) => markJobRunning(child.pid, found.root) });
}

/** Start the context job for a stale cache (single-flight per root and branch). */
export async function spawnContextJob(ctx) {
  const { spawnDetached } = await import("../hooks/detached.mjs");
  const { markJobRunning } = await import("./recall-context.mjs");
  return spawnDetached([RECALL_JOB, ctx.root], { key: jobKey(ctx.root, ctx.branch), windowMs: JOB_WINDOW_MS, onSpawn: (child) => markJobRunning(child.pid, ctx.root) });
}

/**
 * The brief for this session start, or null (nothing to show, recall off, no store).
 * The caller claims the delivery first (recall-deliver.mjs), for the brief and the
 * profile together.
 * @param {object} handle  an open store
 * @param {{cwd: string, keys: string[], product: string,
 *          review?: string|null, budget?: number, now?: number, spawn?: Function|false}} o
 * @returns {Promise<{text: string, ids: number[], tokens: number, fallback: boolean} | null>}
 */
export async function sessionBrief(handle, { cwd, keys, product, review = null, budget, now = Date.now(), spawn }) {
  if (!handle || !keys?.length) return null;
  const projectId = keys.find(isProjectId) ?? null;
  if (!briefAllowed(recallMode(handle, projectId))) return null;
  const pending = [];
  const b = buildBrief(handle, {
    cwd,
    keys,
    product,
    review,
    ...(budget ? { budget } : {}),
    now,
    // The job starts after the brief is built, never awaited (the hook exits at once).
    spawn: spawn === false ? false : (ctx) => pending.push(ctx),
  });
  for (const ctx of pending) {
    try {
      await (spawn || spawnContextJob)(ctx);
    } catch {
      // the next session start tries again; the brief still goes out
    }
  }
  // Code anchors are re-checked after the brief, never awaited; a caller that passes its
  // own spawn (or false) starts no job of its own.
  if (spawn === undefined) {
    try {
      await spawnAnchorJob(cwd, keys);
    } catch {
      // the next session start tries again
    }
  }
  return b.text ? { text: b.text, ids: b.ids, tokens: b.tokens, fallback: b.fallback } : null;
}
