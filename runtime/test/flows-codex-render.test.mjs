// F1e: rendering the flows sources for Codex (plugin-skills-workflows 03 §2.2). Goldens pin every
// byte of the default profile and the budget profile's skill folders (a profile change
// re-renders them); AD_UPDATE_GOLDEN=1 rewrites them. Presets are rendered from whatever the
// catalog's sources hold, so a preset another lane adds renders the same way.

import { test } from "node:test";
import assert from "node:assert/strict";
import { assertGolden } from "../testkit/golden.mjs";
import { loadSources } from "../src/flows/sources.mjs";
import { CODEX_LATER, codexTierTable, renderCodex, SERVER_PLACEHOLDER } from "../src/flows/render-codex.mjs";

const SRC = loadSources();
// `project` reaches Codex with F2; its absence is checked below.
const CODEX_PRESETS = SRC.presets.filter((s) => !CODEX_LATER.has(s.name));

test("presets held for a later Codex part render no Codex files", () => {
  const files = renderCodex(SRC);
  for (const name of CODEX_LATER) assert.ok(!Object.keys(files).some((p) => p.startsWith(`skills/flow-${name}/`)), name);
});
const TREE = renderCodex(SRC);

test("every preset and block is a skill folder, every role an agent file", () => {
  for (const s of CODEX_PRESETS) {
    assert.ok(TREE[`skills/flow-${s.name}/SKILL.md`], s.name);
    assert.equal(TREE[`skills/flow-${s.name}/agents/openai.yaml`], "policy:\n  allow_implicit_invocation: false\n");
  }
  for (const b of SRC.blocks) assert.ok(TREE[`skills/flow-${b.name}/SKILL.md`], b.name);
  for (const r of SRC.roles.filter((r) => r.name !== "researcher")) assert.match(TREE[`agents/flow-${r.name}.toml`], new RegExp(`^name = "flow-${r.name}"`));
});

test("a role only the held-back presets spawn gets no agent file, and the held-back presets still render", () => {
  assert.ok(!("agents/flow-researcher.toml" in TREE), "researcher is spawned only by project");
  assert.equal(Object.keys(TREE).filter((p) => p.startsWith("agents/")).length, SRC.roles.length - 1);
  // Enabling project at F2 must not throw on a missing part or variable: rendering it is part of every render.
  assert.doesNotThrow(() => renderCodex({ ...SRC, presets: SRC.presets.filter((s) => s.name === "project") }));
});

test("fix carries no workflow-script text on Codex (args, relaunch, result state)", () => {
  const fix = TREE["skills/flow-fix/SKILL.md"];
  assert.doesNotMatch(fix, /relaunch|`args`|`hint`|needs-input|replayed/);
  assert.match(fix, /`depth` \(`full` or `light`/);
});

test("goldens: default profile", () => {
  for (const [p, text] of Object.entries(TREE)) assertGolden(`flows/codex/${p}`, text);
  assertGolden("flows/codex/INDEX", Object.keys(TREE).join("\n"));
});

test("goldens: a profile change re-renders only the skill folders", () => {
  const budget = renderCodex(SRC, { profile: "budget" });
  const changed = Object.keys(budget).filter((p) => budget[p] !== TREE[p]);
  assert.ok(changed.length > 0);
  for (const p of changed) assert.match(p, /^skills\/flow-[a-z-]+\/SKILL\.md$/);
  for (const s of CODEX_PRESETS) assertGolden(`flows/codex-budget/skills/flow-${s.name}/SKILL.md`, budget[`skills/flow-${s.name}/SKILL.md`]);
});

test("Codex text: no Claude Code spellings, no model, no workflow tool, labelled unguarded", () => {
  for (const [p, text] of Object.entries(TREE)) {
    assert.doesNotMatch(text, /\{\{|@flows:/, p);
    assert.doesNotMatch(text, /\/flow:|CLAUDE_PLUGIN_ROOT|CLAUDE_PROJECT_DIR|disable-model-invocation|allowed-tools/, p);
    if (p.endsWith(".toml")) assert.doesNotMatch(text, /^(model|model_reasoning_effort)\s*=/m, p);
  }
  for (const s of CODEX_PRESETS) {
    const t = TREE[`skills/flow-${s.name}/SKILL.md`];
    assert.match(t, /no workflow scripts/, s.name);
    assert.match(t, /writes and tests run one part at a time/, s.name);
    if (s.name !== "critique") assert.match(t, /unguarded/, s.name);
    assert.ok(t.includes(`${SERVER_PLACEHOLDER} context --host codex`), s.name);
  }
});

test("the role table: every role on the session model, effort from the profile", () => {
  const t = codexTierTable(SRC.tiers, "default");
  assert.match(t, /\| planner \| deep \| high \|/);
  assert.match(codexTierTable(SRC.tiers, "inherit"), /\| planner \| inherit \| session \|/);
  assert.throws(() => codexTierTable(SRC.tiers, "nope"), /unknown profile/);
});

test("the server path is substituted where setup passes it", () => {
  const t = renderCodex(SRC, { server: `node "/x/run.mjs" flows` });
  assert.ok(Object.values(t).every((x) => !x.includes(SERVER_PLACEHOLDER)));
});
