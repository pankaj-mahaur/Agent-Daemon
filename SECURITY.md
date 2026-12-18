# Security model

agent-daemon does two jobs, and both are covered here:

- **Tooling around your coding agent** (Claude Code, Cursor, Codex). Its hooks process the JSON the host hands them about tool calls the agent is about to make.
- **Its own agent harness** (since v2). `ad` / `ad tui`, `ad chat`, `ad run`, `ad loop`, `ad schedule`, `ad web` and `ad acp` run the agent themselves on ad's own pinned engine. There ad also shows untrusted model and command output, asks for your approvals, serves a local web UI and stores provider keys. See [The agent harness and terminal UI](#the-agent-harness-and-terminal-ui).

This document explains the threat model, the design choices behind it, and how to report a vulnerability.

## Threat model

| Asset | Threats considered | Treatment |
|---|---|---|
| The agent's tool execution flow | Hook crashes blocking the user's work; a hook allowing a call the user's own permission rules would ask about | **Fail safe, never allow**: see below |
| `~/.claude/settings.json`, `~/.claude.json` | Concurrent writes corrupting JSON; a file ad can't parse being replaced | `ad init` reads → mutates in memory → writes a temp file in the same folder, flushes it, renames it over (retrying while Claude Code holds the file on Windows); a file it can't parse is left unchanged |
| `~/.agent-daemon/audit/mcp.jsonl` | Unbounded growth, log injection | Size-based rotation (10 MB × 3 generations); fields are JSON-escaped |
| `~/.agent-daemon/episodic.db` (SQLite) | Rows hold captured prompt and transcript text. One project's notes reaching another project's agent; an agent (or injected text) planting instructions in memory; secrets typed into a prompt being stored | Local-only, not network-exposed. Secrets (provider keys, tokens, passwords, `user:pass@` URLs) are redacted before any write and masked again when shown. Each memory reader is bound to one project (the MCP server at start, hooks to their folder); ids from another project return nothing; home, system folders and ad's own folders never count as a project. Every note is stored **pending** and never served until you accept it in your own terminal: what ad's hooks capture from your prompts (a hook can't tell a typed prompt from a scheduled one, a background report or another agent's text), digest items, and notes the agent records. Seeing a note again never accepts it. Notes the injection screen flags are **quarantined** (hidden from older ad versions too). Nothing becomes global by itself. `ad memory scan` checks notes stored before these rules |
| Memory accept, release and drop (`ad memory held`), accepting reviewed notes (`ad review`, `--accept`, `--accept-all`, `--global`) and `ad memory promote` | An agent running them on your behalf | They need the review service's token (`runtime/src/memory/review-service.mjs`): a terminal, not ad's engine tool shell (`AD_TOOL_SHELL=1`), and no agent process (Claude Code, Codex, Gemini, Copilot, Cursor's agent, OpenCode) anywhere above it. A terminal passes as it is only when the program that started it is a known terminal installed where your own processes can't write (on Windows under Program Files or the Windows folder's `explorer.exe`, owned by SYSTEM, Administrators or TrustedInstaller and writable by no one else; on macOS and Linux root-owned all the way up); anything else (an editor's terminal, tmux, ssh, an unknown app) also needs a one-time code shown in a native dialog and typed back. Then you type the note's id, `accept`, or the count for a batch. There is no `--yes` and no environment variable that skips or steers a check (the walk and the dialog run Windows PowerShell from the loader's Windows folder in a clean environment, and macOS and Linux tools by absolute path); `ad memory consolidate --apply-*` and `ad review --import` go through the same token. `ad review` shows each note as the memory store holds it before you confirm, and a proposal file (which anything able to write the folder could forge) can only take a step the store is waiting for: accepting a pending note of this project, or making cross-project a note that asked for it. Limits, by design: it is a gate against accidents and prompt injection, not a sandbox. An agent that drives a real terminal's own input (UI automation such as SendKeys or AppleScript, a terminal's remote-control API such as `wezterm cli send-text` or Konsole's D-Bus) or that can read your screen can get past it; the launch plan's self-protection guards (hooks that stop those commands) narrow that where hooks run |
| The memory server's record tools (`memory_record_correction`, `memory_record_learning`) | A prompt-injected agent planting a lesson, or making one global, by recording it | Everything recorded is **pending**: only this project's `memory_search` and `memory_get` show it, marked unreviewed, until you accept it in `ad review`. Repeating it never reinforces or promotes it; a global request is a separate proposal you accept; a secret stores nothing; an instruction-looking note is held back; 20 saves per 10 minutes and 100 per process; an unbound server records nothing |
| `memory_feedback` (an agent write) | An injected agent sinking or boosting lessons | A verdict moves search ranking by at most ×0.7–1.3 and never changes a lesson's status. For a cross-project lesson only the verdicts given in the searching project count, so one project can't sink a lesson for every other. Repeat counts never promote a pending note; rewording a lesson goes through `ad review`'s guard |
| Other agents' configs, written by the memory installer (`npx agent-daemon-memory install`, `ad memory install`) | Breaking or losing a user's host config; touching entries ad doesn't own; running a command through a shell | Only hosts the user confirmed, and only ad's own entry: Cursor's JSON is edited in place (comments and formatting kept), Codex's TOML gets one marked block, and Claude Code's entry goes through `claude mcp add/remove` (ad never edits `~/.claude.json`). It refuses, file untouched, when a file doesn't parse, is read-only, already defines the server outside ad's control in any shape, or is ad's own engine home; every edit is parsed again before it is written. The original is backed up before the first change, writes are atomic and read back, a linked config needs an explicit yes, and uninstall restores the original bytes when nothing else changed the file (else removes only ad's entry). `claude` starts by full path without a shell. Memory data is deleted only with `--purge-data` and a typed confirmation |
| Capture files (the learning journal, proposals, session log, telemetry) | A repo you never set up gaining an `.agent-daemon/` folder that could be committed | A project with its own `.agent-daemon/` keeps them there, and ad writes `.agent-daemon/.gitignore` (journal, proposals) on the first write when it is missing; any other folder's capture files live under `~/.agent-daemon/projects/<name>-<hash>/`, never in the repo. Journals written before the secret filter are scrubbed once by long-lived commands (`ad memory migrate`, `ad doctor`, the TUI, the memory server), never by a hook |
| Vendored upstream content | Code-injection if upstream is compromised | Vendored snapshot is **gitignored** (only `MANIFEST.md` + `fetch.mjs` tracked); commit SHA is pinned |
| MCP audit trail | Tampering / repudiation | Append-only writes; rotation rather than truncation; no remote log shipping (yet) |
| Your own install (`~/.codex`, its login, sessions, daemon) | The harness reading or changing it | The harness runs only its pinned engine, in its own home (`~/.agent-daemon/engine`). It refuses `~/.codex`, a `CODEX_HOME` your shell sets, network paths and any spelling that resolves to them, and drops your `CODEX_HOME`, `CODEX_API_KEY` and similar variables (`CODEX_CA_CERTIFICATE` excepted) |
| Provider keys and logins | Leaking into config, argv, logs or the agent's shell | OpenRouter keys: DPAPI on Windows, libsecret on Linux (else a 0600 file), a 0600 file on macOS; never in config or argv; excluded from the agent's shell environment. The ChatGPT login and an OpenAI API key are kept by the engine in the harness home (`auth.json`, file store), never in your OS keyring or `~/.codex` |
| Approval prompts | A command or diff that hides part of itself; type-ahead approving by accident | Hidden characters (control, bidi, zero-width, look-alike spaces) show as `<U+XXXX>`; an answer that grants something counts only 400 ms after the prompt opens and after your last key; only a "don't ask again" rule the request offered can be sent, and one whose prefix hides characters is never offered |
| Your terminal | Escape sequences in model or command output (clearing the screen, faking a prompt, setting the title or clipboard) | Untrusted text is sanitized before it is drawn: control sequences are removed or shown as visible `<U+…>` forms |
| Memory shown to an agent (MCP tools, session start, prompt recall) | A stored note crafted to steer the agent | One render path (in `agent-daemon-memory`; its `safeNoteText`): a note that reads like an instruction (an injection, or a command it tells the agent to run) is withheld whole; others are neutralized and their secrets masked; every MCP result is headed as data, not instructions |
| `ad web` | Other local users or web pages driving the agent | Binds 127.0.0.1 only; every API call needs the random token in the printed link; the Host header must be loopback (DNS rebinding); strict content security policy; all data rendered as text, never HTML |
| Your working tree under `/undo` | Undo reverting your own edits | Only files the agent's applied edits reported are restored, each compared with what the agent wrote; any other change is a conflict and plain `/undo` refuses. Snapshots are private git refs with a private index; your index, HEAD, branches and stash are never touched |
| Unattended runs (`ad loop`, team workers, scheduled loops) | An agent acting with nobody watching | Workspace-only sandbox, no network, never asks; MCP servers other than ad's memory are off, live web search is off; on Windows they refuse to start without a ready sandbox; team workers can't write `.git` |

What's **not** in scope:

- Enforcing the sandbox. That is the host's job (Claude Code, Cursor) or the engine's. In ad's own harness, ad chooses the engine sandbox mode and approval policy for each kind of run (see [docs/harness.md](docs/harness.md#safety-model)); `--sandbox danger-full-access` and the "Full access" permission turn the sandbox off on purpose.
- Commands you run yourself with `!` in `ad tui`: like the engine's own `!`, they run unsandboxed, as you.
- Hardening user-supplied skill content — skills are markdown text loaded into the agent's prompt, treated like documentation.
- Protecting against a compromised `node`/`git`/`gh` binary on PATH.
- Multi-tenant isolation — agent-daemon is a single-user tool.

## Deletes of the hosts' config folders

Self-protection denies a delete, move or link that can reach the hosts' config folders in the home folder (and the folders their config variables name), the home folder above them, or ad's state. That includes a glob that can match one (`~/.c*`, a character class, extglob, `**`), a path through a link (on disk, or made earlier on the same line, `ln -t`/`-st` included), `find -L` or `-exec rm {}/` in a folder holding such a link, `rsync --delete` into one, and code calling `rmtree` (or the like) on a named one. Deleting or moving `~/.config` itself, or the folder `XDG_CONFIG_HOME` names, asks.

A delete whose target is only known at run time (a pipe into `xargs rm`, `while read`, an array, `$(…)`, a folder lost after `cd -` or `popd`) is denied when the line names a protected folder, when the folder holds a link to one, or when the target's fixed start is above one (`rm -rf ~/$d`). **Known limit:** otherwise it is allowed, so that everyday deletes don't ask. A target produced at run time with nothing protected visible on the line (for example `rm -rf $(cat list)` where the list names a host's config folder, or a link several folders deep found by `**`) is not caught.

**Further known limits.** `git clean` reaching a protected folder through a link (`cd link && git clean -fdx :/`) is low risk: git removes the link without following it, so the check does not treat it as a delete of the target. A function or alias is judged by its whole line: one that deletes or changes permissions is denied only when a call passes a word naming a protected folder, so a body that builds the path itself is not caught. A `shift` anywhere on the line checks both the shifted and unshifted words. Permission changes are judged by the owner's read bit (`chmod 0`, `a-rwx`, `u=`); other locks, such as removing only write or execute, are not. A script file the line runs is read when it is 64 KB or less and judged (a shell script line by line, other code by the delete-beside-a-protected-folder rule), and a path built from parts on the line is judged with its known parts filled in; still outside what a command check can see: a larger script, one that reads its targets at run time, a script reached through a variable or a glob, and code that builds a protected path from parts with no folder name in its text.

## The fail-safe decision

Every hook handler under [runtime/src/hooks/](runtime/src/hooks/) **never blocks the agent's tool call because of its own bug**. When stdin is malformed, the file doesn't exist, or the handler throws unexpectedly, the result is `{}` (pass through). The call then goes through the host's own permission check exactly as if the hook weren't there.

**A hook never answers allow.** No objection is `{}` too. Claude Code reads `{"decision":"approve"}` on PreToolUse (and `permissionDecision: "allow"`) as allow, and skips the user's own permission prompt. In ad 3.1.0 and earlier, the security profile's Bash guard and MCP audit answered that for every call they didn't block. `hooks.test.mjs`, `codex-hooks.test.mjs` and `hook-configs.test.mjs` hold the handlers and the shipped hook configurations to this.

**Why:** a daemon bug that blocked legitimate tool calls would be a worse failure mode than the bug it was trying to catch. Users would disable the hook entirely on the first false positive, losing the real protection it provides on well-formed input.

**Trade-off:** an adversary who could feed crafted JSON to our hook stdin could bypass the block. But the JSON comes from the host harness (Claude Code / Cursor / Codex), not from user input — so this requires either compromising the host or running on the user's local machine. Both scenarios are out of scope; if either holds, the attacker already has more direct paths to harm.

**What we still catch on adversarial input** (the cases the hook is designed for, not the cases the hook isn't designed to defend against):

- `git commit --no-verify` / `git push --no-verify` — blocked. The pattern matches the literal substring even inside semicolon-joined / backgrounded variants.
- `npm run dev` / `pnpm dev` / `yarn dev` outside tmux on Linux/macOS — blocked.
- MCP calls to non-trusted servers — warned (not blocked) and audit-logged. The trusted list is configurable via `AGENT_DAEMON_TRUSTED_MCP=server1,server2`.
- `console.log` left in JS/TS files just edited — warned on stderr.

## The agent harness and terminal UI

The harness drives a pinned app-server. The engine owns the agent loop, the model calls and the sandbox; ad decides the sandbox mode and approval policy for each kind of run, and wires in its memory, hooks and skills. The table above lists the main assets. In more detail:

- **Hooks inside the harness** are the same handlers as in Claude Code, with the same fail-safe rule: pass through on their own error, never allow. Only hooks from ad's own `hooks.json` are trusted automatically; a repo's or plugin's hooks are not.
- **Folder trust.** The first time `ad tui` runs in a folder it asks whether you trust it; only a trusted folder may run its own hooks, skills and settings.
- **ad's memory MCP server** (`agent-daemon-memory`) is registered in the harness home and its tools run without an approval prompt, unless you set an approval mode for that server yourself. Its blast radius: it reads the local memory store and can write only retrieval counters and a usefulness score; it can't insert, delete or change memory text ([details](mcp/agent-daemon-memory/README.md#security-blast-radius)).
- **Local files the TUI writes.** The prompt history (`~/.agent-daemon/tui/history.jsonl`) is owner-only (0600) and never stores masked answers. `/export` writes a new file inside the current folder only (no overwrite, no device names, no path through a link that leads out). Prompts typed under `/private` are wrapped in `<private>`, which ad's extractors drop, so they never become learnings.
- **Windows.** The engine's PATH leaves out every `WindowsApps` folder, so commands never run in a Store (MSIX) PowerShell that the sandbox can't start; they run sandboxed in an MSI PowerShell 7 or Windows PowerShell 5.1. `ad sandbox setup --elevated` creates machine-wide sandbox accounts that your own install uses too.
- **`ad acp`** speaks the Agent Client Protocol on stdio to the editor that started it; approvals become the editor's permission prompts.
- **Team workers and Claude Code calls start without a shell.** Task text reaches a Claude worker only on stdin and in a temporary system-prompt file, so `&`, `|` or `%VAR%` in a task can't run as commands on your machine. On Windows, `claude`, `git` and Windows PowerShell (which receives secrets on stdin for DPAPI) are started by full path (PATH, or `%SystemRoot%\System32`), never looked up in the current folder, so a `git.exe` planted in a repo doesn't run. Team, role and agent names are limited to letters, digits, `.`, `_` and `-`. The same rule covers every program ad starts: git, `qmd`, editors, the browser opener, `taskkill` and `attrib`. The one deliberate shell is `cmd.exe` for an editor that is a `.cmd` file (VS Code's `code.cmd`), started by full path, and ad refuses arguments it can't pass to it safely. A test fails if new code starts a shell or a bare program name.
- **Claude workers run with `--dangerously-skip-permissions`** (opt-in: `--engine claude` or `AD_AGENT_ENGINE=claude`). Such a worker can run any command as you, reach the network and read your files; its git worktree is not a sandbox. The default worker is ad's engine: sandboxed to its worktree, no network, no approvals.

## Audit log

When the `security` install profile is active, every MCP call writes one JSONL line to `~/.agent-daemon/audit/mcp.jsonl`:

```json
{"ts":"2026-05-11T17:58:16.269Z","server":"qmd","tool":"search","session":null,"project":"..."}
```

- **Rotation**: when the file exceeds 10 MB, it rotates to `mcp.jsonl.1`. Older rotations push down (`.1` → `.2`, `.2` → `.3`). Generation 4 is discarded. Worst-case disk usage: ~40 MB.
- **Trusted list**: `AGENT_DAEMON_TRUSTED_MCP=server1,server2` extends the default (qmd, graphify, context-mode, repomix, ccd_session, ccd_session_mgmt, ccd_directory, scheduled-tasks, mcp-registry).
- **Not shipped remotely.** The audit log stays on the user's machine. No telemetry, no phone-home.

## Vendored upstream

The vendored ECC snapshot at `vendored/everything-claude-code/` is **read-only and gitignored**. Only [`vendored/MANIFEST.md`](vendored/MANIFEST.md) (pinned commit SHA) and [`vendored/fetch.mjs`](vendored/fetch.mjs) (re-hydration script) are tracked.

If upstream is compromised, re-hydration via `node vendored/fetch.mjs --force` would pull the bad commit. Mitigation: the pin is reviewed when bumped, and we keep our hand-merged content (`methodology-api-design`, `methodology-tdd`) cleanly attributed so a bad pull is visible in `git diff`.

## Memory

- **Scope.** Memory is kept per project: notes from one project are never served in another unless you accept them as cross-project. A collided or unattributable note stays where it was until you assign it.
- **Data, not instructions.** Notes reach an agent as quoted data; notes that read like instructions, or hold something shaped like a key, are held back (quarantined) instead of served.
- **Review gate.** Every note waits for `ad review` or `ad memory held`: your captured corrections, notes an agent writes, imported memory and cross-project promotions. Review needs your own terminal (no agent process above it; a dialog code in an editor's terminal, tmux or ssh) and a typed confirmation. The limit: an agent that drives a real terminal's input, or reads your screen, is outside that guard.
- **Bundles.** `ad state export` never includes keys, sign-ins or the engine's folders; `ad state import` refuses a bundle with unsafe names or database parts ad didn't make, before writing anything.
- **Your agents' history.** `ad mistakes` reads Claude Code and Codex transcripts only after you confirm (without a terminal, only with `--yes`). It writes nothing, makes no network call and starts no process. The sentences it shows are redacted (secrets, paths, e-mail addresses, IP addresses, your account name); names of other people in your prompts are not detected, so read a `--share` summary before you post it.

## Supported versions

| Version | Supported |
|---|---|
| 3.x (the latest release) | yes: security fixes |
| 2.x and older | no: please update |

## Reporting a vulnerability

- Email: pankajmahaur2003@gmail.com
- Or open a private security advisory on [GitHub](https://github.com/pankaj-mahaur/Agent-Daemon/security/advisories).

We aim to acknowledge within 72 hours and ship a fix on the `main` branch within 7 days for issues of high severity or above.
