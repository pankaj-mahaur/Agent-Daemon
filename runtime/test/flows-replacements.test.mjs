// F1i, ad's own copies (plugin-skills-workflows 05 §F1i, FD18, 03 §8): fixtures with and
// without <flows> installed, for a lite and a full flows version. A recipe is skipped only
// when the installed version ships a replacement of the same scope and invocation mode;
// F1-lite skips nothing; session-close and orchestrate-team are never skipped.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  NEVER_SKIP,
  REPLACEMENTS,
  flowsDoctorRows,
  flowsOverlaps,
  installedFlows,
  skippedRecipes,
  withoutReplaced,
} from "../src/flows/replacements.mjs";
import { FULL_PRESETS, LITE_PRESETS, MODEL_SKILLS, TYPED_BLOCKS } from "../src/flows/catalog.mjs";
import { buildSkillIndex } from "../src/skills-source.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "..", "src", "cli.mjs");
const SKILLS = path.resolve(HERE, "..", "..", "skills");

const LITE_SKILLS = [...LITE_PRESETS, ...TYPED_BLOCKS, ...MODEL_SKILLS];
const FULL_SKILLS = [...LITE_SKILLS, ...FULL_PRESETS];
const ID = "flow@agent-daemon-memory-preview";
const RECIPES = ["bootstrap-daemon", "orchestrate-team", "session-close", "feature-flow", "review-slice", "verification-loop", "bug-flow", "big-feature-flow", "debug-triage"];

/** A temp HOME, with <flows> installed when `skills` is given. */
function makeHome({ skills, version = "3.5.0", enabled } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ad-f1i-"));
  if (skills) {
    const installPath = path.join(home, ".claude", "plugins", "cache", "agent-daemon-memory-preview", "flow", version);
    for (const s of skills) {
      fs.mkdirSync(path.join(installPath, "skills", s), { recursive: true });
      fs.writeFileSync(path.join(installPath, "skills", s, "SKILL.md"), `---\nname: ${s}\n---\n`);
    }
    fs.writeFileSync(
      path.join(home, ".claude", "plugins", "installed_plugins.json"),
      JSON.stringify({ version: 2, plugins: { [ID]: [{ scope: "user", installPath, version }] } }),
    );
    if (enabled !== undefined) fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { [ID]: enabled } }));
  }
  return home;
}
const ctx = (home) => ({ home, env: {} });
const rm = (home) => fs.rmSync(home, { recursive: true, force: true });

test("without <flows>: no install found, nothing skipped, no doctor rows", () => {
  const home = makeHome();
  try {
    assert.equal(installedFlows(ctx(home)), null);
    assert.deepEqual(flowsOverlaps(null), []);
    assert.equal(skippedRecipes(null).size, 0);
    assert.deepEqual(withoutReplaced(RECIPES, null), { names: RECIPES, skipped: [] });
    assert.deepEqual(flowsDoctorRows({ ...ctx(home), skillsDirs: [path.join(home, ".claude", "skills")] }), []);
  } finally {
    rm(home);
  }
});

test("a turned-off or emptied <flows> counts as not installed", () => {
  const off = makeHome({ skills: LITE_SKILLS, enabled: false });
  const gone = makeHome({ skills: LITE_SKILLS });
  try {
    assert.equal(installedFlows(ctx(off)), null);
    fs.rmSync(path.join(gone, ".claude", "plugins", "cache"), { recursive: true });
    assert.equal(installedFlows(ctx(gone)), null);
  } finally {
    rm(off);
    rm(gone);
  }
});

test("lite <flows>: three overlaps reported, none replaces (modes differ), nothing skipped", () => {
  const home = makeHome({ skills: LITE_SKILLS });
  try {
    const flows = installedFlows(ctx(home));
    assert.equal(flows.edition, "lite");
    assert.equal(flows.version, "3.5.0");
    const o = flowsOverlaps(flows);
    assert.deepEqual(o.map((x) => [x.recipe, x.replacement, x.mode]), [
      ["feature-flow", "build", "typed"],
      ["review-slice", "critique", "typed"],
      ["verification-loop", "prove", "opt-in"],
    ]);
    assert.ok(o.every((x) => x.shipped && !x.replaces));
    assert.deepEqual(withoutReplaced(RECIPES, flows), { names: RECIPES, skipped: [] });
    const rows = flowsDoctorRows(ctx(home));
    assert.equal(rows.length, 3);
    assert.ok(rows.every((r) => r.code === "flows.overlap" && r.ok));
    assert.match(rows[0].note, /^flow@agent-daemon-memory-preview 3\.5\.0 \(lite\): feature-flow \(triggers on its own\) and \/flow:build \(typed only\); different invocation modes, so ad keeps feature-flow$/);
    assert.match(rows[2].note, /\/flow:prove \(opt-in\)/);
  } finally {
    rm(home);
  }
});

test("full <flows>: its map adds bug-flow ↔ fix and big-feature-flow ↔ project; still typed, so nothing skipped", () => {
  const home = makeHome({ skills: FULL_SKILLS, version: "3.7.0" });
  try {
    const flows = installedFlows(ctx(home));
    assert.equal(flows.edition, "full");
    const o = flowsOverlaps(flows);
    assert.deepEqual(o.map((x) => x.recipe), ["feature-flow", "review-slice", "verification-loop", "bug-flow", "big-feature-flow"]);
    assert.equal(skippedRecipes(flows).size, 0);
    assert.equal(flowsDoctorRows(ctx(home)).length, 5);
  } finally {
    rm(home);
  }
});

// A full version whose replacements match scope and mode: the skip path, and the leftover row.
const scopeRow = (recipe, replacement, over = {}) => ({ recipe, replacement, scope: "s", replacementScope: "s", recipeMode: "auto", mode: "auto", ...over });
const MATCHING = {
  full: [
    scopeRow("feature-flow", "build"),
    scopeRow("review-slice", "critique", { replacementScope: "narrower" }),
    scopeRow("verification-loop", "prove", { mode: "opt-in" }),
    scopeRow("bug-flow", "missing-skill"),
  ],
};

test("full <flows> with a matching replacement: skipped only when scope AND mode match and it ships", () => {
  const home = makeHome({ skills: FULL_SKILLS });
  const skillsDir = path.join(home, ".claude", "skills");
  try {
    const flows = installedFlows(ctx(home));
    assert.deepEqual([...skippedRecipes(flows, MATCHING)], ["feature-flow"]);
    assert.deepEqual(withoutReplaced(RECIPES, flows, MATCHING), { names: RECIPES.filter((r) => r !== "feature-flow"), skipped: ["feature-flow"] });
    // lite has no row in this map: nothing skipped there
    const lite = makeHome({ skills: LITE_SKILLS });
    try {
      assert.equal(skippedRecipes(installedFlows(ctx(lite)), MATCHING).size, 0);
    } finally {
      rm(lite);
    }
    fs.mkdirSync(path.join(skillsDir, "feature-flow"), { recursive: true });
    const rows = flowsDoctorRows({ ...ctx(home), skillsDirs: [skillsDir] }, MATCHING);
    const notes = rows.map((r) => `${r.code} ${r.ok} ${r.note.replace(/^.*?\): /, "")}`);
    assert.match(notes[0], /^flows\.overlap true .*ad init skips feature-flow/);
    assert.match(notes[1], /^flows\.leftover false .*feature-flow is a leftover copy.*ad skill remove feature-flow$/);
    assert.match(notes[2], /different scopes, so ad keeps review-slice$/);
    assert.match(notes[3], /different invocation modes, so ad keeps verification-loop$/);
    assert.match(notes[4], /doesn't ship missing-skill, so ad keeps bug-flow$/);
  } finally {
    rm(home);
  }
});

test("session-close and orchestrate-team are never skipped, even by a matching map", () => {
  const home = makeHome({ skills: FULL_SKILLS });
  try {
    const flows = installedFlows(ctx(home));
    const map = { full: [scopeRow("session-close", "build"), scopeRow("orchestrate-team", "parallel")] };
    assert.equal(skippedRecipes(flows, map).size, 0);
    assert.deepEqual(withoutReplaced(RECIPES, flows, map).skipped, []);
    assert.deepEqual([...NEVER_SKIP].sort(), ["orchestrate-team", "session-close"]);
  } finally {
    rm(home);
  }
});

test("the shipped map: real ad recipes, real flows names, no engine front-end, F1-lite skips none", async () => {
  const index = await buildSkillIndex(SKILLS);
  for (const [edition, rows] of Object.entries(REPLACEMENTS)) {
    for (const r of rows) {
      assert.ok(index.has(r.recipe), `${edition}: ${r.recipe} is one of ad's skills`);
      assert.ok(!NEVER_SKIP.includes(r.recipe), `${edition}: ${r.recipe} is never replaced`);
      if (edition === "lite") assert.ok(LITE_SKILLS.includes(r.replacement), `lite: ${r.replacement} ships in F1-lite`);
    }
  }
  assert.ok(REPLACEMENTS.lite.every((r) => r.mode !== r.recipeMode), "F1-lite replaces none");
  for (const r of REPLACEMENTS.lite) assert.ok(REPLACEMENTS.full.some((f) => f.recipe === r.recipe), `full keeps the ${r.recipe} row`);
});

function run(args, home, cwd) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, AD_TOOL_SHELL: "", CLAUDE_CONFIG_DIR: "" };
  delete env.AD_ROOT;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args, "--cwd", cwd], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.on("close", (code) => resolve({ code, stdout }));
  });
}
const listSkills = (home) => fs.readdirSync(path.join(home, ".claude", "skills")).sort();

test("ad init installs the same skills with and without lite <flows>; ad doctor reports the overlaps", async () => {
  const bare = makeHome();
  const withFlows = makeHome({ skills: LITE_SKILLS });
  try {
    const out = {};
    for (const [name, home] of [["bare", bare], ["flows", withFlows]]) {
      const project = path.join(home, "project");
      fs.mkdirSync(project);
      const init = await run(["init", "--profile", "developer", "--skills-mode", "manual"], home, project);
      assert.equal(init.code, 0, init.stdout.slice(-800));
      assert.doesNotMatch(init.stdout, /Skipped/);
      out[name] = { skills: listSkills(home), doctor: (await run(["doctor"], home, project)).stdout };
    }
    assert.ok(out.bare.skills.includes("orchestrate-team") && out.bare.skills.includes("review-slice"));
    assert.deepEqual(out.flows.skills, out.bare.skills);
    assert.doesNotMatch(out.bare.doctor, /flows\./);
    assert.equal(out.flows.doctor.match(/flows\.overlap/g)?.length, 3);
    assert.match(out.flows.doctor, /review-slice \(triggers on its own\) and \/flow:critique \(typed only\)/);
  } finally {
    rm(bare);
    rm(withFlows);
  }
});
