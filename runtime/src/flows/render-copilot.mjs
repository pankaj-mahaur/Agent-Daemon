// Rendering the flows sources for GitHub Copilot in VS Code (03 §2.3, F4; beta, untested): one
// prompt file per preset and block (.github/prompts/flow-<name>.prompt.md, typed /flow-<name>,
// run in agent mode) and one custom agent per role (.github/agents/flow-<role>.agent.md, no model:
// the session's). No instructions file: it would load on every request, and the presets are typed only.

import { flatSpelling, renderBeta, yamlFront } from "./render-beta.mjs";

export const COPILOT_HOST = "copilot";

/** @param {ReturnType<import("./sources.mjs").loadSources>} src */
export function renderCopilot(src, o = {}) {
  return renderBeta(src, {
    ...o,
    host: COPILOT_HOST,
    spell: flatSpelling,
    args: "(the text the user typed after the command)",
    command: ({ name, desc, hint, body }) => [
      `.github/prompts/flow-${name}.prompt.md`,
      yamlFront([["name", `flow-${name}`], ["description", desc], ["argument-hint", hint], ["agent", "agent"]]) + body,
    ],
    agent: ({ name, desc, body }) => [`.github/agents/${name}.agent.md`, yamlFront([["name", name], ["description", desc]]) + body],
  });
}
