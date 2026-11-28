// S-SUBHOOK: does PreToolUse (the memory product's tool.before) fire and bite for
// subagents, background agents, workflow agents and worktree agents; what happens to
// an `ask` from three background agents in print mode; which project id the memory
// product resolves from each call's cwd.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hookLines, reqLines } from "./lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const plugin = {
  ".claude-plugin/plugin.json": { name: "flowspike", version: "0.0.1", description: "flows spike" },
  "agents/probe.md": "---\nname: probe\ndescription: Spike probe role, only for flows spikes.\ntools: Bash, Read, Write, Edit\n---\nFollow the brief.\n",
};
const DENY = { PreToolUse: { onlyAgents: true, hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "SPIKE-DENY from hook" } } };
const ASK = { PreToolUse: { onlyAgents: true, hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "SPIKE-ASK from hook" } } };
const work = (tag) => [[{ tool: "Bash", input: { command: `echo ${tag} > ${tag}.txt; pwd`, description: "bash" } }, { tool: "Write", input: { file_path: `${tag}-w.txt`, content: tag } }]];
const results = (ctx) => ctx.requests.filter((r) => r.reply.rule?.startsWith("SUB")).flatMap((r) => (r.body.messages.at(-1).content ?? []).filter?.((c) => c.type === "tool_result").map((c) => `${r.reply.rule}: ${c.is_error ? "ERR " : "ok "}${JSON.stringify(c.content).slice(0, 120)}`) ?? []);
const keys = (ctx) => {
  const cwds = [...new Set(ctx.hooks.filter((h) => h.label === "PreToolUse").map((h) => h.payload.cwd))];
  const env = { ...process.env, HOME: ctx.home, AD_ROOT: path.join(ctx.home, ".agent-daemon") };
  return execFileSync("node", [path.join(here, "project-keys.mjs"), ...cwds], { env, encoding: "utf8" }).trim().split("\n").map((l) => "keys " + l.slice(0, 200));
};
const files = (ctx) => execFileSync("bash", ["-c", `cd "${ctx.dir}/work" && find . -name '*.txt' -newer "${ctx.files.hooks}" -o -name '*.txt' -print 2>/dev/null | sort -u`], { encoding: "utf8" }).trim().split("\n").map((f) => "file " + f);
const WF = (body) => ({ tool: "Workflow", input: { script: `export const meta = { name: 'sub-wf', description: 'spike' }\n${body}` } });

const base = { pluginFiles: plugin, git: true, hookEvents: ["PreToolUse", "SubagentStart", "PermissionRequest"], timeoutS: 180, args: ["--allowedTools", "Bash", "Write", "Workflow", "--permission-prompts", "none"] };

export const scenarios = {
  // Every agent kind runs Bash + Write; the hook denies every call with an agent_id.
  "sub-deny-kinds": { ...base, prompt: "MAIN-K go", hookReply: DENY,
    rules: [
      { match: "MAIN-K", steps: [
        [{ tool: "Agent", input: { description: "fg", prompt: "SUB-FG work", subagent_type: "flowspike:probe", run_in_background: false } },
         { tool: "Agent", input: { description: "bg", prompt: "SUB-BG work", subagent_type: "flowspike:probe", run_in_background: true } },
         { tool: "Agent", input: { description: "wt", prompt: "SUB-WT work", subagent_type: "flowspike:probe", isolation: "worktree", run_in_background: false } },
         WF("await agent('SUB-WFA work', { label: 'a' })\nawait agent('SUB-WFB work', { label: 'b', agentType: 'flowspike:probe' })\nawait agent('SUB-WFC work', { label: 'c', isolation: 'worktree' })\nreturn 1")]] },
      { match: "SUB-FG", steps: work("fg") }, { match: "SUB-BG", steps: work("bg") }, { match: "SUB-WT", steps: work("wt") },
      { match: "SUB-WFA", steps: work("wfa") }, { match: "SUB-WFB", steps: work("wfb") }, { match: "SUB-WFC", steps: work("wfc") },
    ],
    check: (ctx) => [...hookLines(ctx, ["PreToolUse", "SubagentStart"]), ...results(ctx), ...keys(ctx), ...files(ctx)] },
  // Three background agents meet a hook `ask` (and, below, a settings ask rule).
  "sub-ask-hook-bg3": { ...base, prompt: "MAIN-A go", hookReply: ASK,
    rules: [
      { match: "MAIN-A", steps: [[1, 2, 3].map((i) => ({ tool: "Agent", input: { description: `bg${i}`, prompt: `SUB-A${i} work`, subagent_type: "flowspike:probe", run_in_background: true } }))] },
      ...[1, 2, 3].map((i) => ({ match: `SUB-A${i}`, steps: work(`a${i}`) })),
    ],
    check: (ctx) => [...hookLines(ctx, ["PreToolUse", "PermissionRequest"]), ...results(ctx), ...files(ctx)] },
  "sub-ask-rule-bg3": { ...base, prompt: "MAIN-R go", userSettings: { permissions: { ask: ["Bash(echo:*)", "Write"] } },
    rules: [
      { match: "MAIN-R", steps: [[1, 2, 3].map((i) => ({ tool: "Agent", input: { description: `bg${i}`, prompt: `SUB-R${i} work`, subagent_type: "flowspike:probe", run_in_background: true } }))] },
      ...[1, 2, 3].map((i) => ({ match: `SUB-R${i}`, steps: work(`r${i}`) })),
    ],
    check: (ctx) => [...hookLines(ctx, ["PreToolUse", "PermissionRequest"]), ...results(ctx), ...files(ctx)] },
  // The session itself starts inside a linked worktree under .claude/worktrees.
  "sub-session-in-worktree": { ...base, prompt: "MAIN-W go",
    before: (ctx) => {
      execFileSync("git", ["worktree", "add", "-q", "--detach", path.join(ctx.project, ".claude/worktrees/w1")], { cwd: ctx.project });
    },
    cwd: (ctx) => path.join(ctx.project, ".claude/worktrees/w1"),
    rules: [
      { match: "MAIN-W", steps: [[{ tool: "Bash", input: { command: "pwd", description: "pwd" } }, { tool: "Agent", input: { description: "fg", prompt: "SUB-W work", subagent_type: "flowspike:probe", run_in_background: false } }]] },
      { match: "SUB-W", steps: work("w") },
    ],
    check: (ctx) => [...hookLines(ctx, ["PreToolUse"]).map((l) => l + " PROJECT_DIR=" + (ctx.hooks.find((h) => h.payload.cwd && l.includes(h.payload.cwd))?.env.CLAUDE_PROJECT_DIR ?? "?")), ...results(ctx), ...keys(ctx)] },
};
