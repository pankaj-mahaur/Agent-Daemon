// Who runs the memory steps on a host (B1 stage 3), from agent-daemon-memory's
// install.entries: the package's launcher (or its plugin), ad's dispatcher forwarding them
// in process (an unmarked entry, or an older `ad …` one), both, or neither. ad init reads
// it to choose --ad-only entries; ad doctor shows it.

import fs from "node:fs";
import path from "node:path";
import { adRoot } from "./ad-root.mjs";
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
 * The routes only the memory package has (its session-end learning loop and verify): Stop,
 * the SessionEnd marker, PreCompact, and the opt-in verify recorder. ad's own dispatcher
 * routes (ROUTES) don't carry them, so only the package's launcher (`ad memory setup`) or its
 * plugin serves them; ad init offers that setup, and doctor flags them when they are missing.
 */
export const PACKAGE_ROUTES = Object.freeze([
  { step: "wrapup-stop", hostEvent: "Stop", what: "the session-end learning prompt and verify's done-claim check" },
  { step: "wrapup-mark", hostEvent: "SessionEnd", what: "the session-end marker" },
  { step: "wrapup-snapshot", hostEvent: "PreCompact", what: "the pre-compact snapshot" },
  { step: "verify-recorder", hostEvent: "PostToolUse", what: "verify's command recorder (verify.recorder is on)", optIn: true },
]);

/** Is the verify recorder switched on (AD_VERIFY_RECORDER, else <root>/verify/settings.json)? Never throws. */
export function verifyRecorderOn({ env = process.env, root } = {}) {
  const v = env.AD_VERIFY_RECORDER;
  if (v === "on" || v === "off") return v === "on";
  try {
    const file = path.join(root ?? adRoot(), "verify", "settings.json");
    return JSON.parse(fs.readFileSync(file, "utf8"))?.recorder === "on";
  } catch {
    return false;
  }
}

/**
 * Which of the package's own routes a host's live entries run. installed: any live hook
 * entry of ad's or the package's is there (otherwise the host has no memory hooks at all
 * and other rows say so); missing: PACKAGE_ROUTES no live launcher or plugin entry runs.
 * An opt-in route counts only when `recorder` is true.
 */
export function packageRoutes(entries, { exists, recorder = false } = {}) {
  const hooks = Array.isArray(entries?.hooks) ? entries.hooks : [];
  const alive = (info) => entryAlive(info, exists ? { exists } : {});
  const served = new Set();
  let installed = false;
  for (const e of hooks) {
    const info = e.info ?? {};
    if (e.handler?.if !== undefined || !alive(info)) continue;
    if (info.launcher || info.plugin) {
      installed = true;
      for (const st of info.steps ?? []) served.add(st);
    } else if (info.kind === "legacy" || (info.kind === "dispatcher" && AD_DISPATCHER_RE.test(String(info.script ?? "")))) installed = true;
  }
  const missing = PACKAGE_ROUTES.filter((r) => (!r.optIn || recorder) && !served.has(r.step));
  return { installed, missing };
}

/** Doctor's row for a host whose memory hooks are installed but lack package routes (Claude Code only). */
export function packageRouteRows(state, { hostName }) {
  const r = state?.routes;
  if (state?.host !== "claude-code" || !r?.installed || !r.missing.length) return [];
  return [{ name: `memory.hooks.routes (${hostName})`, ok: false, note: `not installed: ${r.missing.map((m) => `${m.hostEvent} (${m.what})`).join("; ")}. Run ad init in your own terminal, or ad memory setup --host claude-code` }];
}

/**
 * One host's state from install.entries({ host }).
 * @returns {{host: string, launcher: boolean, legacy: object[],
 *   steps: {step: string, package: boolean, ad: boolean, expected: boolean}[]}}
 *   launcher: a live launcher entry in any of the host's files; legacy: ad's older entries
 *   adoptLegacy rewrites
 */
export function memoryServing(entries, { exists, recorder = verifyRecorderOn() } = {}) {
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
  return { host: entries?.host ?? null, launcher, legacy: hooks.filter((e) => e.legacy), steps: [...by.values()], routes: packageRoutes(entries, { exists, recorder }) };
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
