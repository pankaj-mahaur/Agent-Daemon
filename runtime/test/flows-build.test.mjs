// F1b: buildFlows() and the <flows> plugin it writes (plugin-skills-workflows 05 §F1b; 03 §2.1,
// §4): the tree (skills, 9 agent files, 4 workflows, the guard hooks in exec form, server/ and its
// closure, bin/, README, LICENSE, NOTICE), the built server's verbs, that building or installing
// it leaves memory's plugin (its MCP server, hooks and release artifacts) byte-identical, and the
// `flows status --allow` paste block (v15.2).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build, FLOWS_GUARD_MATCHER, FLOWS_PLUGIN, TARGETS } from "../scripts/build-host-packages.mjs";
import { pasteBlock, PREFIX as PASTE_PREFIX } from "../src/flows/paste-block.mjs";
import { PREFIX } from "../src/flows/render-claude.mjs";
import { screenBash } from "../src/flows/bash-screen.mjs";
import { snapshotLines } from "../src/flows/templates.mjs";

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "flows-build-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
const out = path.join(tmp, "out");
build({ out, targets: ["flows"] });
const PLUGIN = path.join(out, "flows", "plugins", FLOWS_PLUGIN);
const ls = (d) => fs.readdirSync(path.join(PLUGIN, d)).sort();

test("the plugin tree: skills, 10 agents, 6 workflows, hooks, server, bin, README, LICENSE, NOTICE", () => {
  assert.equal(FLOWS_PLUGIN, PREFIX);
  assert.equal(PASTE_PREFIX, PREFIX);
  assert.deepEqual(ls("agents").length, 10);
  assert.deepEqual(ls("workflows"), ["build-run.js", "critique-run.js", "fix-run.js", "iterate-run.js", "parallel-run.js", "project-run.js"]);
  assert.deepEqual(ls("skills"), ["apply", "build", "critique", "evolve", "fix", "iterate", "next", "parallel", "plan", "project", "prove", "retro", "undo"]);
  assert.deepEqual(ls("bin"), ["flows-apply", "flows-pointer-check"]);
  for (const f of ["README.md", "LICENSE", "NOTICE", ".claude-plugin/plugin.json", ".claude-plugin/icon.png", "hooks/hooks.json", "server/flows.mjs", "server/package.json"]) assert.ok(fs.existsSync(path.join(PLUGIN, f)), f);
  const pj = JSON.parse(fs.readFileSync(path.join(PLUGIN, ".claude-plugin", "plugin.json"), "utf8"));
  assert.equal(pj.name, "flow");
  assert.match(pj.description, /^agent-daemon-memory flows: /);
  if (process.platform !== "win32") for (const b of ls("bin")) assert.ok(fs.statSync(path.join(PLUGIN, "bin", b)).mode & 0o111, `${b} is executable`);
  assert.match(fs.readFileSync(path.join(PLUGIN, "README.md"), "utf8"), /screening, not a sandbox/);
  assert.match(fs.readFileSync(path.join(PLUGIN, "README.md"), "utf8"), /core\.filemode=false/);
  const mk = JSON.parse(fs.readFileSync(path.join(out, "flows", ".claude-plugin", "marketplace.json"), "utf8"));
  assert.equal(mk.plugins[0].name, "flow");
  assert.notEqual(mk.name, "agent-daemon", "its own preview marketplace");
});

test("hooks: the guard in exec form on the six tools, PostToolUse and PostToolUseFailure logging", () => {
  const h = JSON.parse(fs.readFileSync(path.join(PLUGIN, "hooks", "hooks.json"), "utf8")).hooks;
  assert.deepEqual(Object.keys(h).sort(), ["PostToolUse", "PostToolUseFailure", "PreToolUse"]);
  assert.equal(FLOWS_GUARD_MATCHER, "Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell");
  for (const [ev, verb] of [["PreToolUse", "guard"], ["PostToolUse", "post"], ["PostToolUseFailure", "post"]]) {
    assert.equal(h[ev][0].matcher, FLOWS_GUARD_MATCHER);
    assert.deepEqual(h[ev][0].hooks[0].args, ["${CLAUDE_PLUGIN_ROOT}/server/flows.mjs", verb], ev);
    assert.equal(h[ev][0].hooks[0].command, "node");
  }
  assert.doesNotMatch(JSON.stringify(h), /Read|Grep|Glob/, "plain reading costs nothing");
});

test("the built server runs: context prints the grammar; guard is silent outside a run", () => {
  const env = { ...process.env, AD_ROOT: path.join(tmp, "ad"), HOME: tmp, USERPROFILE: tmp };
  const ctx = spawnSync(process.execPath, [path.join(PLUGIN, "server", "flows.mjs"), "context", "--host", "claude-code", "--project", tmp], { env, encoding: "utf8" });
  assert.equal(ctx.status, 0);
  assert.match(ctx.stdout, /^flows-context: 1\n/);
  assert.match(ctx.stdout, /\nhost-version: unknown\n/);
  const g = spawnSync(process.execPath, [path.join(PLUGIN, "server", "flows.mjs"), "guard"], { env, input: JSON.stringify({ session_id: "s", agent_id: "a", tool_name: "Bash", tool_input: { command: "rm -rf /" } }), encoding: "utf8" });
  assert.equal(g.status, 0);
  assert.equal(g.stdout, "");
  if (process.platform !== "win32") {
    const pc = spawnSync(path.join(PLUGIN, "bin", "flows-pointer-check"), ["--run", "r251128-abcd", "--root", tmp], { env, encoding: "utf8" });
    assert.equal(pc.status, 3);
    assert.match(pc.stdout, /^flows-pointer-check: no/);
  }
});

const treeHash = (dir) => {
  const h = crypto.createHash("sha256");
  for (const f of fs.readdirSync(dir, { recursive: true }).map(String).sort()) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isFile()) h.update(f).update(fs.readFileSync(p));
  }
  return h.digest("hex");
};

test("flows never joins the memory build: default targets exclude it, mixing is refused, memory's tree is unchanged", () => {
  assert.ok(!TARGETS.includes("flows"));
  assert.throws(() => build({ out: path.join(tmp, "mix"), targets: ["claude-code", "flows"] }), /builds alone/);
  const a = path.join(tmp, "mem-a");
  const b = path.join(tmp, "mem-b");
  build({ out: a, targets: ["claude-code"] });
  build({ out: path.join(tmp, "flows-only"), targets: ["flows"] });
  build({ out: b, targets: ["claude-code"] });
  assert.equal(treeHash(path.join(a, "claude-code")), treeHash(path.join(b, "claude-code")));
  const memHooks = fs.readFileSync(path.join(a, "claude-code", "plugins", "agent-daemon-memory", "hooks", "hooks.json"), "utf8");
  assert.doesNotMatch(memHooks, /flows/);
  const memServer = path.join(a, "claude-code", "plugins", "agent-daemon-memory", "server");
  assert.equal(fs.existsSync(path.join(memServer, "src", "flows")), false, "memory's server carries no flows code");
});

test("the paste block (v15.2): -C wildcard templates, the default-mode Edit/Write pair, the workflows, the bin/ bare-name rule", () => {
  const T = "/home/u/proj";
  const d = pasteBlock({ T, root: "/home/u/.agent-daemon" });
  const r = d.rules;
  assert.ok(r.includes('Bash(git -C "/home/u/proj/.claude/worktrees/flows-*" status --porcelain)'));
  assert.ok(r.includes("Edit(//home/u/proj/.claude/worktrees/**)") && r.includes("Write(//home/u/proj/.claude/worktrees/**)"));
  for (const p of ["build", "iterate", "critique", "parallel", "fix", "project"]) assert.ok(r.includes(`Workflow(flow:${p}-run)`), p);
  assert.ok(r.includes("Bash(flows-pointer-check:*)"));
  assert.ok(!r.some((x) => /flows-apply/.test(x)), "flows-apply is never pre-approved");
  assert.ok(!r.some((x) => /^Bash\(cd [^)]*&& git/.test(x)), "never cd … && git");
  assert.ok(!r.some((x) => /^Bash\(env GIT_INDEX_FILE=[^ ]*:\*\)$|^Bash\(env:\*\)$/.test(x)), "never a prefix rule after env GIT_INDEX_FILE=");
  assert.ok(r.filter((x) => x.startsWith("Bash(") && x.includes(" git ")).every((x) => /git -C "/.test(x)));
  const ae = pasteBlock({ T, mode: "acceptEdits" }).rules;
  assert.ok(!ae.some((x) => /^(Edit|Write)\(/.test(x)), "acceptEdits needs no path pair");
  assert.equal(pasteBlock({ T: "C:\\Users\\u\\proj" }).rules.find((x) => x.startsWith("Edit(")), "Edit(//c/Users/u/proj/.claude/worktrees/**)");
  assert.match(d.text, /permissions/);
  assert.throws(() => pasteBlock({ T: '/x"y' }));
});

test("the paste block's snapshot rules match the lines the guard allows", () => {
  const T = "/home/u/proj";
  const W = `${T}/.claude/worktrees/flows-r251128-abcd`;
  const rules = pasteBlock({ T }).rules.filter((x) => x.startsWith("Bash("));
  const toRe = (rule) => new RegExp("^" + rule.slice(5, -1).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
  const lines = snapshotLines({ root: W, meta: `${W}/.flows-meta`, runId: "r251128-abcd", name: "end-1", parent: "a".repeat(40) }).fill("b".repeat(40), "c".repeat(40));
  const ctx = { writeRoots: [W], readRoots: [], meta: `${W}/.flows-meta`, tmp: null, protect: [T], home: "/home/u", platform: "linux", runId: "r251128-abcd", real: (p) => p, toolchain: [] };
  for (const l of lines) {
    assert.ok(rules.some((r) => toRe(r).test(l)), `no rule covers ${l}`);
    assert.equal(screenBash(l, ctx), null, l);
  }
});

test("server status --allow prints the block; anything else is F1c's", () => {
  const srv = path.join(PLUGIN, "server", "flows.mjs");
  const ok = spawnSync(process.execPath, [srv, "status", "--allow", "--project", tmp], { encoding: "utf8" });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /Workflow\(flow:iterate-run\)/);
  const no = spawnSync(process.execPath, [srv, "status"], { encoding: "utf8" });
  assert.equal(no.status, 2);
});
