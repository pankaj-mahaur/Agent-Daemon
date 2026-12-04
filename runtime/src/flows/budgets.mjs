// Context budgets of the flows plugin (plugin-skills-workflows 03 §4), test-enforced: typed
// skills cost 0 in the host's listing; `next` + `prove` ≤ 600 characters; full ≤ 10 agent
// files of ≤ 150 characters; full ≤ 6 workflow scripts of ≤ 200 characters (workflows are
// listed as skills, S-PLUGIN; 03 §4: lite ≤ 9 and ≤ 4). The listing shows each item's description, so that is what
// counts.

import { parseFrontmatter } from "./sources.mjs";

export const BUDGETS = Object.freeze({ modelSkillsChars: 600, agents: 10, agentChars: 150, workflows: 6, workflowChars: 200 });

const META_DESC = /^export const meta = \{ name: '[^']*', description: '([^']*)' \}/;

/** Measure a rendered tree: { listing: [{file, kind, chars}], findings: [{file, rule, message}] }. */
export function measureBudgets(tree, budgets = BUDGETS) {
  const listing = [];
  const findings = [];
  const add = (file, rule, message) => findings.push({ file, rule, message });
  let modelChars = 0;
  let agents = 0;
  let workflows = 0;
  for (const [file, text] of Object.entries(tree)) {
    if (file.startsWith("skills/")) {
      const { front } = parseFrontmatter(text, file);
      if (front["disable-model-invocation"] === true) continue; // typed: 0 in the listing
      const chars = String(front.description ?? "").length;
      modelChars += chars;
      listing.push({ file, kind: "skill", chars });
    } else if (file.startsWith("agents/")) {
      agents++;
      const chars = String(parseFrontmatter(text, file).front.description ?? "").length;
      listing.push({ file, kind: "agent", chars });
      if (chars > budgets.agentChars) add(file, "agent-chars", `${chars} > ${budgets.agentChars} characters`);
    } else if (file.startsWith("workflows/")) {
      workflows++;
      const chars = (META_DESC.exec(text)?.[1] ?? "").length;
      listing.push({ file, kind: "workflow", chars });
      if (chars > budgets.workflowChars) add(file, "workflow-chars", `${chars} > ${budgets.workflowChars} characters`);
    }
  }
  if (modelChars > budgets.modelSkillsChars) add("skills/", "model-skills-chars", `self-triggering skills: ${modelChars} > ${budgets.modelSkillsChars} characters`);
  if (agents > budgets.agents) add("agents/", "agents", `${agents} agent files > ${budgets.agents}`);
  if (workflows > budgets.workflows) add("workflows/", "workflows", `${workflows} workflow scripts > ${budgets.workflows}`);
  return { listing, modelChars, findings };
}
