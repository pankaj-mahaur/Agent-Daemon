// G1.2: Cursor, Copilot, Gemini CLI and Devin Local on the dispatcher. The mapping is
// unit-tested, then each host's doc-derived payloads (test/fixtures/hosts/<host>/doc-payloads.json)
// are replayed through a spawned dispatcher, as the host spawns it, against a real rules snapshot.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { HOOK_PATH } from "../src/hooks/routes.mjs";
import { writeGuards } from "../src/hooks/guards.mjs";
import { ADAPTER_HOSTS, toCanonical, fromCanonical, dispatcherEvent, readAnswer } from "../src/hooks/host-adapters.mjs";
import { hostOf, toolDecision } from "../src/hooks/host-capabilities.mjs";

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "hosts");
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ad-adapters-"));
after(() => fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

const ROOT = path.join(HOME, "ad-root");
const PROJECT = path.join(HOME, "work", "app");
fs.mkdirSync(path.join(PROJECT, ".agent-daemon", "memory"), { recursive: true });
spawnSync("git", ["init", "-q"], { cwd: PROJECT, windowsHide: true });
writeGuards({ projects: { p1: { roots: [PROJECT], rules: [{ id: 1, kind: "command", decision: "ask", reason: "tool0 run needs a look first", rule: { type: "command", program: "tool0", subcommands: ["run"], flags: null } }] } } }, { root: ROOT });
const ENV = { ...process.env, HOME, USERPROFILE: HOME, AD_ROOT: ROOT };
for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "CLAUDE_PROJECT_DIR", "CLAUDE_CODE_ENTRYPOINT", "AD_HOOK_HOST", "AD_MEMORY_DB"]) delete ENV[k];

const fixture = (host) => JSON.parse(fs.readFileSync(path.join(FIX, host, "doc-payloads.json"), "utf8").replaceAll("<PROJECT>", PROJECT.replaceAll("\\", "\\\\")));

function run(host, event, payload) {
  const r = spawnSync(process.execPath, [HOOK_PATH, event, "--host", host, "--memory-only"], { input: JSON.stringify(payload), env: ENV, encoding: "utf8", timeout: 60_000, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

// What a deny looks like on each host (S-HOOKS for G1.2).
const DENY = {
  cursor: (o) => o.permission === "deny" && /tool0/.test(o.agent_message) && typeof o.user_message === "string",
  copilot: (o) => o.permissionDecision === "deny" && /tool0/.test(o.permissionDecisionReason),
  gemini: (o) => o.decision === "deny" && /tool0/.test(o.reason),
  devin: (o) => o.decision === "block" && /tool0/.test(o.reason),
};

test("every adapter host has a fixture, a deny shape and a host entry", () => {
  for (const h of ADAPTER_HOSTS) {
    assert.ok(fixture(h).hooks.length >= 4, h);
    assert.ok(DENY[h], h);
    assert.equal(hostOf({}, { flag: h }), h);
  }
});

test("toCanonical: each host's tool call becomes Claude Code's Bash call with the project cwd", () => {
  for (const h of ADAPTER_HOSTS) {
    for (const { event, payload, label } of fixture(h).hooks.filter((x) => x.event === "tool.before")) {
      const c = toCanonical(h, payload, event);
      assert.equal(c.hook_event_name, "PreToolUse", `${h} ${label}`);
      assert.equal(c.tool_name, "Bash", `${h} ${label}`);
      assert.match(c.tool_input.command, /^(tool0 run|git status)/, `${h} ${label}`);
      assert.equal(c.cwd, PROJECT, `${h} ${label}`);
      assert.ok(c.session_id, `${h} ${label}`);
    }
  }
});

test("toCanonical: prompts, Copilot's toolArgs string, Gemini's file tools, MCP names", () => {
  assert.equal(toCanonical("copilot", { prompt: "hi", cwd: "/p" }, "prompt.submit").hook_event_name, "UserPromptSubmit");
  assert.deepEqual(toCanonical("copilot", { toolName: "edit", toolArgs: '{"path":"/p/a.js","old_str":"a","new_str":"b"}' }, "tool.before").tool_input, { path: "/p/a.js", old_str: "a", new_str: "b", file_path: "/p/a.js", old_string: "a", new_string: "b" });
  const g = toCanonical("gemini", { hook_event_name: "BeforeTool", tool_name: "write_file", tool_input: { file_path: "/p/x", content: "y" } }, "tool.before");
  assert.equal(g.tool_name, "Write");
  assert.equal(toCanonical("cursor", { hook_event_name: "beforeMCPExecution", server: "gh", tool_name: "create_issue", tool_input: '{"t":1}' }, "tool.before").tool_name, "mcp__gh__create_issue");
  assert.equal(toCanonical("gemini", { tool_name: "x" }, "tool.before").hook_event_name, "PreToolUse", "the argv event names a payload without one");
  assert.equal(toCanonical("cursor", null, "tool.before"), null);
});

test("dispatcherEvent: the host events each adapter routes", () => {
  assert.equal(dispatcherEvent("cursor", "beforeShellExecution"), "tool.before");
  assert.equal(dispatcherEvent("copilot", "userPromptSubmitted"), "prompt.submit");
  assert.equal(dispatcherEvent("gemini", "BeforeAgent"), "prompt.submit");
  assert.equal(dispatcherEvent("devin", "SessionStart"), "session.start");
  assert.equal(dispatcherEvent("gemini", "BeforeModel"), null);
});

test("fromCanonical: a pass-through is {} everywhere (never an allow); an ask becomes a deny", () => {
  for (const h of ADAPTER_HOSTS) {
    assert.deepEqual(fromCanonical(h, "tool.before", "{}"), {}, h);
    assert.deepEqual(fromCanonical(h, "tool.before", ""), {}, h);
    const ask = JSON.stringify(toolDecision("ask", { host: h, reason: "tool0 run needs a look first", notice: "ad: tool0 run" }));
    assert.equal(readAnswer(ask).decision, "deny", `${h}: the host entry turns ask into deny`);
    assert.ok(DENY[h](fromCanonical(h, "tool.before", ask)), h);
    const raw = JSON.stringify({ hookSpecificOutput: { permissionDecision: "ask", permissionDecisionReason: "tool0" } });
    assert.ok(DENY[h](fromCanonical(h, "tool.before", raw)), `${h}: an ask that slips through is a deny`);
    for (const v of Object.values(fromCanonical(h, "tool.before", raw))) assert.notEqual(v, "allow");
  }
  assert.ok(DENY.gemini(fromCanonical("gemini", "tool.before", JSON.stringify({ decision: "block", reason: "tool0" }))));
});

test("fromCanonical: context only where the host documents a field for it", () => {
  const ctx = JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "uses pnpm" } });
  assert.deepEqual(fromCanonical("cursor", "session.start", ctx), { additional_context: "uses pnpm" });
  assert.deepEqual(fromCanonical("copilot", "session.start", ctx), { additionalContext: "uses pnpm" });
  assert.deepEqual(fromCanonical("gemini", "session.start", ctx), { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "uses pnpm" } });
  assert.deepEqual(fromCanonical("devin", "prompt.submit", ctx), { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "uses pnpm" } });
  assert.deepEqual(fromCanonical("cursor", "prompt.submit", ctx), {}, "Cursor has no prompt-time context field");
  assert.deepEqual(fromCanonical("copilot", "prompt.submit", ctx), {}, "Copilot's prompt hooks can't add context");
});

for (const host of ADAPTER_HOSTS) {
  test(`spawned dispatcher, ${host}: the doc payloads replayed; a rule's match denies in ${host}'s shape, anything else passes`, () => {
    for (const { event, label, payload } of fixture(host).hooks) {
      const out = run(host, event, payload);
      if (/matches a rule/.test(label)) assert.ok(DENY[host](out), `${host} ${label}: ${JSON.stringify(out)}`);
      else if (event === "tool.before") assert.deepEqual(out, {}, `${host} ${label}`);
      else {
        // Prompt and start: valid JSON in the host's shape, never a decision.
        assert.equal(typeof out, "object", `${host} ${label}`);
        assert.ok(!("permission" in out) && !("permissionDecision" in out) && !("decision" in out), `${host} ${label}: ${JSON.stringify(out)}`);
      }
    }
  });
}

test("spawned dispatcher: an unreadable payload runs unchecked (no decision), exit 0", () => {
  for (const host of ADAPTER_HOSTS) {
    const r = spawnSync(process.execPath, [HOOK_PATH, "tool.before", "--host", host], { input: "not json", env: ENV, encoding: "utf8", timeout: 60_000, windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.ok(!["permission", "permissionDecision", "decision"].some((k) => k in out), `${host}: ${r.stdout}`);
  }
});
