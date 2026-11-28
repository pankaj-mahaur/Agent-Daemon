// S-CAPTURE: which flow-generated texts reach UserPromptSubmit, and does the memory
// product's prompt classifier (runtime/src/hooks/prompt-source.mjs) call any of them
// typed? The real memory hooks run in the sandbox (so its scheduled/subagent hash
// records are real); each payload is then re-classified as an attended session
// (print mode alone is "headless" and would hide a miss).
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hookLines } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, "../../..");
const HOOK = (ev) => `node "${path.join(REPO, "runtime/bin/hook.mjs")}" ${ev} --host claude`;
const AD_HOOKS = { UserPromptSubmit: [HOOK("prompt.submit")], PostToolUse: [HOOK("tool.after")], SubagentStop: [HOOK("subagent.stop")] };

const plugin = {
  ".claude-plugin/plugin.json": { name: "flowspike", version: "0.0.1", description: "flows spike" },
  "agents/probe.md": "---\nname: probe\ndescription: Spike probe role, only for flows spikes.\ntools: Bash, Read\n---\nFollow the brief.\n",
  "workflows/probe-run.js": "export const meta = { name: 'probe-run', description: 'flows spike probe' }\nconst r = await agent('SUB-PWF plugin workflow brief ' + JSON.stringify(args ?? null), { label: 'p1' })\nreturn { r }\n",
};

async function classify(ctx) {
  const { promptSource } = await import(pathToFileURL(path.join(REPO, "runtime/src/hooks/prompt-source.mjs")).href);
  const root = path.join(ctx.home, ".agent-daemon");
  return ctx.hooks
    .filter((h) => h.label === "UserPromptSubmit")
    .map((h) => {
      const v = promptSource(h.payload, { host: "claude", env: {}, root, parent: () => ({ ok: false }) });
      return `UPS typed=${v.typed} why="${v.why}" keys=${Object.keys(h.payload).filter((k) => !/^(session_id|transcript_path|cwd|prompt_id|permission_mode|hook_event_name|prompt)$/.test(k)).join("+") || "-"} prompt=${JSON.stringify(h.payload.prompt).slice(0, 110)}`;
    });
}

const base = { pluginFiles: plugin, extraHooks: AD_HOOKS, hookEvents: ["UserPromptSubmit", "PreToolUse", "SubagentStart", "SubagentStop", "Stop"], args: ["--allowedTools", "Bash"] };
const check = async (ctx) => [...(await classify(ctx)), ...hookLines(ctx, ["SubagentStart", "SubagentStop"])];

export const scenarios = {
  "cap-agent-bg": { ...base, prompt: "CAP-BG go", check,
    rules: [{ match: "CAP-BG", steps: [[{ tool: "Agent", input: { description: "probe", prompt: "SUB-BG brief text", subagent_type: "flowspike:probe", run_in_background: true } }]] }] },
  "cap-agent-fg": { ...base, prompt: "CAP-FG go", check,
    rules: [{ match: "CAP-FG", steps: [[{ tool: "Agent", input: { description: "probe", prompt: "SUB-FG brief text", subagent_type: "flowspike:probe", run_in_background: false } }]] }] },
  "cap-workflow-inline": { ...base, args: ["--allowedTools", "Bash", "Workflow"], prompt: "CAP-WF go", check, timeoutS: 180,
    rules: [{ match: "CAP-WF", steps: [[{ tool: "Workflow", input: { script: "export const meta = { name: 'cap-wf', description: 'spike' }\nconst a = await agent('SUB-WF workflow brief one', { label: 'a' })\nconst b = await agent('SUB-WF2 workflow brief two', { label: 'b', agentType: 'flowspike:probe' })\nreturn { a, b }\n" } }]] }] },
  "cap-workflow-plugin": { ...base, args: ["--allowedTools", "Bash", "Workflow(flowspike:probe-run)"], prompt: "CAP-PWF go", check, timeoutS: 180,
    rules: [{ match: "CAP-PWF", steps: [[{ tool: "Workflow", input: { name: "flowspike:probe-run", args: { x: 1 } } }]] }] },
  "cap-loop": { ...base, prompt: "/loop 1m CAP-LOOP tick and say hi", check, timeoutS: 200,
    stdin: null,
    rules: [{ match: "CAP-LOOP", steps: [[{ tool: "ScheduleWakeup", input: { delaySeconds: 60, prompt: "CAP-LOOP tick and say hi", reason: "spike", noop: false } }], [{ text: "scheduled" }], [{ text: "tick done" }]] }] },
  "cap-cron": { ...base, prompt: null, stdin: JSON.stringify({ type: "user", message: { role: "user", content: "CAP-CRON go" } }) + "\n", holdStdinS: 130, check, timeoutS: 200,
    args: ["--allowedTools", "Bash", "--input-format", "stream-json"],
    rules: [{ match: "CAP-CRON", steps: [[{ tool: "CronCreate", input: { cron: "* * * * *", prompt: "CAP-CRON-FIRE scheduled prompt", recurring: false } }], [{ text: "scheduled" }]] }] },
  "cap-goal": { ...base, prompt: "/goal CAP-GOAL write the word hi to out.txt", check, timeoutS: 200,
    rules: [{ match: "CAP-GOAL", sys: "stop-condition", seq: [[{ text: '{"ok": false, "reason": "GOAL-CONT out.txt not verified yet"}' }], [{ text: '{"ok": true, "reason": "wrote it"}' }]] }, { match: "CAP-GOAL", steps: [[{ tool: "Bash", input: { command: "echo hi > out.txt", description: "write" } }], [{ text: "wrote it" }], [{ text: "still done" }], [{ text: "done again" }]] }] },
};
