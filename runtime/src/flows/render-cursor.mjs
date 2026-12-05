// Rendering the flows sources for Cursor (03 §2.3, F4; beta, untested): one command per preset
// and block (.cursor/commands/flow-<name>.md, plain Markdown, typed /flow-<name>; Cursor appends
// what the user typed) and one subagent per role (.cursor/agents/flow-<role>.md, model inherit).
// No rules file: a rule would sit in every session's context, and the presets are typed only.
// Paths are relative to the project or ~ (the user's choice at setup).

import { flatSpelling, renderBeta, yamlFront } from "./render-beta.mjs";

export const CURSOR_HOST = "cursor";

/** @param {ReturnType<import("./sources.mjs").loadSources>} src */
export function renderCursor(src, o = {}) {
  return renderBeta(src, {
    ...o,
    host: CURSOR_HOST,
    spell: flatSpelling,
    args: "(the text the user typed after the command)",
    command: ({ name, body }) => [`.cursor/commands/flow-${name}.md`, body],
    agent: ({ name, desc, body }) => [`.cursor/agents/${name}.md`, yamlFront([["name", name], ["description", desc], ["model", "inherit"]]) + body],
  });
}
