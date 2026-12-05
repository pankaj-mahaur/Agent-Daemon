// F1a: the flows sources, their composition and rendering for Claude Code, the structure
// checks, the lint (print blocks and false-positive fixtures) and the budgets
// (plugin-skills-workflows 03 §2.1, §4, §9, §10; 05 §F1a). Goldens pin every rendered byte
// (AD_UPDATE_GOLDEN=1 rewrites them). Each named mutation from 05 §F1a is applied to a copy
// and must be caught.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { assertGolden } from "../testkit/golden.mjs";
import { loadSources, parseFrontmatter } from "../src/flows/sources.mjs";
import { compose } from "../src/flows/compose.mjs";
import { CONTEXT_ALLOWED_TOOLS, renderClaude } from "../src/flows/render-claude.mjs";
import { agentCalls, validateTree } from "../src/flows/validate.mjs";
import { lintMarkdown, lintScript, lintTree } from "../src/flows/lint.mjs";
import { BUDGETS, measureBudgets } from "../src/flows/budgets.mjs";
import { HOST_BUNDLED, MODEL_SKILLS, PRESETS, ROLES, TYPED_BLOCKS, LATER_BLOCKS, WORKFLOWS } from "../src/flows/catalog.mjs";

const SRC = loadSources();
const TREE = renderClaude(SRC);

test("the rendered tree is the F1-lite catalog: 4 presets, 4 typed blocks, next and prove, 9 roles, 4 workflows", () => {
  const skills = Object.keys(TREE).filter((p) => p.startsWith("skills/")).map((p) => p.split("/")[1]).sort();
  assert.deepEqual(skills, [...PRESETS, ...TYPED_BLOCKS, ...LATER_BLOCKS, ...MODEL_SKILLS].sort());
  assert.deepEqual(Object.keys(TREE).filter((p) => p.startsWith("agents/")).map((p) => p.slice(7, -3)).sort(), [...ROLES].sort());
  assert.deepEqual(Object.keys(TREE).filter((p) => p.startsWith("workflows/")).map((p) => p.slice(10, -3)).sort(), [...WORKFLOWS].sort());
});

test("goldens: every rendered file", () => {
  // .js goldens get a .txt suffix: node --test runs any .js file under test/.
  for (const [p, text] of Object.entries(TREE)) assertGolden(`flows/claude/${p}${p.endsWith(".js") ? ".txt" : ""}`, text);
  assertGolden("flows/claude/INDEX", Object.keys(TREE).join("\n"));
});

test("no rendered text keeps a placeholder or include", () => {
  for (const [p, text] of Object.entries(TREE)) {
    assert.doesNotMatch(text, /\{\{/, p);
    assert.doesNotMatch(text, /@flows:/, p);
  }
});

test("presets inject flows context with the scoped allowed-tools, and carry the fallback table", () => {
  for (const name of PRESETS) {
    const text = TREE[`skills/${name}/SKILL.md`];
    assert.equal(parseFrontmatter(text).front["allowed-tools"], CONTEXT_ALLOWED_TOOLS);
    assert.match(text, /```flows-context\n!`node "\$\{CLAUDE_PLUGIN_ROOT\}\/server\/flows\.mjs" context --host claude-code --project "\$\{CLAUDE_PROJECT_DIR\}"`\n```/);
    assert.match(text, /\| sonnet \| haiku\/low \| -\/high \|/);
    assert.doesNotMatch(text, /\| sonnet \|[^\n]*opus/, "the fallback table never puts opus on a Sonnet session");
  }
  assert.match(TREE["skills/prove/SKILL.md"], /context --host claude-code --project "\$\{CLAUDE_PROJECT_DIR\}" --section prove`/);
});

test("the structure checks pass, the lint is clean and the budgets hold", () => {
  assert.deepEqual(validateTree(TREE), []);
  assert.deepEqual(lintTree(TREE), []);
  const b = measureBudgets(TREE);
  assert.deepEqual(b.findings, []);
  assert.ok(b.modelChars <= BUDGETS.modelSkillsChars, `next + prove: ${b.modelChars}`);
});

test("compose: includes, variables, unknown names, cycles", () => {
  const parts = { a: "A {{x}}\n{{> b}}", b: "B", loop1: "{{> loop2}}", loop2: "{{> loop1}}" };
  assert.equal(compose("top\n{{> a}}\nend {{x}}", { parts, vars: { x: "1" } }), "top\nA 1\nB\nend 1");
  assert.throws(() => compose("{{> nope}}", { parts, vars: {} }), /unknown include/);
  assert.throws(() => compose("{{y}}", { parts, vars: {} }), /unknown variable/);
  assert.throws(() => compose("{{> loop1}}", { parts, vars: {} }), /include cycle/);
});

test("parseFrontmatter refuses what it can't read", () => {
  assert.throws(() => parseFrontmatter("---\nname x\n---\n"), /isn't key: value/);
  assert.throws(() => parseFrontmatter("---\nname: a\nname: b\n---\n"), /twice/);
  assert.throws(() => parseFrontmatter("---\ntools: [Read, Bash(x)]\n---\n"), /bare word/);
  assert.deepEqual(parseFrontmatter('---\na: "q"\nb: true\nc: [X, Y]\nd: w v\n---\nbody').front, { a: "q", b: true, c: ["X", "Y"], d: "w v" });
});

// --- the lint: fixtures ---

const CASES = fs.readFileSync(new URL("./fixtures/flows/lint-cases.md", import.meta.url), "utf8").replace(/\r\n/g, "\n").split(/^=== /m).slice(1).map((c) => {
  const nl = c.indexOf("\n");
  return { want: c.slice(0, nl).trim(), md: c.slice(nl + 1).replace(/\n+$/, "\n") };
});

test("lint fixtures: each flagged case raises its rule; false-positive fixtures raise nothing", () => {
  assert.ok(CASES.filter((c) => c.want === "none").length >= 8, "false-positive fixtures");
  for (const { want, md } of CASES) {
    const got = lintMarkdown("case.md", md).map((f) => f.rule);
    if (want === "none") assert.deepEqual(got, [], `false positive in:\n${md}`);
    else assert.ok(got.includes(want), `missed ${want} in:\n${md}\n(got ${got.join(", ") || "nothing"})`);
  }
});

test("lint: workflow scripts are command-shaped on every line", () => {
  assert.deepEqual(lintScript("w.js", "await call('tester', ['git -C \"' + A.root + '\" status'], 'v')").map((f) => f.rule), []);
  assert.ok(lintScript("w.js", "await call('tester', ['cd \"' + A.root + '\" && git status'], 'v')").some((f) => f.rule === "cd-git"));
  assert.ok(lintScript("w.js", "await call('tester', ['agent-daemon-memory review'], 'v')").some((f) => f.rule === "pkg-verb"));
});

// --- mutations (05 §F1a): each applied to a copy of the rendered tree or sources ---

const mutate = (path, fn) => ({ ...TREE, [path]: fn(TREE[path]) });
const rules = (tree) => [...validateTree(tree), ...lintTree(tree)].map((f) => f.rule);

test("mutation: a preset loses disable-model-invocation", () => {
  for (const p of PRESETS) assert.ok(rules(mutate(`skills/${p}/SKILL.md`, (t) => t.replace("disable-model-invocation: true\n", ""))).includes("typed"), p);
  assert.ok(rules(mutate("skills/plan/SKILL.md", (t) => t.replace("disable-model-invocation: true\n", ""))).includes("typed"));
});

test("mutation: a role file gains a model field", () => {
  for (const r of ROLES) assert.ok(rules(mutate(`agents/${r}.md`, (t) => t.replace("\ntools:", "\nmodel: opus\ntools:"))).includes("agent-model"), r);
});

test("mutation: a flows skill, block, role or workflow takes a host-bundled name", () => {
  for (const name of ["verify", "run", "debug", "batch", "simplify", "code-review", "loop", "goal"]) assert.ok(HOST_BUNDLED.includes(name), name);
  const renameSkill = (from, to) => {
    const t = { ...TREE };
    t[`skills/${to}/SKILL.md`] = t[`skills/${from}/SKILL.md`].replace(`name: ${from}\n`, `name: ${to}\n`);
    delete t[`skills/${from}/SKILL.md`];
    return t;
  };
  assert.ok(rules(renameSkill("prove", "verify")).includes("bundled-name"), "self-triggering skill");
  assert.ok(rules(renameSkill("iterate", "loop")).includes("bundled-name"), "preset");
  assert.ok(rules(renameSkill("plan", "debug")).includes("bundled-name"), "typed block");
  const role = { ...TREE, "agents/run.md": TREE["agents/scout.md"].replace("name: scout", "name: run") };
  delete role["agents/scout.md"];
  assert.ok(rules(role).includes("bundled-name"), "role");
  const wf = { ...TREE, "workflows/batch.js": TREE["workflows/build-run.js"].replace("name: 'build-run'", "name: 'batch'") };
  delete wf["workflows/build-run.js"];
  assert.ok(rules(wf).includes("bundled-name"), "workflow");
});

test("mutation: a workflow agent() call lacks agentType", () => {
  for (const w of WORKFLOWS) {
    const t = mutate(`workflows/${w}.js`, (s) => s.replace(", agentType: FLOWS.prefix + ':' + role", ""));
    assert.ok(rules(t).includes("agent-type"), w);
  }
  assert.equal(agentCalls("agent('x', { a: ')' , agentType: 'y' }); agent(\"(\")").length, 2);
});

test("mutation: a git template uses cd … && git instead of git -C", () => {
  const t = mutate("agents/tester.md", (s) => s + '\n```bash\ncd "<your root>" && git status --porcelain\n```\n');
  assert.ok(rules(t).includes("cd-git"));
  const w = mutate("workflows/build-run.js", (s) => s.replace("'Run these checks, then snapshot", "'cd \"' + A.root + '\" && git add -A; then run these checks, then snapshot"));
  assert.ok(rules(w).includes("cd-git"));
});

test("mutation: a read-only role gets Bash (or an edit tool, or Skill)", () => {
  for (const r of ["scout", "planner", "reviewer", "validator", "evaluator"]) {
    for (const tool of ["Bash", "Edit", "PowerShell"]) {
      assert.ok(rules(mutate(`agents/${r}.md`, (s) => s.replace(/^tools: (.*)$/m, `tools: $1, ${tool}`))).includes("read-only"), `${r} + ${tool}`);
    }
  }
  assert.ok(rules(mutate("agents/reviewer.md", (s) => s.replace(/^tools: (.*)$/m, "tools: $1, Skill"))).includes("skill-tool"));
  assert.ok(rules(mutate("agents/implementer.md", (s) => s.replace(/^tools: (.*)$/m, "tools: $1, Skill"))).includes("skill-tool"));
});

test("mutation: the researcher (web tools) gets a repo-reading tool back", () => {
  // A fetched page must not be able to steer a role into the user's files (owner, 5 Dec 2026).
  for (const tool of ["Read", "Grep", "Glob", "Bash"]) {
    assert.ok(rules(mutate("agents/researcher.md", (s) => s.replace(/^tools: (.*)$/m, `tools: $1, ${tool}`))).includes("read-only"), `researcher + ${tool}`);
  }
});

test("mutation: unscoped allowed-tools or a literal model in a workflow", () => {
  assert.ok(rules(mutate("skills/build/SKILL.md", (s) => s.replace(/^allowed-tools: .*$/m, "allowed-tools: Bash"))).includes("allowed-tools"));
  assert.ok(rules(mutate("workflows/build-run.js", (s) => s.replace("{ ...extra, label,", "{ ...extra, model: 'opus', label,"))).includes("workflow-model"));
});

test("mutation: budgets", () => {
  const long = mutate("skills/next/SKILL.md", (s) => s.replace(/^description: .*$/m, `description: ${JSON.stringify("x".repeat(500))}`));
  assert.ok(measureBudgets(long).findings.some((f) => f.rule === "model-skills-chars"));
  const agent = mutate("agents/scout.md", (s) => s.replace(/^description: .*$/m, `description: ${JSON.stringify("x".repeat(151))}`));
  assert.ok(measureBudgets(agent).findings.some((f) => f.rule === "agent-chars"));
  const tenth = { ...TREE, "agents/extra.md": TREE["agents/scout.md"] };
  assert.ok(measureBudgets(tenth).findings.some((f) => f.rule === "agents"));
  const wf = mutate("workflows/build-run.js", (s) => s.replace(/description: '[^']*'/, `description: '${"x".repeat(201)}'`));
  assert.ok(measureBudgets(wf).findings.some((f) => f.rule === "workflow-chars"));
  const fifth = { ...TREE, "workflows/extra-run.js": TREE["workflows/build-run.js"] };
  assert.ok(measureBudgets(fifth).findings.some((f) => f.rule === "workflows"));
  const listed = mutate("skills/build/SKILL.md", (s) => s.replace("disable-model-invocation: true\n", ""));
  assert.ok(measureBudgets(listed).modelChars > measureBudgets(TREE).modelChars, "an untyped preset counts in the listing");
});

test("mutation (sources): a role gains a model, or a source names itself apart from its file", () => {
  const withModel = structuredClone(SRC);
  withModel.roles[0].front.model = "opus";
  assert.throws(() => renderClaude(withModel), /frontmatter key model isn't allowed in a role/);
  const renamed = structuredClone(SRC);
  renamed.blocks.find((b) => b.name === "plan").front.name = "debug";
  assert.throws(() => renderClaude(renamed), /differs from the file name/);
});
