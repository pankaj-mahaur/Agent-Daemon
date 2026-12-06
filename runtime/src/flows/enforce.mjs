// FD33 (plugin-skills-workflows F2; owner decision O15, 6 Dec 2026: wired behind enforce on, enforce-hook.mjs): the user's saved flows
// profile and caps, enforced in code. Off by default: only `flows enforce on`, typed in the
// user's own terminal, turns it on. Two halves:
//   compileFlows   the saved profile and wave cap as guards.json's `flows` entry, kept in the
//                  config; the review service (guards-build.mjs, a rebuild with the review
//                  token) copies it into guards.json;
//   flowsVerdict   tool.before, for Workflow and Agent calls only, reads that entry and asks
//                  when a flows workflow or agent call doesn't match it (hooks/flows-verdict.mjs:
//                  no imports, no store, no file reads, so the 150 ms budget holds).
// With no `flows` entry in the snapshot (the default) nothing changes for any call.

import TIERS from "./tiers-data.mjs";
import { tierTable } from "./tiers.mjs";

export { FD33_TOOLS, validFlows, flowsVerdict } from "../hooks/flows-verdict.mjs";
const PROFILES = Object.freeze(["default", "quality", "budget", "inherit"]);

/** The models a profile may give each role (a role with a null cell may also run with none). */
export function allowedModels(profile, table = TIERS) {
  const t = tierTable(table, profile);
  const out = {};
  for (const role of table.roles) {
    const models = new Set();
    let none = false;
    for (const f of table.families) {
      const m = t[f]?.[role]?.model ?? null;
      if (m === null) none = true;
      else models.add(m);
    }
    out[role] = { models: [...models].sort(), none };
  }
  return out;
}

/**
 * The `flows` entry for guards.json, from the saved profile and wave cap (a flows config
 * object). `flows enforce on` (and a profile or caps change while it is on) stores it in the
 * config as enforce.compiled; the review service's rebuild copies it into guards.json.
 */
export function compileFlows(config, table = TIERS) {
  const c = config && typeof config === "object" ? config : {};
  const profile = PROFILES.includes(c.profile?.value) ? c.profile.value : "default";
  const wave = [1, 2, 3].includes(c.caps?.wave) ? c.caps.wave : 3;
  return { enforce: true, profile, wave, roles: allowedModels(profile, table) };
}
