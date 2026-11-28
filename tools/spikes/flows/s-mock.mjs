// S-MOCK: does the real claude run plugin agents against the mock, and what reaches
// the hooks from a subagent? Base smoke used by the other spikes.
import { reqLines, hookLines } from "./lib.mjs";

const agentMd = `---\nname: probe\ndescription: Spike probe role, only for flows spikes.\ntools: Bash, Read\n---\nYou are a probe. Follow the brief.\n`;

export const scenarios = {
  "mock-smoke": {
    prompt: "MAIN-SMOKE start",
    pluginFiles: { ".claude-plugin/plugin.json": { name: "flowspike", version: "0.0.1", description: "flows spike" }, "agents/probe.md": agentMd },
    rules: [
      { match: "MAIN-SMOKE", steps: [[{ tool: "Agent", input: { description: "probe", prompt: "SUB-SMOKE run echo", subagent_type: "flowspike:probe" } }]] },
      { match: "SUB-SMOKE", steps: [[{ tool: "Bash", input: { command: "echo hi-from-sub", description: "echo" } }]] },
    ],
    args: ["--allowedTools", "Bash"],
    check: (ctx) => [...reqLines(ctx), ...hookLines(ctx, ["UserPromptSubmit", "PreToolUse", "SubagentStart", "SubagentStop"])],
  },
};
