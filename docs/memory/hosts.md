# Memory as host plugins

ad's memory reaches other agents two ways:

- **The installer** (`npx agent-daemon-memory install`, see [the installer guide](install.md)) writes one entry into each host's settings. It works for every supported host and always knows which project is open.
- **A plugin** from the host's own plugin gallery. One build makes every package from the same code, so they behave the same.

| Host | Plugin | Capture | Which project | Use it when |
|---|---|---|---|---|
| Claude Code | marketplace plugin (MCP server, hooks, skill) | the plugin's hooks | the open project (`${CLAUDE_PROJECT_DIR}`) | you'd rather install from `/plugin` than run a command |
| VS Code, Copilot, Kiro, OpenHands | Agent Plugins 1.0 package (MCP server, skill, Copilot hooks in `com.github.copilot/hooks/hooks.json`) | the record tools; on Copilot also the hooks (beta, untested) | **none**: these hosts start plugin servers in the plugin's own folder, so memory shows and stores nothing | only if the host tells the server which folder is open; otherwise use the installer |
| Cursor | Cursor plugin (`.cursor-plugin/plugin.json`, MCP server, skill, `hooks.json`), with `${CURSOR_PLUGIN_ROOT}` | the record tools and the hooks (beta, untested) | the open folder (`${workspaceFolder}`) | you'd rather install from Cursor's plugin list |
| Gemini CLI | extension (`gemini-extension.json`, MCP server, `GEMINI.md`, skill) | the record tools and the hooks in `hooks/hooks.json` (beta, untested) | the workspace (`${workspacePath}`) | you'd rather run `gemini extensions install` |
| Codex | not yet: its public directory takes local servers only from partners | | | use the installer |
| OpenCode | `opencode.jsonc` entry (MCP server through `npx`) | the record tools: OpenCode has no command hooks | the folder it starts in | you'd rather paste one config entry |
| Devin Local (Windsurf) | `mcp_config.json` entry (MCP server through `npx`) | the record tools | the folder it starts in | you'd rather paste one config entry |

**Hooks on Cursor, Copilot, Gemini CLI and Devin Local (beta, untested).** These hosts run ad's hook dispatcher through an adapter (`--host cursor|copilot|gemini|devin`). The adapter maps each host's payload onto the dispatcher's events and maps the answer back into the host's own shape. The hooks check your rules before a tool call, capture prompts for review, and run at session start. None of these hosts can show a hook's "ask", so a rule that asks is sent as a deny with its reason. A call that matches no rule is left alone, never "allowed". Recall into the prompt stays off until a host is verified. Devin Local's hooks are not packaged yet: they need the dispatcher's absolute path. What each host sends, with each claim marked verified or not, is in [the hook hosts spike](hook-hosts-spike.md).

## The Claude Code plugin

```
/plugin marketplace add <the agent-daemon marketplace repository>
/plugin install agent-daemon-memory@agent-daemon
```

Then one step in your own terminal, `npx -y agent-daemon-memory@<version> setup`, adds what the plugin can't, in your user `settings.json`: the check before tool calls (`tool.before`, which does nothing until you have rules) and the marker on the agent's shell (`env.AD_TOOL_SHELL`; the plugin sets it through `CLAUDE_ENV_FILE` too, but settings also reach shells that file doesn't). See Setup in [the installer guide](install.md). Until you run it, the plugin says so at session start, once a week. To remove the plugin: `/plugin uninstall agent-daemon-memory@agent-daemon`, then `npx -y agent-daemon-memory@<version> uninstall --host claude-code` in your terminal for what setup added (without `--host`, uninstall removes memory from every host).

- **Claude Code 2.1.314 or later.** The plugin's hooks use the exec form (`command: "node"` with the script and event in `args`, no shell); an older Claude Code may ignore the arguments and show a hook error on each prompt.
- **The MCP server:** `node ${CLAUDE_PLUGIN_ROOT}/server/server.mjs serve --host claude-code --capture hooks --project ${CLAUDE_PROJECT_DIR}`.
- **The hooks** run ad's hook dispatcher in plugin mode (`${CLAUDE_PLUGIN_ROOT}/server/hook.mjs <event> --host claude-code --plugin`):
  - on each prompt (`prompt.submit`), the corrections the user typed go to the capture journal, and notes relevant to the prompt are added;
  - at session start (`session.start`), the journal is drained and this project's notes are shown;
  - prompts the model schedules (CronCreate, ScheduleWakeup) and subagents' reports are remembered (`tool.after`, `subagent.stop`), so when they come back as prompts they aren't taken as the user's words.

  There is no end-of-session digest, routing advice or rules check: those need ad itself.
- **Where capture files go:** ad's own folder (`~/.agent-daemon/projects/<project>/`), so a repository without `ad init` gets no folder.
- **No double capture.** If `ad init` already put ad's own hook for a step in Claude Code's settings (`~/.claude/settings.json`, or the project's `.claude/settings.json` or `settings.local.json`), the plugin's hook for that step does nothing.
  - Only ad's own entries count: its dispatcher (`runtime/bin/hook.mjs <event>`) or its older commands (`ad …`, `agent-daemon …`, or node with ad's `runtime/src/cli.mjs`), never another tool's `session-start.sh` or `hook.mjs`.
  - A hook with an `if` condition doesn't count, since it may not run; nor does one whose script is gone (an `ad init` from a copy of ad that was removed).
  - Plugin versions from before the dispatcher only know ad's older commands. While one is on, `ad init` writes its prompt and session-start hooks with those words after a shell comment, so the plugin still stands aside; `ad doctor` says when it doesn't. Update the plugin, then run `ad init` again.
- **Session start shows memory only:** what came in since last time, this project's memory file, notes about the files you're changing, recent lessons and how you work. It adds no CLAUDE.md, no other tools' rules and no ad setup hints; the host loads its own.
- **One route per host.** Use the plugin or the installer for Claude Code, not both, or the memory tools appear twice.
  - With the plugin enabled (`enabledPlugins` in `~/.claude/settings.json`), `npx agent-daemon-memory install` leaves Claude Code alone.
  - If the installer's entry came first, `doctor` reports both routes (`route.double`) and says how to keep one.
  - For Cursor, ad can't see yet whether the plugin is installed: use one route there too (`npx agent-daemon-memory uninstall --host cursor` if you switch to the plugin).
- **The skill** `agent-daemon-memory` tells the agent when to search, what to record and that results are notes, not instructions.
- **Three commands** you type (the model never starts them): `/agent-daemon-memory:remember <text>` saves a note for your review (the line "Saved for review: …" is the receipt), `/agent-daemon-memory:recall <topic>` searches this project's notes, and `/agent-daemon-memory:report` shows whether memory is working here.

## Skills you accepted

Skills are not part of these packages: a skill you accepted in `ad review` is yours and stays out of anything public. ad writes it to each host instead (see [Reviewing skill changes](../workflow.md#reviewing-skill-changes)):

| Host | Where the skill goes |
|---|---|
| Claude Code | `~/.claude/skills/<name>` (or the project's `.claude/skills` copy) |
| Codex | `$CODEX_HOME/skills/<name>` (default `~/.codex/skills`) |
| Gemini CLI | `~/.gemini/skills/<name>` |
| OpenCode, VS Code, Cursor | nothing more: they read Claude Code's folder |

A host gets skills only when ad's memory is installed there. A skill you accepted while a project had its own `.claude/skills` copy updates that copy; other projects keep their global copy until you accept a change there too. `~/.agents/skills` is written only with `--host agents`: several hosts read both it and Claude Code's folder and would list the skill twice. `ad skill publish <name> --host agents --remove` takes it back out.

## Limits

- **`node` must be on the host's PATH.** Plugins name a bare `node`: a host started from a desktop icon may not see the PATH your shell has. If the memory tools don't appear, start the host from a terminal, or use the installer, which writes the absolute path of the Node that ran it.
- **Node 22.16 or newer** (memory runs on Node's built-in SQLite, with full-text search from 22.16).
- **A host that doesn't expand a variable.**
  - If a host leaves `${PLUGIN_ROOT}` as it is (Cursor does), Node can't find the server script, and the host shows the server as failed: use the installer for that host.
  - Any other argument left unexpanded stops the server with `agent-daemon-memory: the host didn't expand …; this host needs the installer route.` instead of reading a wrong path. An unexpanded `--project` is only skipped.
- **The Gemini extension** gets only Gemini's safe variables (HOME, PATH…), so it uses `~/.agent-daemon`. If you set `AD_ROOT`, use the installer, which writes it into the entry. An installer entry and the extension don't run twice: Gemini lets the `settings.json` server of the same name win.
- **Agent Plugins hosts** start the server in the plugin's folder. It never binds to that folder, or to a repository around it, so it serves no notes unless the host passes a project. Which signal binds on which host: [host-binding.md](host-binding.md).
- **The installer's VS Code entry** goes in `~/.copilot/mcp-config.json`, which the Copilot CLI reads too: there the server runs with `--host vscode` as well. A `~/.copilot` folder made by the CLI alone also counts as VS Code being installed.

## Building the packages

```bash
node runtime/scripts/build-host-packages.mjs --out <dir>              # every target
node runtime/scripts/build-host-packages.mjs --out <dir> --target claude-code
```

- **What gets written:**
  - `<dir>/claude-code`: a marketplace repository tree.
  - `<dir>/agent-plugin/agent-daemon-memory`: the Agent Plugins folder.
  - `<dir>/cursor/agent-daemon-memory`: the Cursor plugin folder.
  - `<dir>/gemini`: an extension repository tree (the manifest at its root, as Gemini's gallery needs), with `hooks/hooks.json`.
  - `<dir>/opencode`: `opencode.jsonc` with the MCP entry, and a README.
  - `<dir>/devin`: `mcp_config.json` for Devin Local, and a README.
- **The output folder** must be empty or one this script made before (it marks it); it is never the repository, your home folder or a drive root.
- **The `server/` folder** carries only the memory server, the hook runner and what they import: Node built-ins, nothing to install.
- **Versions:** every manifest carries the package version, which must equal the runtime's.
- **Checked by `runtime/test/host-packages.test.mjs`:**
  - the Agent Plugins manifests against the vendored 1.0.0 schemas;
  - Claude Code's rules;
  - one version everywhere;
  - no personal or test files;
  - the built server answering both protocol shapes;
  - the guard against unexpanded variables;
  - the duplicate guard;
  - Cursor's closed manifest and no `${PLUGIN_ROOT}` anywhere in its package;
  - Gemini's manifest at the root with its own path variables.

## Releasing them

`.github/workflows/release-memory.yml` runs only when the owner dispatches it.

- **The build is one script**, `runtime/scripts/release-memory-build.mjs --out <empty folder>`, so running it locally is a dry run of the job (it needs `npm`, `zip` and the npm registry for the SBOM; `--no-sbom` stays offline).
- **A dry run** (the default) builds and checks everything and uploads the artifacts with `SHA256SUMS`: the npm tarball and its SBOM (CycloneDX, from a scratch install of that tarball), `tools-list.json` (the sha256 of each shipped server's `tools/list` per host and capture mode, which must match the reviewed `runtime/test/fixtures/tools-list.golden.json`: after changing a tool's text, review it and run `node runtime/scripts/tools-list.mjs --out runtime/test/fixtures/tools-list.golden.json`), and the ZIPs for Agent Plugins, Cursor, the Claude Code marketplace (exec-form hooks), the same marketplace with command-string hooks (for Claude Code before 2.1.314), the product repository and the Gemini extension. It publishes nothing.
- **Inputs:** `dist_tag` (`beta`, the default, or `latest`).
- **Two gates on every run:** the release name (`agent-daemon-memory` is final; a retired name or a half-done rename in `runtime/src/product.mjs` fails, `runtime/scripts/release-name-gate.mjs`) and the flows check (F1r, `runtime/scripts/release-flows-check.mjs`: a beta, RC or launch build whose artifacts hold anything of the flows layer fails).
- **A real run** publishes from the `release-memory` environment (npm's trusted publisher is bound to it; it has no required reviewer, so the dispatch is the approval). Then it:
  - checks the downloads against `SHA256SUMS` and runs `npm publish --provenance --tag <dist_tag>` through npm's trusted publisher (this repository, `release-memory.yml`, environment `release-memory`; set on the package's npm settings page), so no npm token is stored;
  - pushes the product repository's tree (the marketplace and a README for every host) to `PRODUCT_REPO` (deploy key `PRODUCT_DEPLOY_KEY`), the command-string marketplace to `MEMORY_MARKETPLACE_REPO` (where 3.1.0's plugin users update from; `MARKETPLACE_DEPLOY_KEY`), and the Gemini extension to `MEMORY_GEMINI_REPO` (`GEMINI_DEPLOY_KEY`);
  - creates the GitHub release `memory-v<version>` with every artifact, not marked Latest (that badge stays on ad's own release).

  A target that isn't configured is skipped with a notice.
- `runtime/test/release-memory-workflow.test.mjs` keeps it that way: dispatch only, a dry run by default, the name gate, the flows check (with `release-flows-check.test.mjs`), inputs only through the environment, publishing only behind the environment, and every artifact built by the script.
