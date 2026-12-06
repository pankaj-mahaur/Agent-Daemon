# How ad's memory compares

Other tools that remember things for coding agents, or stop risky commands, and
how ad's memory differs from each. Every statement about another tool comes
from that tool's own page, linked; what we couldn't confirm there is left out.
Checked on **5 Dec 2026**: these tools change fast, so check their pages too.
Corrections welcome as an issue.

**What ad's memory does, for reference:** it keeps the corrections you give
your agents in one local SQLite file; every note waits for your review in your
own terminal before it is used; an accepted correction that names a command or
a file can become a rule that asks before, or stops, that call; and
`mistakes` reads your past Claude Code and Codex history to show which
corrections you keep typing. Hosts and their status: [support matrix](../support-matrix.md).
Its limits: [known limits](known-limits.md).

## Claude Code `/insights`

- **What it is:** a built-in command that writes an HTML report on your recent
  sessions on that machine: which projects you work in, how you use Claude
  Code, where things go wrong, and features to try
  ([commands reference](https://code.claude.com/docs/en/commands)).
- **How it differs:** `/insights` reports on how you work; it doesn't store
  corrections or bring them back. ad's `mistakes` report also reads your
  history, but counts the corrections you typed more than once, in Claude Code
  and Codex, and `--save` puts them up for review so they can be remembered.
  They can be used together.

## Claude Code auto memory

- **What it is:** notes Claude writes itself from your corrections and
  preferences, in `~/.claude/projects/<project>/memory/` as plain Markdown. It
  is on by default in local sessions; Claude decides what is worth saving; the
  first 200 lines or 25KB of `MEMORY.md` load at session start; it is
  machine-local; `/memory` browses and edits it, and `autoMemoryEnabled` turns
  it off ([memory docs](https://code.claude.com/docs/en/memory)).
- **How it differs:** auto memory saves without a review step and serves Claude
  Code. ad's notes wait for your review, can serve several agents from one
  store, and can become rules that ask before a call. ad's
  [recall page](recall.md#other-memory-on-the-same-machine) says how the two
  sit side by side.

## claude-mem

- **What it is:** hooks capture tool calls and an observer model writes
  compressed notes into a local SQLite store with vector search; cloud sync is
  opt-in; works with Claude Code and many other agents; Apache-2.0
  ([repository](https://github.com/thedotmack/claude-mem)).
- **How it differs:** claude-mem records what happens in a session
  automatically. ad records corrections and project facts, and each one waits
  for your review before it is used. ad has no model in the capture path
  (an optional digest can use one, only if you turn it on).

## Engram

- **What it is:** a single Go binary with a local SQLite (FTS5) store, reached
  through MCP, an HTTP API, a CLI and a terminal UI. The agent saves curated
  memories on purpose; optional sync and cloud; setup targets for many agents;
  MIT ([repository](https://github.com/Gentleman-Programming/engram)).
- **How it differs:** in Engram the agent decides what to save. In ad, what the
  hooks capture and what an agent records both wait for your review, and
  accepted corrections can become rules.

## cass-memory

- **What it is:** an alpha "procedural memory" tool that turns past sessions
  into a playbook of rules with confidence scores and helpful/harmful feedback,
  stored under `~/.cass-memory/`. Reflection sends session content to the model
  provider you configure; an opt-in session-end hook runs it automatically;
  MIT ([repository](https://github.com/Dicklesworthstone/cass_memory_system)).
- **How it differs:** cass-memory distils rules from sessions with a model. ad
  doesn't need a model to capture or review, and a correction becomes a rule
  only when you accept it as one.

## dcg (destructive command guard)

- **What it is:** a hook that blocks destructive shell, git and filesystem
  commands before an agent runs them, using built-in rule packs plus your own
  YAML packs, an allowlist and one-time overrides; supports many agents;
  MIT with an added rider (see its LICENSE)
  ([repository](https://github.com/Dicklesworthstone/destructive_command_guard)).
- **How it differs:** dcg is a fixed and configurable guard. ad's rules come
  from your own accepted corrections, and its
  [starter safety policy](security.md#starter-safety-policy-off-by-default) is
  a small opt-in set that asks rather than blocks. They can run side by side.

## claude-code-safety-net

- **What it is:** a pre-execution guard that blocks destructive git and
  filesystem commands and attempts to read secrets, looking through wrappers
  such as `bash -c`; presets, per-rule switches, optional rulebooks and your
  own JSON; says it is not a sandbox; supports many agents; MIT
  ([repository](https://github.com/kenryu42/claude-code-safety-net)).
- **How it differs:** like dcg, its rules are written ahead of time. ad's rules
  come from corrections you accept, and ad is a memory first. Neither ad's rules
  nor its starter policy are a sandbox either.

## Left out

We couldn't confirm these on the tools' own pages, so they aren't stated above:
claude-code-safety-net's hook type and rulebook format, and dcg's custom-pack
syntax.
