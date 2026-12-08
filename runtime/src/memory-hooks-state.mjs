// Who runs the memory steps on a host (B1 stage 3), from agent-daemon-memory's
// install.entries: the package's launcher (or its plugin), ad's dispatcher forwarding them
// in process (an unmarked entry, or an older `ad …` one), both, or neither. ad init reads
// it to choose --ad-only entries; ad doctor shows it.

import { AD_STEPS, ROUTES, entryAlive } from "./hooks/routes.mjs";

const AD_DISPATCHER_RE = /(?:^|[\\/])runtime[\\/]bin[\\/]hook\.mjs$/i;
const isMemoryStep = (s) => !AD_STEPS.includes(s);

// The memory steps a route of this dispatcher event and host event can run.
function memoryStepsOf(event, hostEvent) {
  const out = new Set();
  for (const r of ROUTES) {
    if (r.event !== event || (hostEvent && r.hostEvent !== hostEvent)) continue;
    for (const s of [...(r.steps ?? []), ...Object.keys(r.stepMatchers ?? {})]) if (isMemoryStep(s)) out.add(s);
  }
  return out;
}

/**
 * One host's state from install.entries({ host }).
 * @returns {{host: string, launcher: boolean, legacy: object[],
 *   steps: {step: string, package: boolean, ad: boolean, expected: boolean}[]}}
 *   launcher: a live launcher entry in any of the host's files; legacy: ad's older entries
 *   adoptLegacy rewrites
 */
export function memoryServing(entries, { exists } = {}) {
  const hooks = Array.isArray(entries?.hooks) ? entries.hooks : [];
  const alive = (info) => entryAlive(info, exists ? { exists } : {});
  const by = new Map();
  const at = (step) => {
    if (!by.has(step)) by.set(step, { step, package: false, ad: false, expected: false });
    return by.get(step);
  };
  let launcher = false;
  for (const e of hooks) {
    const info = e.info ?? {};
    if (e.handler?.if !== undefined) continue;
    const mem = (info.steps ?? []).filter(isMemoryStep);
    if (info.launcher || info.plugin) {
      if (!alive(info)) continue;
      if (info.launcher) launcher = true;
      for (const s of mem) at(s).package = true;
    } else if (info.kind === "legacy" || (info.kind === "dispatcher" && AD_DISPATCHER_RE.test(String(info.script ?? "")))) {
      if (!alive(info)) continue;
      if (info.adOnly) {
        // ad's steps only here: the event's memory steps are expected from somewhere else.
        for (const s of memoryStepsOf(info.event, e.hostEvent)) at(s).expected = true;
      } else for (const s of mem) at(s).ad = true;
    }
  }
  return { host: entries?.host ?? null, launcher, legacy: hooks.filter((e) => e.legacy), steps: [...by.values()] };
}

/**
 * ad doctor's rows for one host's state: who runs the memory steps, and a flag when a
 * step runs from both (Claude Code: ad skips its forward at run time; another host: twice) or
 * from neither (ad's --ad-only entries with no launcher entry beside them).
 */
export function servingRows(state, { hostName }) {
  const rows = [];
  const steps = state.steps;
  const pkg = steps.filter((s) => s.package && !s.ad).map((s) => s.step);
  const fwd = steps.filter((s) => s.ad && !s.package).map((s) => s.step);
  const both = steps.filter((s) => s.ad && s.package).map((s) => s.step);
  const none = steps.filter((s) => s.expected && !s.ad && !s.package).map((s) => s.step);
  if (!steps.length && !state.legacy.length) return rows;
  const parts = [];
  if (pkg.length) parts.push(`served by the package's launcher: ${pkg.join(", ")}`);
  if (fwd.length) parts.push(`forwarded by ad's dispatcher: ${fwd.join(", ")}`);
  if (both.length) parts.push(`both: ${both.join(", ")}`);
  if (none.length) parts.push(`neither: ${none.join(", ")}`);
  if (state.legacy.length) parts.push(`${state.legacy.length} older ad hook entr${state.legacy.length === 1 ? "y" : "ies"} (ad init rewrites them)`);
  rows.push({ name: `memory.hooks (${hostName})`, ok: true, note: parts.join(" · ") || "no memory steps installed" });
  if (both.length) {
    const claude = state.host === "claude-code";
    rows.push({ name: `memory.hooks.both (${hostName})`, ok: claude, note: `${both.join(", ")} run from the launcher and from ad's dispatcher${claude ? " (ad skips its forward at run time)" : ": each runs twice"}; run ad init to mark ad's entries --ad-only` });
  }
  if (none.length) rows.push({ name: `memory.hooks.none (${hostName})`, ok: false, note: `${none.join(", ")} run nowhere: ad's entries are --ad-only but no live launcher entry serves them. Run ad init (or the package's install)` });
  return rows;
}
