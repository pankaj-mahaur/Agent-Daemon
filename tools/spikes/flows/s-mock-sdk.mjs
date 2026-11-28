#!/usr/bin/env node
// S-MOCK, part 2: can a script answer the host's question dialog (AskUserQuestion)
// through the Agent SDK's canUseTool, with the mock model and a plugin loaded?
//   SPIKE_SDK=<folder holding node_modules/@anthropic-ai/claude-agent-sdk> node s-mock-sdk.mjs
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { startMock } from "./mock-anthropic.mjs";

const ROOT = process.env.SPIKE_ROOT ?? "/var/tmp/ad-flows-spikes";
const sdkDir = process.env.SPIKE_SDK ?? path.join(ROOT, "sdk");
const { query } = await import(pathToFileURL(path.join(sdkDir, "node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs")).href);
const dir = path.join(ROOT, "mock-sdk");
rmSync(dir, { recursive: true, force: true });
const home = path.join(dir, "home"), config = path.join(home, ".claude"), project = path.join(dir, "proj"), plugin = path.join(dir, "plugin");
for (const d of [config, project, path.join(plugin, ".claude-plugin"), path.join(plugin, "agents")]) mkdirSync(d, { recursive: true });
const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), "hook-log.mjs");
const hk = (e) => [{ matcher: "AskUserQuestion", hooks: [{ type: "command", command: `node "${HOOK}" ${e}` }] }];
writeFileSync(path.join(config, "settings.json"), JSON.stringify({ hooks: { PreToolUse: hk("PreToolUse"), PostToolUse: hk("PostToolUse"), PostToolUseFailure: hk("PostToolUseFailure") } }));
writeFileSync(path.join(plugin, ".claude-plugin/plugin.json"), JSON.stringify({ name: "flow", version: "0.0.1", description: "spike" }));
writeFileSync(path.join(plugin, "agents/planner.md"), "---\nname: planner\ndescription: Only for /flow presets.\ntools: Read\n---\nPlan.\n");

const QUESTIONS = [
  { question: "Which depth for this run?", header: "Depth", multiSelect: false, options: [{ label: "Light", description: "one round" }, { label: "Full", description: "up to five rounds" }] },
  { question: "Which skills should run?", header: "Skills", multiSelect: true, options: [{ label: "tdd → part 1", description: "a" }, { label: "review → part 2", description: "b" }] },
];
const mock = await startMock({
  logFile: path.join(dir, "requests.jsonl"),
  rules: [
    { match: "MAIN-Q", steps: [
      [{ tool: "AskUserQuestion", input: { questions: QUESTIONS } }],
      [{ tool: "Agent", input: { description: "plan", prompt: "SUB-PLAN plan it", subagent_type: "flow:planner", run_in_background: false } }],
      [{ tool: "AskUserQuestion", input: { questions: [QUESTIONS[0]] } }],
      [{ text: "done asking" }],
    ] },
    { match: "SUB-PLAN", steps: [[{ text: "plan text" }]] },
  ],
});
const claudeBin = process.env.SPIKE_CLAUDE_BIN ?? execFileSync("bash", ["-c", "mise which claude 2>/dev/null || command -v claude"], { encoding: "utf8" }).trim();
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|OPENAI|AD)_/i.test(k) && k !== "CLAUDECODE"));
Object.assign(env, { HOME: home, CLAUDE_CONFIG_DIR: config, ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-ant-spike-fake-key", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", SPIKE_HOOK_LOG: path.join(dir, "hooks.jsonl") });

const asked = [];
let n = 0;
const out = [];
try {
  for await (const m of query({
    prompt: "MAIN-Q start",
    options: {
      cwd: project, env, model: "sonnet", pathToClaudeCodeExecutable: claudeBin, settingSources: ["user"],
      plugins: [{ type: "local", path: plugin }],
      canUseTool: async (toolName, input) => {
        if (toolName !== "AskUserQuestion") return { behavior: "allow", updatedInput: input };
        asked.push(input.questions.map((q) => q.header));
        n += 1;
        // The second dialog is cancelled, to see what the model is told.
        if (n === 2) return { behavior: "deny", message: "SPIKE: user dismissed the dialog" };
        const answers = Object.fromEntries(input.questions.map((q) => [q.question, q.multiSelect ? q.options.map((o) => o.label).join(", ") : q.options[1].label]));
        return { behavior: "allow", updatedInput: { ...input, answers } };
      },
    },
  })) out.push(m.type + (m.subtype ? ":" + m.subtype : ""));
} catch (e) {
  out.push("error " + e.message);
}
await mock.close();
const results = mock.requests.filter((r) => r.reply.rule === "MAIN-Q" && r.reply.step > 0).map((r) => {
  const c = (r.body.messages.at(-1).content ?? []).filter?.((x) => x.type === "tool_result") ?? [];
  return `step${r.reply.step}: ${c.map((x) => (x.is_error ? "ERR " : "ok ") + JSON.stringify(x.content).slice(0, 220)).join(" | ")}`;
});
const tools = mock.requests.find((r) => r.reply.rule === "MAIN-Q")?.body.tools.map((t) => t.name) ?? [];
console.log(`AskUserQuestion offered: ${tools.includes("AskUserQuestion")}; dialogs seen by canUseTool: ${JSON.stringify(asked)}`);
for (const l of results) console.log(l);
try { const { readFileSync } = await import("node:fs"); for (const l of readFileSync(path.join(dir, "hooks.jsonl"), "utf8").trim().split("\n")) { const h = JSON.parse(l); console.log(`hook ${h.label} response=${JSON.stringify(h.payload.tool_response ?? h.payload.error ?? null).slice(0, 200)}`); } } catch (e) { console.log("no hooks: " + e.message); }
console.log("messages:", [...new Set(out)].join(" "));
