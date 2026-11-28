// S-INJECT: does a typed skill's command injection (!`node ...`) run with
// `allowed-tools` scoped to it, and what does the model get under a deny rule, under
// disableSkillShellExecution, without allowed-tools, and in each permission mode?
const ctxScript = `const a = process.argv.slice(2); process.stdout.write("INJ-OUT git: ok\\nargs=" + JSON.stringify(a) + "\\nplugin_root_set=" + Boolean(process.env.CLAUDE_PLUGIN_ROOT) + "\\n");\n`;
const skill = (allowed) => `---\nname: inj\ndescription: Typed spike preset.\ndisable-model-invocation: true\n${allowed ? `allowed-tools: ${allowed}\n` : ""}---\nBEGIN-INJ\n\`\`\`text\n!\`node "\${CLAUDE_PLUGIN_ROOT}/server/flows.mjs" context --host claude-code --project "\${CLAUDE_PROJECT_DIR}"\`\n\`\`\`\nEND-INJ\n`;
const plugin = (allowed = 'Bash(node "${CLAUDE_PLUGIN_ROOT}/server/flows.mjs" context:*)') => ({
  ".claude-plugin/plugin.json": { name: "flow", version: "0.0.1", description: "flows spike" },
  "server/flows.mjs": ctxScript,
  "skills/inj/SKILL.md": skill(allowed),
});

function between(ctx) {
  const all = ctx.requests.map((r) => JSON.stringify(r.body?.messages ?? [])).join("\n");
  const m = /BEGIN-INJ([\s\S]*?)END-INJ/.exec(all);
  const result = ctx.events.find((e) => e.type === "result");
  return [`injected: ${m ? m[1].replace(/\\n/g, " / ").slice(0, 400) : "(no skill body reached the model)"}`, `requests=${ctx.requests.length} result=${JSON.stringify(result?.result ?? result?.subtype ?? "").slice(0, 200)} denials=${JSON.stringify(result?.permission_denials ?? []).slice(0, 200)}`];
}
const sc = (extra) => ({ prompt: "/flow:inj", hookEvents: ["PreToolUse", "PermissionRequest", "UserPromptExpansion"], rules: [], check: (ctx) => [...between(ctx), ...ctx.hooks.filter((h) => h.label !== "UserPromptExpansion").map((h) => `hook ${h.label} ${h.payload.tool_name} ${JSON.stringify(h.payload.tool_input ?? {}).slice(0, 140)}`)], ...extra });

export const scenarios = {
  "inj-scoped": sc({ pluginFiles: plugin() }),
  "inj-scoped-prompts-none": sc({ pluginFiles: plugin(), args: ["--permission-prompts", "none"] }),
  "inj-broad-allowed": sc({ pluginFiles: plugin("Bash(node:*)"), args: ["--permission-prompts", "none"] }),
  "inj-no-allowed": sc({ pluginFiles: plugin(null), args: ["--permission-prompts", "none"] }),
  "inj-deny-rule": sc({ pluginFiles: plugin(), userSettings: { permissions: { deny: ["Bash(node:*)"] } }, args: ["--permission-prompts", "none"] }),
  "inj-disabled": sc({ pluginFiles: plugin(), userSettings: { disableSkillShellExecution: true }, args: ["--permission-prompts", "none"] }),
  "inj-plan-mode": sc({ pluginFiles: plugin(), args: ["--permission-mode", "plan", "--permission-prompts", "none"] }),
  "inj-dontask-mode": sc({ pluginFiles: plugin(), args: ["--permission-mode", "dontAsk"] }),
  "inj-hook-deny": sc({ pluginFiles: plugin(), hookReply: { PreToolUse: { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "SPIKE-DENY" } } } }),
};
