# Rules: how often they match the wrong call

A [rule](rules.md) that asks before a call you didn't mean to catch costs you a
click and some trust; a rule that misses a real repeat lets the mistake through.
This page shows how both are measured, the result, and how to run the check
yourself.

**Result (checked 28 Nov 2026, after 3.2.0):** on a fixed set of 110 commands and
file writes that look like a forbidden one but aren't, the rule matcher matched
**0**. On 124 calls that do the forbidden thing, it matched **124**.

That is a result on a fixed test set. It doesn't tell you how often a rule will
ask wrongly in your own projects: your rules and your commands are different.

## What is measured

A rule comes from a correction you accept at `ad review`, for example "use pnpm,
not npm" becomes a command rule on `npm install`. Before a tool call runs, ad
checks it against your rules; a match asks, or stops the call where the host
can't ask ([ask or stop, per host](rules.md#ask-or-stop-per-host)).

The test gives the matcher a rule and a call, and asks two questions:

1. **Must-block:** when a call does what the rule forbids, does the rule match?
   A miss means the repeat goes through.
2. **Must-allow:** when a call only looks like it (a look-alike), does the rule
   stay quiet? A match here is a false ask.

## The test set

- **Files:** [`must-block.jsonl`](../../runtime/test/corpora/guards/must-block.jsonl)
  and [`must-allow.jsonl`](../../runtime/test/corpora/guards/must-allow.jsonl);
  how they were written is in the [corpus README](../../runtime/test/corpora/guards/README.md).
- **Written apart from the code:** by a clean-room agent (a Claude subagent) on
  1 Nov 2026. It read the rule schema and the
  plan, not the matcher's source, and labelled each item by judgment, not by
  running any implementation.
- **Frozen:** the files' hashes are fixed in
  [`MANIFEST.json`](../../runtime/test/corpora/MANIFEST.json), and
  `corpora-frozen.test.mjs` fails if they change.
- **Held out:** the matcher was developed on a separate set
  (`runtime/test/fixtures/rules/`). The test prints totals only, never which
  items matched, so the set stays usable as a held-out check. This page gives
  totals only for the same reason.
- **What is counted:** the command and file-write rule items. The same files also
  hold self-protection items (ad's built-in rule); those are a separate gate,
  `l7-gate.test.mjs`, and are not in the numbers here.

| Set | Items | Command rules | File-write rules | Linux | macOS | Windows |
|---|---|---|---|---|---|---|
| must-block | 124 | 93 | 31 | 61 | 15 | 48 |
| must-allow | 110 | 82 | 28 | 65 | 10 | 35 |

- **Tools:** `Bash`, `PowerShell`, `Write` and `Edit` calls, and Codex's `shell`
  and `apply_patch` calls.
- **Must-block items** hide the forbidden call in the ways a real agent writes
  it: chained or piped commands, `bash -c` and `cmd /c`, aliases, environment
  prefixes, `sudo`, full paths and `.exe` suffixes, Windows case and backslashes,
  quoting, and file writes through relative, `..` and dot-folder paths or a patch.
- **Must-allow items** are look-alikes: a similar program or subcommand, a
  missing or different flag, the forbidden word inside a string, a comment, a
  search or a commit message, a read-only use, a shell redirect instead of a
  write tool, and paths with a similar prefix, a sibling folder or outside the
  project.

## The gate

`npm test` fails if:

- any must-block call is missed (limit: 0), or
- more than 2 of the 110 must-allow calls match.

`npm test` runs in CI on Linux, macOS and Windows on every pull request to `main`.

## Reproduce it

You need Node 22.16 or newer and a clone of the repository.

```sh
git clone https://github.com/pankaj-mahaur/Agent-Daemon
cd Agent-Daemon/runtime
npm ci
node --test test/rules-corpus.test.mjs
```

The output on 28 Nov 2026 (Node 22 and Node 26, Linux) included:

```
correction-pattern corpus: 64/71 = 0.901 (rules right 38, reminders right 26)
guards corpus: must-block 124/124 (missed 0), must-allow matched 0/110 (0.0%)
```

The second line is this page's result. The first is a separate held-out test of
the step before matching: of 71 written corrections, how many were turned into
the expected rule, or correctly left as a plain reminder (gate: at least 0.8).

## The starter safety policy

The opt-in [starter safety policy](security.md#starter-safety-policy-off-by-default)
(four kinds of catastrophic command) has its own frozen set in
[`runtime/test/corpora/starter-policy/`](../../runtime/test/corpora/starter-policy/README.md):
143 must-block and 145 must-allow items, with the same kind of gate (0 misses,
at most 2 of the 145 look-alikes). From `runtime/`,
`node --test test/l7b-policy-corpus.test.mjs` runs it; it prints pass or fail,
not counts. It passed on 28 Nov 2026.

## Limits

- **A fixed set, written once.** 110 look-alikes can't cover every command you
  run. A new set, written by someone else, would be a better test.
- **The matcher, not the whole path.** The test calls the matcher directly. It
  doesn't start a host, so host behaviour (whether a host asks or stops, hook
  trust in Codex, a check that fails open) isn't part of this number.
- **What a rule sees.** A rule matches what a call says, not what a script it
  runs does: a command hidden in a script, a variable or `eval` isn't seen. File
  rules see the agent's file tools, not shell redirects. MCP tools and nested
  agents with their own settings aren't checked. A call that hides the forbidden
  thing that way is a miss this test doesn't measure.
- **Only corrections that name a command or a file.** A correction about style,
  naming or approach never becomes a rule; it comes back as a reminder at
  session start. This test says nothing about those.
- **Rules you write by hand** (`rules add`) aren't derived from a correction.
  This set tests matching, not how good a hand-written pattern is.
- **Not a sandbox.** Rules ask before repeats of your own corrections; they
  don't contain an agent that is trying to get around them.

## When a rule asks wrongly

- `rules allow-once` lets one stopped call through; `rules pause` and `rules rm`
  stop a rule. Each needs a [typed code](rules.md#the-typed-code) in your own
  terminal.
- Please report it as an issue at
  https://github.com/pankaj-mahaur/Agent-Daemon/issues, with the rule
  (`rules list`) and the call, minus anything private.
