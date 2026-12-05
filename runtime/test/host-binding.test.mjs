// G1.1 project binding per host (S-BIND): fixtures fake what each host gives
// the server (args, env, working folder); no real installs. An unbound server
// serves nothing.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveMemoryScope } from "../src/memory/scope.mjs";
import { cwdMayBind, pluginRootOf, unboundText, unexpandedVar } from "../src/memory/host-binding.mjs";
import { hostId } from "../src/memory/host-ids.mjs";

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "ad-bind-"));
  const home = path.join(root, "home");
  const mk = (...p) => { const d = path.join(...p); mkdirSync(d, { recursive: true }); return d; };
  const project = mk(home, "work", "app");
  mk(project, ".git");
  // A plugin installed from a marketplace clone: a git repo of its own.
  const market = mk(home, "plugins", "market");
  mk(market, ".git");
  const plugin = mk(market, "agent-daemon-memory");
  const notes = [];
  const scope = (o) => resolveMemoryScope({ home, env: {}, note: (t) => notes.push(t), ...o });
  return { root, home, project, plugin, notes, scope, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("VS Code: --project ${workspaceFolder} (expanded) binds; the default cwd (the workspace) binds too", () => {
  const f = fixture();
  try {
    assert.equal(f.scope({ host: "vscode", project: f.project, cwd: f.plugin }).dir, f.project);
    const s = f.scope({ host: "vscode", cwd: f.project });
    assert.equal(s.kind, "project");
    assert.equal(s.source, "cwd");
  } finally { f.done(); }
});

test("VS Code agent plugin: a cwd inside the injected CLAUDE_PLUGIN_ROOT never binds", () => {
  const f = fixture();
  try {
    const s = f.scope({ host: "vscode", cwd: f.plugin, env: { CLAUDE_PLUGIN_ROOT: f.plugin } });
    assert.equal(s.kind, "unbound");
  } finally { f.done(); }
});

test("Cursor: --project ${workspaceFolder} binds; left unexpanded it is skipped with a note", () => {
  const f = fixture();
  try {
    assert.equal(f.scope({ host: "cursor", project: f.project, cwd: f.plugin, env: { CURSOR_PLUGIN_ROOT: f.plugin } }).dir, f.project);
    const s = f.scope({ host: "cursor", project: "${workspaceFolder}", cwd: f.plugin, env: { CURSOR_PLUGIN_ROOT: f.plugin } });
    assert.equal(s.kind, "unbound");
    assert.match(f.notes.join("\n"), /left \$\{workspaceFolder\} unexpanded/);
  } finally { f.done(); }
});

test("Kiro: only an absolute --project binds; the working folder never does", () => {
  const f = fixture();
  try {
    assert.equal(hostId("kiro"), "kiro");
    assert.equal(f.scope({ host: "kiro", project: f.project }).dir, f.project);
    assert.equal(f.scope({ host: "kiro", cwd: f.project }).kind, "unbound");
    assert.equal(f.scope({ host: "kiro", project: "${KIRO_WORKSPACE}", cwd: f.project }).kind, "unbound");
  } finally { f.done(); }
});

test("Agent Plugins: the plugin folder (a git clone) never binds; --project does", () => {
  const f = fixture();
  try {
    assert.equal(f.scope({ host: "agent-plugins", cwd: f.plugin, env: { PLUGIN_ROOT: f.plugin } }).kind, "unbound");
    assert.equal(f.scope({ host: "agent-plugins", cwd: f.project }).kind, "unbound");
    assert.equal(f.scope({ host: "agent-plugins", project: f.project, cwd: f.plugin }).dir, f.project);
  } finally { f.done(); }
});

test("helpers: plugin roots, unexpanded values, per-host unbound text", () => {
  const p = path.resolve("/x/plug");
  assert.equal(pluginRootOf(path.join(p, "server"), { env: { PLUGIN_ROOT: p } }), "PLUGIN_ROOT");
  assert.equal(pluginRootOf(path.resolve("/x/plugin2"), { env: { PLUGIN_ROOT: p } }), null, "a sibling with a shared prefix isn't inside");
  assert.equal(pluginRootOf(p, { env: { PLUGIN_ROOT: "${PLUGIN_ROOT}" } }), null);
  assert.equal(cwdMayBind("claude-code", p, { env: {} }), true);
  assert.equal(unexpandedVar("${workspaceFolder}"), "${workspaceFolder}");
  assert.equal(unexpandedVar("/a/b"), null);
  for (const h of ["vscode", "cursor", "kiro", "agent-plugins", null]) assert.match(unboundText(h), /isn't bound to a project.*To bind it: /);
  assert.match(unboundText("kiro"), /\.kiro\/settings\/mcp\.json/);
});

test("the server normalizes --host before binding: --host Kiro never binds its git working folder", async () => {
  const { spawn } = await import("node:child_process");
  const { readFileSync, existsSync } = await import("node:fs");
  const f = fixture();
  try {
    const dbg = path.join(f.root, "bind.json");
    const server = path.join(import.meta.dirname, "..", "src", "mcp", "memory-server.mjs");
    const env = { ...process.env, HOME: f.home, USERPROFILE: f.home, AD_MEMORY_DEBUG_FILE: dbg, AD_MEMORY_PROJECT: "", CLAUDE_PROJECT_DIR: "" };
    const child = spawn(process.execPath, [server, "--host", "Kiro"], { cwd: f.project, env, stdio: ["pipe", "ignore", "ignore"] });
    for (let i = 0; i < 100 && !existsSync(dbg); i++) await new Promise((r) => setTimeout(r, 50));
    child.stdin.end();
    await new Promise((r) => child.on("exit", r));
    assert.equal(JSON.parse(readFileSync(dbg, "utf8")).kind, "unbound");
  } finally { f.done(); }
});
