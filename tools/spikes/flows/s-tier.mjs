// S-TIER: which model and effort a subagent or workflow agent's request really carries
// for each way of asking (per-call alias, role file with/without `model`, the env
// ceiling and its FORCE switch, a hooks module's agent.spawn / turn.step), what the main
// thread is told, and whether the advisor reaches the request.
import { sysText } from "./lib.mjs";

const role = (name, extra = "") => `---\nname: ${name}\ndescription: Spike probe role, only for flows spikes.\ntools: Read\n${extra}---\nFollow the brief.\n`;
const pluginBase = {
  ".claude-plugin/plugin.json": { name: "flowspike", version: "0.0.1", description: "flows spike" },
  "agents/probe.md": role("probe"),
  "agents/probe-haiku.md": role("probe-haiku", "model: haiku\n"),
  "agents/probe-loweff.md": role("probe-loweff", "effort: low\n"),
};
const A = (tag, extra) => ({ tool: "Agent", input: { description: tag, prompt: `SUB-${tag} report`, subagent_type: "flowspike:probe", run_in_background: false, ...extra } });
const WF = (lines) => ({ tool: "Workflow", input: { script: `export const meta = { name: 'tier-wf', description: 'spike' }\n${lines.join("\n")}\nreturn 1` } });

// One line per agent: the model and effort its first request carried.
function tierLines(ctx) {
  const seen = new Map();
  for (const r of ctx.requests) {
    const m = /SUB-([\w-]+)/.exec(r.reply.rule ?? "");
    if (m && !seen.has(m[1])) seen.set(m[1], `${m[1]}: model=${r.body.model} effort=${JSON.stringify(r.body.output_config?.effort ?? null)} thinking=${JSON.stringify(r.body.thinking ?? null)}`);
  }
  const main = ctx.requests.find((r) => r.reply.rule?.startsWith("MAIN"));
  const out = [`MAIN: model=${main?.body.model} effort=${JSON.stringify(main?.body.output_config?.effort ?? null)} tools=${(main?.body.tools ?? []).map((t) => t.type ?? t.name).filter((n) => /advisor/i.test(n)).join(",") || "no-advisor"}`, ...[...seen.values()].sort()];
  // What the main thread is told about each Agent call.
  for (const r of ctx.requests.filter((r) => r.reply.rule?.startsWith("MAIN"))) {
    for (const c of (r.body.messages.at(-1).content ?? []).filter?.((c) => c.type === "tool_result") ?? []) out.push(`main sees: ${JSON.stringify(c.content).replace(/\\n/g, " ").slice(0, 230)}`);
  }
  return out;
}

const subRules = (tags) => tags.map((t) => ({ match: `SUB-${t} `, steps: [[{ text: `report from ${t}` }]] }));
const TAGS = ["A", "B", "C", "D", "E", "F", "G", "H", "WA", "WB", "WC", "WD"];
const calls = [
  A("A"), A("B", { model: "haiku" }), A("C", { model: "opus" }), A("D", { model: "haiku", effort: "low" }),
  A("E", { subagent_type: "flowspike:probe-haiku" }), A("F", { subagent_type: "flowspike:probe-haiku", model: "sonnet" }),
  A("G", { effort: "low" }), A("H", { subagent_type: "flowspike:probe-loweff" }),
];
const wf = WF([
  "await agent('SUB-WA report', { label: 'wa' })",
  "await agent('SUB-WB report', { label: 'wb', model: 'haiku', effort: 'low' })",
  "await agent('SUB-WC report', { label: 'wc', model: 'opus' })",
  "await agent('SUB-WD report', { label: 'wd', agentType: 'flowspike:probe-haiku' })",
]);
const base = { pluginFiles: pluginBase, hookEvents: [], timeoutS: 180, args: ["--allowedTools", "Workflow", "--effort", "medium"], rules: [{ match: "MAIN-T", steps: [[...calls, wf]] }, ...subRules(TAGS)], prompt: "MAIN-T go", check: tierLines };

const mod = {
  ...pluginBase,
  "hooks/hooks.json": { modules: ["./register.ts"] },
  "hooks/register.ts": `import type { Register } from 'claude-code'\nexport const register: Register = (on) => {\n  on('agent.spawn', async ($, e, next) => next(e.prompt.includes('SUB-A ') || e.prompt.includes('SUB-WA ') ? { ...e, model: 'haiku' } : e))\n  on('turn.step', async function* ($, e, next) { return yield* next(e.agentId !== undefined ? { ...e, effort: 'low' } : e) })\n}\n`,
};

export const scenarios = {
  "tier-sonnet": { ...base, model: "sonnet" },
  "tier-haiku-session": { ...base, model: "haiku" },
  "tier-env-ceiling": { ...base, model: "sonnet", env: { CLAUDE_CODE_SUBAGENT_MODEL: "haiku" } },
  "tier-env-force": { ...base, model: "sonnet", env: { CLAUDE_CODE_SUBAGENT_MODEL: "haiku", CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1" } },
  "tier-effort-env": { ...base, model: "sonnet", env: { CLAUDE_CODE_EFFORT_LEVEL: "high" } },
  "tier-advisor": { ...base, model: "sonnet", userSettings: { advisorModel: "opus" }, rules: [{ match: "MAIN-T", steps: [[A("A")]] }, ...subRules(["A"])],
    check: (ctx) => [...tierLines(ctx), `advisor in system prompt: ${/advisor/i.test(sysText(ctx.requests.find((r) => r.reply.rule)?.body))}`, `betas: ${ctx.requests.find((r) => r.reply.rule)?.beta}`] },
  "tier-mod": { ...base, model: "sonnet", pluginFiles: mod },
};
