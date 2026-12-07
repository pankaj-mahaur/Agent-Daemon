# Support matrix: where ad's memory is known to work

This page is the evidence behind every host named in a listing or in
marketing copy. `runtime/scripts/render-copy.mjs` names only the hosts with
at least one route **tested live**: a real copy of the host started ad's
memory server and its tools answered. A test against a fake host, or a
package that builds and validates, is **built**, not tested live.

One host per row; Status is `tested live` or `built` (anything else fails the
listing build). To move a row to tested live, record the acceptance check (host and version, OS,
route, install command, tools visible, project bound, capture path, a recall
check, the date) and link it in the Evidence column.

## Hosts

| Host | Route | Status | Evidence |
|---|---|---|---|
| Codex | installer | tested live | CI: `runtime/test/memory-host-codex.test.mjs` starts the real Codex binary on the installed entry and calls its tools, with a mock model (release gate b), three OSes, on every PR |
| Claude Code | installer | built | agent-daemon-memory `test/memory-install.test.mjs` against a fake `claude`; owner acceptance pending |
| Claude Code | plugin | built | agent-daemon-memory `test/host-packages.test.mjs`; owner acceptance pending |
| Cursor | installer | built | agent-daemon-memory `test/memory-install.test.mjs`, install matrix; owner acceptance pending |
| Cursor | plugin | built | agent-daemon-memory `test/host-packages.test.mjs`; owner acceptance pending |
| VS Code (Copilot) | installer | built | agent-daemon-memory `test/memory-install.test.mjs`, install matrix; owner acceptance pending |
| VS Code (Copilot) | Agent Plugins | built | agent-daemon-memory `test/host-packages.test.mjs` (unbound by design: see docs/memory/hosts.md) |
| Kiro | Agent Plugins | built | agent-daemon-memory `test/host-packages.test.mjs` (unbound by design) |
| OpenHands | Agent Plugins | built | agent-daemon-memory `test/host-packages.test.mjs` (unbound by design) |
| Gemini CLI | installer | built | agent-daemon-memory `test/memory-install.test.mjs`, install matrix; owner acceptance pending |
| Gemini CLI | extension | built | agent-daemon-memory `test/host-packages.test.mjs`; owner acceptance pending |

## Operating systems and Node

The memory server needs Node 22.16 or newer (built-in SQLite with full-text
search). CI runs the memory tests on Windows, macOS and Linux with Node 22.16
and 24.

## How to file an acceptance record

On the host you want to record, with ad's memory set up the way you normally
use it, run this in a terminal or in the agent's own shell (it needs no
review token):

```sh
npx -y agent-daemon-memory@beta accept --host claude-code --surface cli   # or desktop, vscode
npx -y agent-daemon-memory@beta accept --host codex
npx -y agent-daemon-memory@beta accept --host cursor   # or vscode, gemini: installer route
```

From ad's clone, `ad memory accept --host <host>` does the same. It writes one
JSON file (in `~/.agent-daemon/acceptance/`, or `--out <file>`) with the fields
above, reusing `doctor`'s checks: host and version, the Claude Code surface (a
separate row each for the CLI, the desktop app and VS Code chat; read from the
agent's shell when you don't pass `--surface`), OS, route, install command,
the tools the installed entry lists, whether it binds to a project, the capture
path, a recall probe, the date, and for Codex the `/hooks` trust status. The
server probe uses a throw-away store and project folder, removed afterwards, so
your memory is never changed. What it can't check from outside a live session
is listed under `manualSteps`: confirm the tools in the host's `/mcp`, see the
"saved for review" notice after a correction, and check that a new session
recalls an accepted learning, then rerun with `--recall passed` (or `failed`).

Attach the file to a [beta acceptance issue](https://github.com/pankaj-mahaur/Agent-Daemon/issues/new?template=beta-acceptance.yml).
A row moves to tested live only from a passing record on the host itself.
The [acceptance kits](https://github.com/pankaj-mahaur/agent-daemon-memory/blob/main/docs/acceptance-kits.md) are the step-by-step checklists
(Claude Code per surface, Windows consoles, Cursor, VS Code and Gemini CLI).
