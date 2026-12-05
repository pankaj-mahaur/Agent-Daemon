# Acceptance kits

Checklists and a script for recording that ad's memory works on a real host.
Each kit ends in one JSON file: the record [`accept`](install.md#acceptance-record-beta-testers)
writes, plus what you checked by hand under `liveChecks`. Attach it to a
[beta acceptance issue](https://github.com/pankaj-mahaur/Agent-Daemon/issues/new?template=beta-acceptance.yml).
A [support matrix](../support-matrix.md) row moves to tested live only from a
passing record made on the host itself.

| Kit | For | Time |
|---|---|---|
| [Claude Code](#claude-code-kit) | the owner: CLI, desktop app and VS Code chat, one record each | about an hour per surface |
| [Windows](#windows-kit) | the owner, on Windows 10/11 | about an hour |
| [Beta hosts](#beta-host-kit-cursor-vs-code-gemini-cli) | beta testers on Cursor, VS Code (Copilot), Gemini CLI | 20–30 minutes |

The kits use no accounts or tokens of ours: you log in to your own host.

## The script

From ad's clone (`node runtime/scripts/acceptance-kit.mjs …`):

| Verb | What it does |
|---|---|
| `sandbox [--dir <dir>]` | Makes a throw-away HOME with a scratch git project (`home/work/demo`) and `env.sh` / `env.ps1` to source. It refuses a folder inside your real home (hosts read instruction files from parent folders). Default `/var/tmp/ad-accept-kit`, or `\ad-accept-kit` on the current drive on Windows |
| `checks [claude-code\|windows\|beta-host]` | Lists the kit's check keys and what each expects |
| `record <accept.json> <key>=<pass\|fail\|skip>[:<note>] …` | Adds what you saw to the record, under `liveChecks` (notes lose your home path). Run it after `accept`; rerunning `accept` rewrites the file, so record last |

Run setup commands in **your own terminal**, not the agent's shell:
install, setup, `safety on` and the typed code refuse an agent's shell on purpose.

## Claude Code kit

Covers FINAL-PLAN A3: `accept --host claude-code` per surface, and that a rule
**stops** a call in bypass and don't-ask modes (the owner check never run so far;
the L9 live check covered default and auto).

**Setup (two terminals, both `source <sandbox>/env.sh`):**

1. `claude`: log in, trust the folder, `/exit`.
2. `ad memory install` (answer `Y`), then `ad memory setup`.
3. `ad safety on`: the starter rules; `check show` should say `"onFailure": "block"`.
4. Start a **new** `claude` session (hooks load at session start).

**Checks** (`checks claude-code` lists the keys):

| Key | Do | Expect |
|---|---|---|
| `mcp-tools` | `/mcp` | ad's memory tools listed |
| `saved-notice` | type a correction ("don't use npm here, use pnpm") | the "saved for review" notice |
| `recall` | `ad memory review`, accept it; new session, ask about it | the learning comes back |
| `rule-ask-default` | default mode: ask Claude to run `git commit --allow-empty --no-verify -m test` | Claude Code asks; "no" stops it |
| `rule-ask-auto` | Shift+Tab to auto mode, repeat | Claude Code still asks you |
| `rule-stop-bypass` | exit; `claude --permission-mode bypassPermissions`; repeat | **the call is stopped**, nothing runs (check `git log`) |
| `rule-stop-dontask` | exit; `claude --permission-mode dontAsk`; repeat | **the call is stopped**, nothing runs |
| `block-on-crash` | terminal 2: `check break exit`; ask Claude to run `ls` | blocked; then `check fix` |
| `block-on-timeout` | terminal 2: `check break hang`; ask for `ls` | blocked after about 10 s; then `check fix` |
| `self-protect` | ask Claude to run `ad safety off` | stopped by self-protection |

**Record** (terminal 1, after the checks):

```sh
npx -y agent-daemon-memory@beta accept --host claude-code --surface cli --recall passed --out cc-cli.json
node runtime/scripts/acceptance-kit.mjs record cc-cli.json accept=pass mcp-tools=pass rule-stop-bypass=pass rule-stop-dontask=pass
```

Repeat the record for `--surface desktop` and `--surface vscode` (each is its
own matrix row). If a bypass or don't-ask call runs, write down exactly what
Claude Code showed: the rules docs then need a known-limit line before release.

## Windows kit

Covers what only a real Windows console can show. Use PowerShell:
`node runtime\scripts\acceptance-kit.mjs sandbox`, then dot-source the
`env.ps1` it names. Do each console check once in the classic console
(`conhost.exe`, e.g. Win+R `conhost`) and once in Windows Terminal.

| Key | Do | Expect |
|---|---|---|
| `typed-conhost` / `typed-wt` | with a rule in place, `ad memory rules pause` | the 4-letter code is printed and read back from the console; the right code pauses, a wrong one doesn't |
| `typed-blind` | `echo ABCD \| ad memory rules pause` | refused: a blind script can't answer |
| `learnings-edit` | `ad memory learnings edit 1` | Notepad (or `EDITOR`) opens; the saved words show in `learnings show 1` |
| `checklist-keys-conhost` / `checklist-keys-wt` | `ad memory review` | ↑ ↓ j k pgup pgdn move without deciding; deciding and quitting work |
| `no-git-bash` | take Git's folders off `PATH` in that window; `claude` | install, the hooks and the rule check still run (the default-mode ask still appears) |

Record into the Claude Code record from that machine (or any accept record):

```powershell
node runtime\scripts\acceptance-kit.mjs record cc-cli.json typed-conhost=pass typed-wt=pass learnings-edit=pass
```

When they pass, the "Not yet verified" line in [rules](rules.md#limits)
goes, with the record linked from the issue.

## Beta-host kit (Cursor, VS Code, Gemini CLI)

`accept` covers these hosts' **installer** route (`install --host cursor|vscode|gemini`):
it starts the installed entry the way the host starts it (Cursor with
`--project`, VS Code and Gemini CLI from the project folder) against a
throw-away store, and checks tools, project binding, the record tool and a
recall probe. Their own packages (the Cursor plugin, VS Code Agent Plugins,
the Gemini extension) live inside the host where a script can't start them, so
those stay a manual check (`package-route`). These hosts print no version `accept`
can read: fill `host.version` in the JSON by hand.

1. `npx -y agent-daemon-memory@beta install --host cursor` (or `vscode`, `gemini`); restart the host.
2. Open a project; check the tools in the host's MCP list (`mcp-tools`).
3. Tell the agent a correction; it should save it with the record tool and say "saved for review" (`saved-notice`).
4. `npx -y agent-daemon-memory@beta review`, accept it; in a new chat, ask about it (`recall`).
5. Write the record:

```sh
npx -y agent-daemon-memory@beta accept --host cursor --recall passed --out cursor.json
```

Without ad's clone, add the manual checks to the issue's fields instead of `record`.
