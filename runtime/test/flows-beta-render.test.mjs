// F4: rendering the flows sources for the beta hosts (Cursor, Gemini CLI, GitHub Copilot;
// plugin-skills-workflows 03 §2.3). Goldens pin every byte of the default profile;
// AD_UPDATE_GOLDEN=1 rewrites them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { assertGolden } from "../testkit/golden.mjs";
import { loadSources } from "../src/flows/sources.mjs";
import { BETA_HOSTS, BETA_LATER, betaParts, renderBeta, flatSpelling } from "../src/flows/render-beta.mjs";
import { renderCursor } from "../src/flows/render-cursor.mjs";
import { renderGemini } from "../src/flows/render-gemini.mjs";
import { renderCopilot } from "../src/flows/render-copilot.mjs";
import { SERVER_PLACEHOLDER } from "../src/flows/render-codex.mjs";
import { COMMANDS } from "../src/memory-install/command-skills.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { flowsMain } from "../src/flows/cli.mjs";

const SRC = loadSources();
const NOW = SRC.presets.filter((s) => !BETA_LATER.has(s.name));
const NOW_ALL = [...NOW, ...SRC.blocks.filter((s) => !BETA_LATER.has(s.name))];
const HOSTS = {
  cursor: { tree: renderCursor(SRC), cmd: (n) => `.cursor/commands/flow-${n}.md`, agent: (r) => `.cursor/agents/flow-${r}.md` },
  gemini: { tree: renderGemini(SRC), cmd: (n) => `commands/flow/${n}.toml`, agent: (r) => `agents/flow-${r}.md` },
  copilot: { tree: renderCopilot(SRC), cmd: (n) => `.github/prompts/flow-${n}.prompt.md`, agent: (r) => `.github/agents/flow-${r}.agent.md` },
};

for (const [host, h] of Object.entries(HOSTS)) {
  const label = BETA_HOSTS[host];
  test(`${host}: every preset and block a command, every called role an agent, held-back presets and blocks absent`, () => {
    for (const s of NOW_ALL) assert.ok(h.tree[h.cmd(s.name)], s.name);
    for (const name of BETA_LATER) assert.ok(!(h.cmd(name) in h.tree), name);
    for (const r of SRC.roles.filter((r) => r.name !== "researcher")) assert.ok(h.tree[h.agent(r.name)], r.name);
    assert.ok(!(h.agent("researcher") in h.tree), "researcher is spawned only by project");
  });

  test(`${host}: beta label on every file and every listing`, () => {
    for (const [p, t] of Object.entries(h.tree)) {
      if (p.endsWith(".json")) assert.match(t, /beta, untested on Gemini CLI/, p);
      else {
        assert.ok(t.includes(`Beta, untested on ${label}`), p);
        // Cursor's commands are plain Markdown with no description: the listing is the file name.
        if (!p.startsWith(".cursor/commands/")) assert.ok(t.includes(`(beta, untested on ${label})`), `${p}: description`);
      }
    }
  });

  test(`${host}: no workflow-script text, no Claude Code or Codex spellings`, () => {
    for (const [p, t] of Object.entries(h.tree)) {
      assert.doesNotMatch(t, /@flows:|CLAUDE_PLUGIN_ROOT|CLAUDE_PROJECT_DIR|disable-model-invocation|allowed-tools|\$ARGUMENTS|\$flow-|\bCodex\b|`\/goal`/, p);
      assert.doesNotMatch(t.replaceAll("{{args}}", ""), /\{\{/, p);
      if (host !== "gemini") assert.doesNotMatch(t, /\/flow:/, p);
      assert.doesNotMatch(t, /(?<!\/)\bflow:[a-z]/, p);
    }
    const fix = h.tree[h.cmd("fix")];
    assert.doesNotMatch(fix, /relaunch|`args`|`hint`|needs-input|replayed/);
    for (const s of NOW) {
      const t = h.tree[h.cmd(s.name)];
      assert.match(t, new RegExp(`${label} has no workflow scripts`), s.name);
      assert.match(t, /writes and tests run one part at a time/, s.name);
      assert.ok(t.includes(`${SERVER_PLACEHOLDER} context --host ${host}`), s.name);
    }
  });

  test(`${host}: no duplicate listing, and memory's command names stay memory's`, () => {
    const names = Object.keys(h.tree).filter((p) => !p.endsWith(".json")).map((p) => p.replace(/^.*\//, "").replace(/\.(prompt|agent)?\.?(md|toml)$/, ""));
    assert.equal(new Set(names).size, names.length);
    for (const c of COMMANDS) assert.ok(!names.some((n) => n === c || n === `flow-${c}`), c);
    assert.throws(() => renderBeta({ ...SRC, presets: [], blocks: [{ ...SRC.blocks[0], front: { ...SRC.blocks[0].front, name: "recall" } }] }, { host, spell: flatSpelling, args: "", command: ({ name }) => [name, ""], agent: ({ name }) => [name, ""] }), /already listed/);
  });

  test(`${host}: a name used twice (preset and block, or command and role) is refused`, () => {
    const o = { host, spell: flatSpelling, args: "", command: ({ name, kind }) => [kind + name, ""], agent: ({ name }) => ["a/" + name, ""] };
    const b = SRC.blocks[0];
    assert.throws(() => renderBeta({ ...SRC, presets: [], blocks: [b, { ...b, front: { ...b.front } }] }, o), /already listed/);
    assert.throws(() => renderBeta({ ...SRC, presets: [], blocks: [{ ...b, front: { ...b.front, name: "planner" } }] }, o), /already listed/);
  });

  test(`${host}: goldens`, () => {
    for (const [p, text] of Object.entries(h.tree)) assertGolden(`flows/${host}/${p}`, text);
    assertGolden(`flows/${host}/INDEX`, Object.keys(h.tree).join("\n"));
  });
}

test("held-back presets and blocks still render (a missing part fails now, not when they ship)", () => {
  const only = { ...SRC, presets: SRC.presets.filter((s) => BETA_LATER.has(s.name)), blocks: SRC.blocks.filter((s) => BETA_LATER.has(s.name)) };
  assert.doesNotThrow(() => renderCursor(only));
});

test("Gemini refuses text it would expand", () => {
  const b = SRC.blocks[0];
  for (const bad of ["!{ls}", "@{x}"]) assert.throws(() => renderGemini({ ...SRC, presets: [], blocks: [{ ...b, body: b.body + bad }] }), /would expand/, bad);
});

test("Gemini: commands are TOML with a prompt, args as {{args}}, and a manifest named flow", () => {
  const g = HOSTS.gemini.tree;
  assert.match(g["commands/flow/build.toml"], /^description = ".*"\nprompt = """\n/);
  assert.ok(g["commands/flow/build.toml"].includes("Task: {{args}}"));
  assert.doesNotMatch(Object.values(g).join(""), /[!@]\{/, "no shell or file injection syntax");
  assert.equal(JSON.parse(g["gemini-extension.json"]).name, "flow");
});

test("Codex-only advice is dropped and the host is named", () => {
  const p = betaParts("Cursor");
  assert.doesNotMatch(p.workflow, /Codex|\/goal/);
  assert.match(p.workflow, /Cursor has no workflow scripts/);
});

test("a profile change re-renders only the commands", () => {
  const budget = renderCopilot(SRC, { profile: "budget" });
  const changed = Object.keys(budget).filter((p) => budget[p] !== HOSTS.copilot.tree[p]);
  assert.ok(changed.length > 0);
  for (const p of changed) assert.match(p, /^\.github\/prompts\//);
});

test("flows context accepts the beta hosts and names them", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "flows-beta-"));
  try {
    const root = path.join(home, ".agent-daemon");
    fs.mkdirSync(root, { recursive: true });
    const env = { HOME: home, USERPROFILE: home, AD_ROOT: root, PATH: process.env.PATH };
    for (const host of Object.keys(BETA_HOSTS)) {
      const lines = [];
      const code = await flowsMain(["context", "--host", host, "--project", home], { out: (l) => lines.push(String(l)), env, home, root, isTTY: () => false, cwd: home });
      assert.equal(code, 0, lines.join("\n"));
      assert.match(lines.join("\n"), new RegExp(`^host: ${host}$`, "m"));
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
