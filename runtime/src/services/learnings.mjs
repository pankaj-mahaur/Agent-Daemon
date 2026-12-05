// Return-data services for the learnings verbs (plan H2, Phase D).
//
// A service takes a store handle and plain options and returns data: rows, or
// { error: <kind> } for a refusal the caller words. It never prints, never reads a
// terminal and never formats text; the CLI, the MCP server and the hooks render.
// Services sit above src/memory/ (they may import it) and nothing in src/memory/
// imports a service, so the layering stays acyclic (test/h2-no-cycles.test.mjs).

import { DEFAULT_LABELS, LABELS, listLearnings, showLearning } from "../memory/learnings.mjs";

/**
 * The learnings a list shows.
 * @param {*} handle an open store
 * @param {{ keys: string[] | null, status?: string, limit?: string | number, dryRun?: boolean }} o
 *   keys null = every project; status a comma list of labels, "all" or unset; dryRun
 *   validates the options without reading the store (rows come back empty).
 * @returns {{ error: "bad-status", labels: readonly string[] } | { error: "bad-limit" } | { rows: any[], limit: number, keys: string[] | null }}
 */
export function learningsList(handle, { keys, status, limit, dryRun = false } = {}) {
  const labels = !status ? DEFAULT_LABELS : status === "all" ? LABELS : status.split(",");
  if (labels.some((x) => !LABELS.includes(x))) return { error: "bad-status", labels: LABELS };
  const n = limit === undefined ? 200 : Number(limit);
  if (!Number.isInteger(n) || n <= 0) return { error: "bad-limit" };
  if (dryRun) return { rows: [], limit: n, keys };
  return { rows: listLearnings(handle, { keys, labels, limit: n }), limit: n, keys };
}

/**
 * One learning, or why not.
 * @returns {{ none: true } | { other: true } | { note: any }}
 */
export function learningShow(handle, id, { keys } = {}) {
  return showLearning(handle, id, { keys });
}
