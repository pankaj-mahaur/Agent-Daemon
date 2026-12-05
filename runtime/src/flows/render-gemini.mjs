// Rendering the flows sources for Gemini CLI (03 §2.3, F4; beta, untested) as one extension
// folder: gemini-extension.json, one command per preset and block (commands/flow/<name>.toml,
// typed /flow:<name> as on Claude Code; {{args}} takes what the user typed) and one subagent per
// role (agents/flow-<role>.md, no model: the session's). No context file (contextFileName): it
// would load in every session, and the presets are typed only.

import { PREFIX } from "./render-claude.mjs";
import { renderBeta, yamlFront } from "./render-beta.mjs";

export const GEMINI_HOST = "gemini";

// Roles are agent names here: `flow:planner` → `flow-planner`; `/flow:build` stays a command.
const spell = (s) => s.replace(new RegExp(`(?<!/)\\b${PREFIX}:([a-z][a-z0-9-]*)`, "g"), `${PREFIX}-$1`);
const tomlBasic = (s) => `"""\n${String(s).replace(/\\/g, "\\\\").replace(/"""/g, '\\"\\"\\"')}"""`;

/** @param {ReturnType<import("./sources.mjs").loadSources>} src @param {{version?: string}} [o] */
export function renderGemini(src, { version = "0.0.0", ...o } = {}) {
  const tree = renderBeta(src, {
    ...o,
    host: GEMINI_HOST,
    spell,
    args: "{{args}}",
    command: ({ name, desc, body }) => {
      // Gemini expands !{…} (shell), @{…} (files) and {{…}} in a prompt: only {{args}} may reach it.
      if (/[!@]\{/.test(body + desc) || /\{\{(?!args\}\})/.test(body + desc)) throw new Error(`${name}: Gemini CLI would expand text in this command`);
      return [`commands/${PREFIX}/${name}.toml`, `description = ${JSON.stringify(desc)}\nprompt = ${tomlBasic(body)}\n`];
    },
    agent: ({ name, desc, body }) => [`agents/${name}.md`, yamlFront([["name", name], ["description", desc]]) + body],
  });
  const manifest = { name: PREFIX, version, description: "Flows presets: plan, build, review and apply in a workspace (beta, untested on Gemini CLI)." };
  return Object.fromEntries(Object.entries({ ...tree, "gemini-extension.json": JSON.stringify(manifest, null, 2) + "\n" }).sort(([a], [b]) => (a < b ? -1 : 1)));
}
