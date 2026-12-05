#!/usr/bin/env node
// S-CODEX (plugin-skills-workflows F1e): can flows' workspace guard port to Codex?
// Runs the real `codex exec` against the repo's mock Responses server in a throwaway
// HOME/CODEX_HOME, with a logging PreToolUse/PostToolUse hook. No real tokens, nothing
// read from or written to ~/.codex.
//
//   node tools/spikes/flows/s-codex.mjs [--codex <binary>] [--keep]
//
// What it asks (each a yes/no in the printed JSON):
//   shell     an exec_command reaches PreToolUse; is `workdir` in the payload?
//   patch     a freeform/function apply_patch: what tool_name, what input?
//   deny      a JSON deny from the hook stops the command (the file isn't written)?
//   subagent  a spawned agent's tool call reaches the parent's hooks, and with what
//             fields to tell it from the main thread (agent id/type, session/turn)?

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const { startMockResponses, writeMockCodexHome, ev, lastUserText } = await import(pathToFileURL(path.join(REPO, "runtime/testkit/mock-responses.mjs")).href);
const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const CODEX = arg("--codex", "codex");

const HOOK = `import fs from "node:fs";
let raw = ""; process.stdin.on("data", (d) => (raw += d)); process.stdin.on("end", () => {
  let p = {}; try { p = JSON.parse(raw); } catch {}
  fs.appendFileSync(process.env.SPIKE_LOG, JSON.stringify({ ev: process.argv[2], p }) + "\\n");
  const cmd = JSON.stringify(p.tool_input ?? {});
  if (process.argv[2] === "PreToolUse" && cmd.includes("DENY_ME")) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "flows guard: outside the workspace" } }));
  }
});`;

let n = 0;
const call = (name, args) => [ev.created(`r${++n}`), ev.functionCall(`call-${n}`, name, args), ev.completed(`r${n}`)];
const done = (t = "done") => [ev.created(`r${++n}`), ev.message(t, `m${n}`), ev.completed(`r${n}`)];

function script(body) {
  const input = Array.isArray(body?.input) ? body.input : [];
  const outputs = input.filter((i) => i?.type === "function_call_output").length;
  const text = lastUserText(body);
  const tools = (body.tools ?? []).map((t) => t.name ?? t.type);
  fs.appendFileSync(process.env.SPIKE_TOOLS, JSON.stringify({ text: text.slice(0, 80), tools, outputs }) + "\n");
  if (text.includes("CHILD_TASK")) return outputs ? done("child done") : call("exec_command", { cmd: "echo child > child-wrote.txt" });
  if (text.includes("SPIKE_SHELL")) return outputs ? done() : call("exec_command", { cmd: "echo hi > shell.txt", workdir: "sub" });
  if (text.includes("SPIKE_DENY")) return outputs ? done() : call("exec_command", { cmd: "echo DENY_ME > denied.txt" });
  if (text.includes("SPIKE_PATCH")) {
    if (outputs) return done();
    const patch = "*** Begin Patch\n*** Add File: patched.txt\n+hello\n*** End Patch\n";
    return tools.includes("apply_patch") ? call("apply_patch", { input: patch }) : call("exec_command", { cmd: `apply_patch <<'EOF'\n${patch}EOF` });
  }
  if (text.includes("SPIKE_AGENT")) {
    const ns = (body.tools ?? []).find((t) => t.type === "namespace" && (t.tools ?? []).some((x) => x.name === "spawn_agent"));
    if (!ns) return done(`no spawn tool; tools: ${tools.join(",")}`);
    const last = input.filter((i) => i?.type === "function_call_output").at(-1);
    if (outputs === 0) return [ev.created(`r${++n}`), ev.functionCall(`call-${n}`, "spawn_agent", { message: "CHILD_TASK write a file" }, ns.name), ev.completed(`r${n}`)];
    if (outputs === 1) {
      let id = null;
      try { id = JSON.parse(last.output).agent_id ?? JSON.parse(last.output).id; } catch { id = String(last?.output ?? "").match(/[0-9a-f-]{36}/)?.[0]; }
      fs.appendFileSync(process.env.SPIKE_TOOLS, JSON.stringify({ spawnOutput: last?.output }) + "\n");
      return [ev.created(`r${++n}`), ev.functionCall(`call-${n}`, "wait_agent", { targets: id ? [id] : [], timeout_ms: 30000 }, ns.name), ev.completed(`r${n}`)];
    }
    return done();
  }
  return done("ok");
}

function run(bin, args, { env, cwd, timeoutMs = 90000 }) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const t = setTimeout(() => child.kill(), timeoutMs);
    child.on("close", (code) => (clearTimeout(t), resolve({ code, stdout, stderr })));
  });
}

// Record hook trust the way /hooks does (app-server hooks/list → config/batchWrite).
async function trustHooks({ env, cwd }) {
  const child = spawn(CODEX, ["app-server"], { cwd, env, stdio: ["pipe", "pipe", "ignore"] });
  let buf = "";
  const pending = new Map();
  let id = 0;
  child.stdout.on("data", (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      try {
        const m = JSON.parse(line);
        if (m.id !== undefined && pending.has(m.id)) pending.get(m.id)(m);
      } catch {}
    }
  });
  const request = (method, params) => new Promise((r) => {
    const i = ++id;
    const t = setTimeout(() => r({ error: { message: `no answer to ${method}` } }), 30000);
    pending.set(i, (m) => (clearTimeout(t), r(m)));
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n");
  });
  await request("initialize", { clientInfo: { name: "s_codex_spike", title: "S-CODEX", version: "0.0.0" } });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "initialized" }) + "\n");
  const listed = await request("hooks/list", { cwds: [cwd] });
  const hooks = (listed.result?.data ?? []).flatMap((d) => d.hooks ?? []);
  const edits = hooks.filter((h) => h.trustStatus !== "trusted" && h.currentHash).map((h) => ({ keyPath: `hooks.state.${JSON.stringify(h.key)}.trusted_hash`, value: h.currentHash, mergeStrategy: "replace" }));
  const wrote = edits.length ? await request("config/batchWrite", { edits, reloadUserConfig: false }) : null;
  child.kill();
  return { listed: hooks.length, trusted: edits.length, error: listed.error ?? wrote?.error ?? null };
}

// Not under /tmp: Codex refuses its helper binaries there (and Windows temp sits in the profile).
const BASE = path.join(os.homedir(), ".cache", "s-codex-spike");

async function scenario(name, prompt, { features = "", model = "mock-model" } = {}) {
  fs.mkdirSync(BASE, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(BASE, `${name}-`));
  const home = path.join(tmp, "home"), codexHome = path.join(home, ".codex"), project = path.join(tmp, "project");
  for (const d of [codexHome, path.join(project, ".git"), path.join(project, "sub")]) fs.mkdirSync(d, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|CODEX|OPENAI|AD)_/i.test(k)));
  Object.assign(env, { HOME: home, USERPROFILE: home, CODEX_HOME: codexHome, SPIKE_LOG: path.join(tmp, "hooks.jsonl"), SPIKE_TOOLS: path.join(tmp, "tools.jsonl") });
  process.env.SPIKE_TOOLS = env.SPIKE_TOOLS;
  const mock = await startMockResponses({ script });
  writeMockCodexHome(codexHome, { url: mock.url, approvalPolicy: "never", sandboxMode: "danger-full-access", model });
  const cfg = path.join(codexHome, "config.toml");
  fs.writeFileSync(cfg, fs.readFileSync(cfg, "utf8").replace("[features]\n", `[features]\nhooks = true\n${features}`));
  const hookFile = path.join(tmp, "hook.mjs");
  fs.writeFileSync(hookFile, HOOK);
  const h = (e) => ({ type: "command", command: `"${process.execPath}" "${hookFile}" ${e}`, timeout: 10 });
  fs.writeFileSync(path.join(codexHome, "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "*", hooks: [h("PreToolUse")] }], PostToolUse: [{ matcher: "*", hooks: [h("PostToolUse")] }] } }, null, 2));
  const trust = await trustHooks({ env, cwd: project });
  const r =await run(CODEX, ["exec", "--skip-git-repo-check", "--json", "-C", project, prompt], { env, cwd: project });
  await mock.close();
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const hooks = read(env.SPIKE_LOG);
  const files = fs.readdirSync(project).filter((f) => f !== ".git" && f !== "sub").concat(fs.readdirSync(path.join(project, "sub")).map((f) => `sub/${f}`));
  const res = { name, code: r.code, trust, files, hooks: hooks.map((x) => ({ ev: x.ev, tool: x.p.tool_name, input: x.p.tool_input, keys: Object.keys(x.p).sort(), session: x.p.session_id, turn: x.p.turn_id, agent: x.p.agent_id ?? x.p.agent_type ?? null, cwd: x.p.cwd ? path.relative(tmp, x.p.cwd) : null })), stderrTail: r.stderr.split("\n").slice(-6).join("\n"), tools: [...new Set(read(env.SPIKE_TOOLS).flatMap((t) => t.tools))] };
  if (!process.argv.includes("--keep")) fs.rmSync(tmp, { recursive: true, force: true });
  else res.tmp = tmp;
  return res;
}

const version = (await run(CODEX, ["--version"], { env: process.env, cwd: os.tmpdir() })).stdout.trim();
const results = [];
for (const [name, prompt, o] of [["agent", "SPIKE_AGENT", { features: "multi_agent = true\n" }], ["agent-v2", "SPIKE_AGENT", { features: "multi_agent_v2 = true\n" }], ["agent-gpt", "SPIKE_AGENT", { features: "multi_agent = true\n", model: "gpt-5.1-codex" }]]) results.push(await scenario(name, prompt, o));
console.log(JSON.stringify({ version, results }, null, 2));
