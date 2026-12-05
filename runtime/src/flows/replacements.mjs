// F1i, ad's own copies (plugin-skills-workflows 05 §F1i, FD18, 03 §8): "recipes in the
// package, engines in `ad`". With <flows> installed, `ad init` may skip one of its own
// recipes only when the installed flows version ships a replacement that matches the
// recipe's scope AND its invocation mode, so two copies don't fight. Never the engine
// front-ends: `session-close` and `orchestrate-team` always install.
//
// F1-lite replaces none: `feature-flow`, `review-slice` and `verification-loop` trigger on
// their own, while `build` and `critique` are typed and `prove` runs only when the user
// typed it or turned automatic checks on. `ad doctor` reports these overlaps. The full version
// (F1f) adds `bug-flow` ↔ `fix` and `big-feature-flow` ↔ `project`: both recipes trigger on their
// own and both presets are typed, so those are reported too and nothing is skipped. `debug-triage`
// (a triage catalog the model picks up on its own) has no flows counterpart and always installs;
// `fix` points at it as the `debug` pick instead of copying it.
//
// Invocation modes: "auto" (the model picks it up on its own), "typed" (only a typed
// command), "opt-in" (model-invoked, but only after the user turned it on).
// Without <flows> nothing here changes what `ad init` installs.

import fs from "node:fs";
import path from "node:path";
import { FLOWS_PLUGIN } from "../hooks/self-protect-state.mjs";

/** ad's engine front-ends: never skipped, whatever a map says (FD18). */
export const NEVER_SKIP = Object.freeze(["session-close", "orchestrate-team"]);

/** Presets only F1-full ships (O3); an install that has them all is a full version. */
export const FULL_ONLY_PRESETS = Object.freeze(["fix", "project"]);

const row = (recipe, replacement, scope, recipeMode, mode, replacementScope = scope) =>
  Object.freeze({ recipe, replacement, scope, replacementScope, recipeMode, mode });

const LITE = [
  row("feature-flow", "build", "a feature, planned, built and reviewed", "auto", "typed"),
  row("review-slice", "critique", "a review of existing code", "auto", "typed"),
  row("verification-loop", "prove", "proof that a change works", "auto", "opt-in"),
];

/** The replacement map, per flows version. */
export const REPLACEMENTS = Object.freeze({
  lite: Object.freeze(LITE),
  full: Object.freeze([
    ...LITE,
    row("bug-flow", "fix", "a bug, reproduced, fixed and proven", "auto", "typed"),
    row("big-feature-flow", "project", "a multi-part build: research, a reviewed plan, then part by part", "auto", "typed"),
  ]),
});

const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};

const configDir = ({ home, env = {} }) =>
  env.CLAUDE_CONFIG_DIR && path.isAbsolute(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR : path.join(home, ".claude");

const shipsSkill = (installPath, name) => fs.existsSync(path.join(installPath, "skills", name, "SKILL.md"));

/**
 * The installed, enabled <flows> plugin → { id, installPath, version, edition } | null.
 * Null when it isn't recorded, is turned off, or its files are gone.
 */
export function installedFlows({ home, env = {} }) {
  if (!home) return null;
  const dir = configDir({ home, env });
  const records = readJson(path.join(dir, "plugins", "installed_plugins.json"));
  const id = Object.keys(records?.plugins ?? {}).find((k) => k.startsWith(`${FLOWS_PLUGIN}@`));
  if (!id) return null;
  if (readJson(path.join(dir, "settings.json"))?.enabledPlugins?.[id] === false) return null;
  const list = [records.plugins[id]].flat();
  const rec = list.find((r) => r?.scope === "user") ?? list[0];
  const installPath = rec?.installPath;
  if (!installPath || !fs.existsSync(path.join(installPath, "skills"))) return null;
  const edition = FULL_ONLY_PRESETS.every((p) => shipsSkill(installPath, p)) ? "full" : "lite";
  return { id, installPath, version: rec?.version ?? null, edition };
}

/**
 * Each overlap between ad's recipes and the installed flows version, with whether the
 * replacement takes the recipe's place (`replaces`). [] without flows.
 */
export function flowsOverlaps(flows, map = REPLACEMENTS) {
  if (!flows) return [];
  return (map[flows.edition] ?? []).map((r) => {
    const shipped = shipsSkill(flows.installPath, r.replacement);
    const replaces =
      !NEVER_SKIP.includes(r.recipe) && shipped && r.scope === r.replacementScope && r.mode === r.recipeMode;
    return { ...r, shipped, replaces };
  });
}

/** The recipes `ad init` leaves out with this flows install (an empty Set without flows). */
export function skippedRecipes(flows, map = REPLACEMENTS) {
  return new Set(flowsOverlaps(flows, map).filter((o) => o.replaces).map((o) => o.recipe));
}

/** `names` minus the skipped recipes, in order; `skipped` lists what was left out. */
export function withoutReplaced(names, flows, map = REPLACEMENTS) {
  const skip = skippedRecipes(flows, map);
  return { names: names.filter((n) => !skip.has(n)), skipped: names.filter((n) => skip.has(n)) };
}

const modeWord = { auto: "triggers on its own", typed: "typed only", "opt-in": "opt-in" };

/**
 * doctor's rows → [{ code, ok, note }]: none without flows; one `flows.overlap` row per
 * overlap, and `flows.leftover` when a replaced recipe still has a copy in skillsDirs.
 */
export function flowsDoctorRows({ home, env = {}, skillsDirs = [] }, map = REPLACEMENTS) {
  const flows = installedFlows({ home, env });
  if (!flows) return [];
  const label = `${flows.id}${flows.version ? ` ${flows.version}` : ""} (${flows.edition})`;
  const overlaps = flowsOverlaps(flows, map);
  const rows = [];
  if (overlaps.length === 0) rows.push({ code: "flows.overlap", ok: true, note: `${label}: no overlap with ad's recipes` });
  for (const o of overlaps) {
    const pair = `${o.recipe} (${modeWord[o.recipeMode]}) and /${FLOWS_PLUGIN}:${o.replacement} (${modeWord[o.mode]})`;
    let why;
    if (o.replaces) why = `ad init skips ${o.recipe}: the flows copy replaces it`;
    else if (!o.shipped) why = `this install doesn't ship ${o.replacement}, so ad keeps ${o.recipe}`;
    else if (o.mode !== o.recipeMode) why = `different invocation modes, so ad keeps ${o.recipe}`;
    else why = `different scopes, so ad keeps ${o.recipe}`;
    rows.push({ code: "flows.overlap", ok: true, note: `${label}: ${pair}; ${why}` });
    if (o.replaces) {
      for (const dir of skillsDirs) {
        const copy = path.join(dir, o.recipe);
        if (fs.existsSync(copy)) {
          rows.push({ code: "flows.leftover", ok: false, note: `${copy} is a leftover copy: /${FLOWS_PLUGIN}:${o.replacement} replaces it. Remove it: ad skill remove ${o.recipe}` });
        }
      }
    }
  }
  return rows;
}
