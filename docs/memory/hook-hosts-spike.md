# Hook hosts spike (S-HOOKS for G1.2 and G1.3)

What each host's hook system sends, how a hook blocks, and where a package can carry hooks. It was read from each host's published reference on 5 Dec 2026. Nothing was captured from a real binary, so every adapter row in the [support matrix](../support-matrix.md) stays **beta, untested**.

- **V** (VERIFIED): read on the named page.
- **U** (UNVERIFIED): a best guess. The adapter handles it defensively.

The adapters are in `runtime/src/hooks/host-adapters.mjs`. They replay the payloads in `runtime/test/fixtures/hosts/<host>/doc-payloads.json`.

## Cursor

Source: `cursor.com/docs/agent/hooks`. It now redirects to `docs.grok.com/build/agents-window/hooks`, which still uses Cursor's `.cursor/` paths.

| Claim | |
|---|---|
| The config is `.cursor/hooks.json` (in the project or in `~/.cursor/`) with the shape `{version:1, hooks:{<event>:[{command, timeout (s), matcher, failClosed}]}}`. Plugin hooks also load | V |
| Events: `sessionStart`, `preToolUse`, `postToolUse`, `postToolUseFailure`, `beforeShellExecution`, `beforeMCPExecution`, `beforeReadFile`, `afterFileEdit`, `beforeSubmitPrompt`, `stop`, `subagentStart`. No `sessionEnd` was seen | V |
| Every payload carries `conversation_id`, `generation_id`, `hook_event_name`, `workspace_roots`, `cursor_version` and `transcript_path` | V |
| Per-event fields: `command` and `cwd` (shell), `tool_name` and `tool_input` (`preToolUse`), `prompt` | U |
| The answer is `{permission: allow\|deny\|ask, user_message, agent_message}`. **`ask` isn't enforced on `preToolUse`**, so ad sends a deny. Exit 2 blocks. Other exit codes fail open unless `failClosed` is set | V |
| Context: `additional_context` on `sessionStart` and `postToolUse` only, so recall at prompt time isn't possible | V |
| The `hooks` key in the plugin manifest (`.cursor-plugin/plugin.json`) and `${CURSOR_PLUGIN_ROOT}` expansion inside hook commands | U |

## GitHub Copilot (CLI, cloud agent, VS Code)

Sources: `docs.github.com/en/copilot/reference/hooks-configuration` and `code.visualstudio.com/docs/copilot/customization/hooks`.

| Claim | |
|---|---|
| Hooks live in `.github/hooks/*.json` or `~/.copilot/hooks/`. The shape is `{version:1, hooks:{preToolUse:[{type:"command", bash, powershell, command, cwd, timeoutSec (default 30), matcher}]}}`. The CLI also accepts `exec` + `args` | V |
| Events: `sessionStart`, `sessionEnd`, `userPromptSubmitted`, `preToolUse`, `postToolUse`, `postToolUseFailure`, `agentStop`, `subagentStop`, `preCompact`, `errorOccurred` | V |
| Payload: `sessionId`, `timestamp`, `cwd`, `toolName`, `toolArgs` (a JSON string), `toolResult`, `prompt`. A PascalCase event name switches the payload to Claude Code's snake_case fields | V |
| The answer is `{permissionDecision: allow\|deny\|ask, permissionDecisionReason}`. **The cloud agent treats ask as deny.** Exit 2 or a crash denies; a timeout fails open | V |
| Context: `additionalContext` on `sessionStart` and `postToolUse`. Prompt hooks can't add context | V |
| Agent Plugins 1.0 carries hooks at `com.github.copilot/hooks/hooks.json` | V |
| `${PLUGIN_ROOT}` expansion inside a hook's `args` | U |

## Gemini CLI

Sources: `geminicli.com/docs/hooks/reference` and `geminicli.com/docs/extensions/reference`.

| Claim | |
|---|---|
| Hooks live in `settings.json` under `hooks.<Event>: [{matcher, hooks:[{type:"command", command, timeout (ms, default 60000)}]}]` | V |
| Events: `SessionStart`, `SessionEnd`, `BeforeAgent` (prompt submit), `AfterAgent`, `BeforeTool`, `AfterTool`, `BeforeModel`, `AfterModel`, `BeforeToolSelection`, `PreCompress`, `Notification` | V |
| Payload: `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `timestamp`, plus `tool_name`/`tool_input` and `prompt` | V |
| The answer is `{decision: allow\|deny (block is an alias), reason, systemMessage, hookSpecificOutput.additionalContext}`. There is **no ask**. Exit 2 blocks, with stderr as the reason. Stdout must be JSON only | V |
| An extension's hooks go in `hooks/hooks.json` in the extension folder, not in `gemini-extension.json` | V |
| `${extensionPath}` expansion inside hook commands | U |
| The tool names `run_shell_command`, `write_file` and `replace` | U (the names of Gemini CLI's own tools) |

## Devin Local (Windsurf Cascade)

Source: `docs.windsurf.com/windsurf/cascade/hooks`. It now redirects to `docs.devin.ai/desktop/cascade/hooks`; see also `docs.devin.ai/cli/extensibility/hooks/lifecycle-hooks`.

| Claim | |
|---|---|
| Hooks live in `.devin/hooks.v1.json` with the shape `{PreToolUse:[{matcher:"exec", hooks:[{type:"command", command, timeout}]}]}`. They are off in Restricted Mode | V |
| Events: `PreToolUse`, `PostToolUse`, `PermissionRequest`, `UserPromptSubmit`, `Stop`, `PostCompaction`, `SessionStart`, `SessionEnd` | V |
| Payload: `session_id`, `prompt_id`, `tool_name`, `tool_input`, `tool_response`, `prompt`, `source` (Claude Code's field names) | V |
| The answer is `{decision: approve\|block, reason, hookSpecificOutput.additionalContext}`. Exit 2 blocks `PreToolUse` | V |
| MCP config: `.devin/mcp_config.json` or `~/.config/devin/mcp_config.json` | V |
| The MCP file's shape (assumed to be `mcpServers`, as in Claude Code). The tool names `write` and `edit` | U |
| The older `.windsurf/hooks.json` format (snake_case events) | U: no current page describes it |

## OpenCode

Sources: `opencode.ai/docs/plugins` and `opencode.ai/docs/mcp-servers`.

| Claim | |
|---|---|
| There are no command hooks: hooks are JavaScript plugins (`tool.execute.before`, permission `evaluate`) | V |
| The argument shapes of the V1 `tool.execute.before` hook | U |
| MCP: `opencode.jsonc` → `mcp.<name>: {type:"local", command:[…], environment}` | V |

## What this decides

- **G1.2 adapters:** Cursor, Copilot, Gemini and Devin Local. **None of them asks**: a rule's ask is sent as each host's deny. A pass-through is `{}` everywhere, never an allow.
- **Recall context** goes only where the host has a field for it: start-up context on Cursor, Copilot and Gemini, and start-up plus prompt-time context on Gemini and Devin. Recall stays off until a host is allow-listed (`contextHost` returns `unknown`), so for now the hooks capture prompts as pending and enforce rules.
- **G1.3 packages:** the Gemini extension gets `hooks/hooks.json`. The Cursor plugin gets `hooks.json` (through the manifest's `hooks`). The Agent Plugins tree gets `com.github.copilot/hooks/hooks.json`.
- OpenCode and Devin Local get **MCP config only**, run through `npx`. OpenCode has no command hooks. Devin's hooks need an absolute path to the dispatcher, which a package can't know. The installer can write those hooks later with the same adapter (`--host devin`).
