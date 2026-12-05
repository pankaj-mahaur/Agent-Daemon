# Project binding per host

> Held for after the launch. This is the S-BIND spike for VS Code, Cursor and Kiro, and the binding rules the memory server follows (`runtime/src/memory/host-binding.mjs`).

One memory server process is bound to one project. It is never bound to a folder the host didn't name. When it can't tell which project is open, it is **unbound**: every project tool answers with the reason and how to bind it on that host, and the record tools save nothing.

## What each host gives an MCP server

Checked against each host's official docs on 5 Dec 2026. **Verified** means the docs state it. **Not verified** means the docs don't say, or the claim rests on an older or off-domain page. None of this was checked live.

| Host | Workspace in args | Working folder | MCP roots | Workspace env var |
|---|---|---|---|---|
| VS Code (`mcp.json`) | `${workspaceFolder}`: **verified** ([MCP configuration](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)) | `cwd` defaults to the workspace folder: **verified** (same page) | The current developer guide calls roots deprecated (MCP 2026-07-28) and says workspace folders don't decide them: **verified** ([developer guide](https://code.visualstudio.com/docs/copilot/guides/mcp-developer-guide)) | none documented |
| VS Code agent plugin | Only `${PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_ROOT}` and `${PLUGIN_DATA}` are documented. Whether `${workspaceFolder}` expands in a plugin's config: **not verified** ([plugin reference](https://code.visualstudio.com/docs/agents/reference/agent-plugin-reference)) | No default is documented. The example sets `cwd` to the plugin root | as above | `CLAUDE_PLUGIN_ROOT` is set to the plugin root: **verified** (same page) |
| Cursor (`mcp.json`, plugin) | `${workspaceFolder}`, `${userHome}` and `${env:NAME}`: **not verified** (cursor.com's MCP page now redirects off-domain; earlier P5.4 work relied on the same variable) | not documented | listed as supported: **not verified** (same page) | none documented |
| Kiro (`mcp.json`, powers) | Only `${NAME}` env references, and only for variables you approve: **verified** ([MCP configuration](https://kiro.dev/docs/mcp/configuration/)). No workspace variable | not documented; a power keeps `mcp.json` at its root ([powers](https://kiro.dev/docs/powers/create/)) | not documented | none documented |

Still open: a live check per host (a hello server that logs its cwd, env and roots), and roots once the server can ask the client for them.

## How the server binds

The order holds on every host (`scope.mjs`):

1. **An explicit project**: `--project <dir>`, then `AD_MEMORY_PROJECT`. If the host left a value unexpanded (`${workspaceFolder}` in a window with no folder open), it is skipped with a note.
2. **The working folder**, if it looks like a project (git, or a `.agent-daemon` folder). Two exceptions:
   - On **Agent Plugins** hosts and **Kiro**, the working folder never binds. It may be the plugin's folder, and Kiro documents no cwd.
   - On **any host**, a working folder inside a plugin root the host announced (`PLUGIN_ROOT`, `CLAUDE_PLUGIN_ROOT`, `CURSOR_PLUGIN_ROOT`) never binds. A marketplace clone is a git repository too.
3. **Otherwise unbound.**

| Host (`--host`) | Binds from |
|---|---|
| `vscode` | `--project ${workspaceFolder}`, or the default cwd (the workspace) |
| `cursor` | `--project ${workspaceFolder}` (the Cursor plugin passes it), or a cwd outside the plugin |
| `kiro` | `--project <absolute path>` in the workspace's `.kiro/settings/mcp.json` |
| `agent-plugins` | `--project` only; otherwise use the installer route |

Fixture tests: `runtime/test/host-binding.test.mjs`. See [hosts.md](hosts.md) for the packages.
