#!/usr/bin/env node
// Spike S-ELICIT on Claude Code: the real `claude -p` against the S-HOOKS mock
// Messages API (fake key, loopback, nothing billed) plus mock-mcp-server.mjs.
// The mock model calls `confirm_note`; the server sends `elicitation/create`;
// we record the client's capabilities, what answered the form, and whether the
// model's requests ever carried the form. Throwaway HOME; never the real ~/.claude.
//
//   node tools/spikes/mcp-protocol/run-claude.mjs [--json out.json]

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startMockAnthropic } from "../s-hooks/mock-anthropic.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAUDE = process.env.SPIKE_CLAUDE_BIN ?? "claude";
const fwd = (p) => p.replaceAll("\\", "/");

const SCENARIOS = {
  "default": { args: [] },
  "bypass": { args: ["--permission-mode", "bypassPermissions"] },
  "hook-observe": { hook: "observe", args: ["--permission-mode", "bypassPermissions"] },
  "hook-accept": { hook: "accept", args: ["--permission-mode", "bypassPermissions"] },
};

async function run(name, sc) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "s-elicit-"));
  const home = path.join(tmp, "home");
  const configDir = path.join(home, ".claude");
  const project = path.join(tmp, "project");
  for (const d of [configDir, path.join(project, ".git")]) fs.mkdirSync(d, { recursive: true });
  const mcpLog = path.join(tmp, "mcp.jsonl");
  const hookLog = path.join(tmp, "hook.jsonl");
  const rulesFile = path.join(tmp, "rules.json");
  fs.writeFileSync(rulesFile, JSON.stringify([{ match: "SAVE", toolUse: { name: "mcp__spike__confirm_note", input: { note: "spike" } } }]));
  const settings = { permissions: { allow: ["mcp__spike__confirm_note"] } };
  if (sc.hook) settings.hooks = { Elicitation: [{ hooks: [{ type: "command", command: `node "${fwd(path.join(HERE, "answer-hook.mjs"))}" ${sc.hook} "${fwd(hookLog)}"`, timeout: 30 }] }] };
  fs.writeFileSync(path.join(configDir, "settings.json"), JSON.stringify(settings, null, 2));
  const mcpConfig = path.join(tmp, "mcp.json");
  fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { spike: { type: "stdio", command: "node", args: [fwd(path.join(HERE, "mock-mcp-server.mjs"))], env: { SPIKE_MCP_LOG: fwd(mcpLog) } } } }));

  const mock = await startMockAnthropic({ rulesFile });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|CODEX|OPENAI|AD)_/i.test(k) && k !== "CLAUDECODE"));
  Object.assign(env, {
    HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: configDir,
    ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-ant-spike-fake-key",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1",
    SPIKE_HOOK_LOG: hookLog,
    ENABLE_TOOL_SEARCH: "false", // MCP tools load up front, so the mock model can call one directly
  });
  const argv = ["-p", "SAVE the note", "--output-format", "stream-json", "--verbose", "--model", "claude-sonnet-4-5", "--mcp-config", mcpConfig, "--strict-mcp-config", ...sc.args];
  const child = spawn(CLAUDE, argv, { cwd: project, env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", () => {});
  const killer = setTimeout(() => child.kill(), 120000);
  const code = await new Promise((r) => child.on("close", r));
  clearTimeout(killer);
  await mock.close();
  const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const mcp = lines(mcpLog);
  const init = mcp.find((m) => m.dir === "in" && m.msg.method === "initialize")?.msg.params;
  const elicitReply = mcp.find((m) => m.dir === "in" && !m.msg.method && m.msg.id >= 1000)?.msg;
  const toolResults = mock.requests.flatMap((q) => q.toolResults);
  const modelSawForm = mock.requests.some((q) => /Save this note\? \(S-ELICIT/.test(q.lastUserText) || q.toolResults.some((t) => /Save this note\?/.test(t)));
  if (process.env.SPIKE_DEBUG) console.error(JSON.stringify(mock.requests.map((q) => ({ tools: q.tools.filter((t) => /mcp|Search/.test(t)), u: q.lastUserText.slice(0, 80) }))), stdout.slice(-600));
  fs.rmSync(tmp, { recursive: true, force: true });
  return {
    scenario: name, code,
    protocolVersion: init?.protocolVersion, clientElicitationCap: init?.capabilities?.elicitation ?? null,
    elicitationSent: mcp.some((m) => m.dir === "out" && m.msg.method === "elicitation/create"),
    elicitationReply: elicitReply?.result ?? elicitReply?.error ?? null,
    hookFired: lines(hookLog).length > 0, hookPayloadKeys: Object.keys(lines(hookLog)[0] ?? {}),
    modelSawForm, toolResult: (toolResults[0] ?? "").slice(0, 200),
  };
}

const version = await new Promise((r) => { let o = ""; const c = spawn(CLAUDE, ["--version"]); c.stdout.on("data", (d) => (o += d)); c.on("close", () => r(o.trim())); });
const out = { host: "claude-code", version, os: process.platform, date: new Date().toISOString().slice(0, 10), runs: [] };
for (const [name, sc] of Object.entries(SCENARIOS).filter(([n]) => !process.env.SPIKE_ONLY || n === process.env.SPIKE_ONLY)) {
  const r = await run(name, sc);
  out.runs.push(r);
  console.log(JSON.stringify(r));
}
const i = process.argv.indexOf("--json");
if (i > 0) fs.writeFileSync(process.argv[i + 1], JSON.stringify(out, null, 2) + "\n");
