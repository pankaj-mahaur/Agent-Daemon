// FD33's check in tool.before (flows/enforce.mjs compiles what it reads): Workflow and Agent
// calls that name a flows workflow or role, against guards.json's `flows` entry. No imports:
// tool.before loads it on every call, so it costs nothing a Bash call would notice.

export const FD33_TOOLS = Object.freeze(["Workflow", "Agent"]);
const PROFILES = Object.freeze(["default", "quality", "budget", "inherit"]);
const FLOW_WORKFLOW = /^flow:([a-z]+)-run$/;
const FLOW_AGENT = /^flow:([a-z][a-z-]*)$/;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Is the snapshot's entry one compileFlows could have written? */
export function validFlows(f) {
  if (!isObj(f) || f.enforce !== true || !PROFILES.includes(f.profile) || ![1, 2, 3].includes(f.wave) || !isObj(f.roles)) return false;
  return Object.values(f.roles).every((r) => isObj(r) && Array.isArray(r.models) && r.models.every((m) => typeof m === "string") && typeof r.none === "boolean");
}

// Every field a workflow may be named by: a flows name in any of them makes it a flows call.
const workflowName = (tin) => [tin.name, tin.workflow, tin.workflow_name, tin.script].find((v) => typeof v === "string" && FLOW_WORKFLOW.test(v)) ?? null;

/**
 * The verdict for one Workflow or Agent call against the snapshot's `flows` entry.
 * → null (nothing to say) or {reason} (ask).
 */
export function flowsVerdict(input, flows) {
  if (flows === undefined || flows === null) return null;
  const tool = String(input?.tool_name ?? "");
  if (!FD33_TOOLS.includes(tool)) return null;
  const tin = isObj(input?.tool_input) ? input.tool_input : {};
  // A flows call while the entry can't be read: ask (enforcement is on, so never wave it through).
  const named = tool === "Workflow" ? FLOW_WORKFLOW.exec(workflowName(tin) ?? "") : FLOW_AGENT.exec(String(tin.subagent_type ?? ""));
  if (!named) return null;
  if (!validFlows(flows)) return { reason: "the saved flows profile can't be read" };
  if (tool === "Workflow") {
    const args = isObj(tin.args) ? tin.args : {};
    if (args.profile !== undefined && args.profile !== flows.profile) return { reason: `this run asks for profile ${String(args.profile).slice(0, 20)}; your saved profile is ${flows.profile}` };
    const wave = args.caps?.wave;
    if (wave !== undefined && !(Number.isInteger(wave) && wave >= 1 && wave <= flows.wave)) return { reason: `this run asks for wave ${String(wave).slice(0, 8)}; your saved cap is ${flows.wave}` };
    return null;
  }
  const role = Object.hasOwn(flows.roles, named[1]) ? flows.roles[named[1]] : null;
  if (!role) return { reason: `no saved tier for the role ${named[1]}` };
  const model = tin.model;
  if (model === undefined || model === null || model === "") return role.none ? null : { reason: `the role ${named[1]} runs on a set model in your saved profile ${flows.profile}` };
  if (!role.models.includes(model)) return { reason: `model ${String(model).slice(0, 20)} isn't in your saved profile ${flows.profile} for ${named[1]}` };
  return null;
}
