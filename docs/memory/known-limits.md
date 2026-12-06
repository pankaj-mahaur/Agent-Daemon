# Known limits

What ad's memory, rules and mistakes report don't do yet, in one place. Each
item links to the page that has the detail. Checked against the code on
5 Dec 2026 (after 3.2.0).

## Hosts

- Only Codex is **tested live**: CI starts the real Codex binary and calls the
  memory tools. Every other host is **built**: its install and package are
  tested in CI, but no acceptance check has run on the real host yet, so treat
  it as beta. The [support matrix](../support-matrix.md) is the source; a row
  moves to tested live only from a passing record on the host itself.
- Codex on Windows: `doctor` (`rules.codex-windows`) says whether it has the
  rules check yet. With Codex's full-access sandbox, rules see shell and patch
  calls only ([rules](rules.md#what-doctor-and-report-show)).

## Rules

- A rule matches what a call says, not what a script it runs does: a command
  hidden in a script, a variable or `eval` isn't seen.
- File rules see edits made with the agent's file tools, not shell redirects
  into a protected path.
- MCP tools aren't checked by rules, and neither are nested agents with their
  own settings.
- A push is judged by its arguments: one that relies on git config or a
  `GIT_DIR=` prefix may name no branch.
- The check fails open: a call it can't check (crash, timeout, unreadable call
  or rules file) runs unchecked. The hook log and `doctor` show it afterwards.
- The typed code stops a script run blind in a terminal the agent opened, not
  one that drives a terminal or reads the screen. It hasn't been checked on a
  real Windows console yet.
- How often the matcher matches a look-alike or misses a real repeat is
  measured on a fixed test set, not on live use: [rules evidence](rules-evidence.md).

Detail: [rules, Limits](rules.md#limits).

## The mistakes report

- Other worktrees of the same repository count as other projects.
- Names of other people inside a sentence aren't redacted automatically; read
  `--share` output before you post it.
- Headless runs (`claude -p`, `codex exec`) and subagent transcripts are left
  out.
- It reads Claude Code and Codex history only. Claude Code deletes transcripts
  after 30 days by default (`cleanupPeriodDays`), so the report sees no further back.

Detail: [the mistakes report](../mistakes.md).

## Review

- Review is a checklist in your own terminal. Without a terminal it only lists;
  inside an agent's shell it refuses. There is no second channel yet for
  places with no trusted terminal.

Detail: [capture, review and forget](review.md).

## Instruction-file import

- `mistakes --save` reads the instruction files at the project root
  (`CLAUDE.md`, `.claude/CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, Cursor rules,
  Copilot instructions). Nested files in subfolders (monorepos) and
  `.claude/rules/` aren't read yet. A file over 512 KiB is skipped.

## Not built yet

These are planned for after launch, not promised for a date:

- Recall: explicit supersede links, pinned learnings, a terminal `recall`
  command.
- A policy file for protected paths and production targets, and rules for MCP
  tools.
- A remote (HTTP) memory server for cloud agents.
- Paid team features: a shared relay and dashboard, a private skills registry,
  policy packs.

See also: [security](security.md), [FAQ](faq.md), [how ad compares](compare.md).
