# Where the launch numbers come from

Any number in ad's launch copy (README, listings, posts) is one of two kinds,
and each links back here or to its own source. Nothing else is quoted: no
install or user counts until they exist, no recall or benchmark numbers.

Counts are written as counts ("0 of 110"), not percentages. The claims lint
(`runtime/scripts/check-claims.mjs`) fails a percentage that has no link and no
named baseline.

## 1. The maintainer's own mistakes report

Numbers from running ad's [mistakes report](../mistakes.md) and
[`report`](metrics.md) on the maintainer's own machine and history. They are
true for one setup, not a measure of anyone else's.

**Baseline:** the maintainer's own Claude Code and Codex history, as
`mistakes` reads it (the days it covers are stated with the numbers); for
weekly counts, the maintainer's own `report` since install.

| Number | Command | Value |
|---|---|---|
| Corrections typed more than once | `npx agent-daemon-memory mistakes` | `[OWNER: N1]` |
| Times those corrections were typed | same | `[OWNER: N2]` |
| Days of history read, per host | same (its coverage line) | `[OWNER: N3 days Claude Code, N3b days Codex]` |
| Of the top 10 repeats, how many could become rules | same | `[OWNER: N4 of 10]` |
| Calls those rules would have asked before, over that window | same | `[OWNER: N5]` |
| Learnings accepted | `npx agent-daemon-memory report --weeks 4` | `[OWNER: N6]` |
| Weekly: stopped / asked / said again after accepting | same | `[OWNER: N7 / N7b / N7c, week of DATE]` |
| Weeks of `report` history | `report --weeks N` | `[OWNER: N8]` |
| Install to first mistakes report, timed | stopwatch, scripted run | `[OWNER: N9 seconds, OS, date]` |

- **Version and date:** `[OWNER: version, date of the run]`. The values are
  re-run on the release candidate, not carried over from 3.2.0.
- **Raw output:** `[OWNER: link to the report --share post]`.

## 2. The rules false-block gate

How often the rule matcher matches a call that only looks like a forbidden one,
on a frozen public test set. Source, method and how to reproduce it:
[rules evidence](rules-evidence.md).

**Baseline:** a frozen set of look-alike calls (corpora frozen 31 Oct 2026,
hashes in `runtime/test/corpora/MANIFEST.json`); the gate fails on any missed
forbidden call or more than 2 of the 110 look-alikes matched.

| Number | Result | Checked |
|---|---|---|
| Look-alike commands and file writes matched by a rule | 0 of 110 | 28 Nov 2026, after 3.2.0 |
| Calls doing the forbidden thing that a rule matched | 124 of 124 | 28 Nov 2026, after 3.2.0 |
| Starter safety policy gate (143 must-block, 145 look-alikes) | passed | 28 Nov 2026 |

- Re-run on the release candidate: `[OWNER: RC version, date, result]`.
- How to say it: "On a fixed set of 110 commands and file writes that look like
  a forbidden one but aren't, the rule matcher matched none." Not "no false
  blocks" or "never wrong": it is a fixed test set, not live use.
