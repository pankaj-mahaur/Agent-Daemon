---
name: fix
description: "Reproduce a bug, find its root cause, fix it and prove it in its own workspace, then apply it when you say so. Typed only: /{{f}}:fix <what is wrong>."
argument-hint: "<what is wrong>"
context: true
script: fix-run
---
# /{{f}}:fix: reproduce → find the cause → fix → prove

Bug: $ARGUMENTS

{{> rules}}

{{> context}}

## Steps

{{> size-up}}

**Read the report first.** When most of what the user pasted is terminal output, that output is the bug report: say in one line whether it looks good, bad or alarming (a leaked secret, lost data, a failing deploy) before you ask for anything.

**Production down for users right now?** This preset fixes the cause in a workspace; it never touches a live system. Stabilise first by hand (roll back the last deploy, restart the one failing service, back up before any write), then run it for the cause.

`fix` needs at least one check: the command whose failing output shows the bug, or the project's test command. Without one, ask for it.

{{> start-question}}

{{> approval}}

There is no plan step: the approval has the same summary, cost line and picks, then **Run** or **Cancel**.

{{> workspace}}

{{> recall}}

### The run

1. **Baseline** (`tester`, `fast`): the checks run once and the failing lines are recorded.
2. **Reproduce** (`implementer`): the smallest failing test or command that shows the bug, run and shown failing. Nothing is fixed yet. A bug that cannot be reproduced stops the run with what was tried: it is reported as not reproduced, never as fixed.
3. **Find the cause** (`scout`, then `planner`, both read-only: they work from the reproduction output and the code, and mark what only a command can confirm): walk the ladder cheapest first: services up → data present → cache stale → request correct → code wrong. Check the boring causes (wrong environment or account, an expired or truncated key, a stale process holding the port, a saved setting overriding the file, a CDN serving the old build), then narrow by bisecting the commit, the input or the component. Test one hypothesis at a time: state it, state what would disprove it, run that; add instrumentation rather than reading more code. Rank the hypotheses; name the root cause in one sentence, with its evidence, before any fix is written.
4. **Fix** (`implementer`): first confirm the named cause with a command (the run stops if the evidence doesn't hold), then the smallest change at the root cause, with a regression test that fails before the fix and passes after. Never loosen a security or validation check to make an error go away, never swallow the error, and never fix where the error surfaced instead of where it started.
5. **Prove** (`tester`): the reproduction now passes and there are no new failures against the baseline. A changed error message is not a fix.
6. **Review once** (`reviewer`, then `validator`, `deep`; none at light depth): the one round looks at the fix and lists other places with the same pattern, as a list and never as edits. Confirmed critical and high findings are shown as left for the user, who can run `/{{f}}:iterate` on them.

Caps: {{caps}}. Stop and ask when: the bug cannot be reproduced; the cause is not confirmed; two hypotheses are disproved on the same line of attack; the fix needs a schema change, a dependency change or a config that affects deploys; or the only way to make it pass loosens a check. If the proof fails, stop and ask instead of patching again.

{{> workflow}}

This workflow's `args` also carry `task` (the bug report) and `depth` (`full` or `light`; light skips the review). When it stops and asks, show the reason and the agent's report; if the user answers, relaunch the same run with their words in `hint`: the agents before the stop are replayed, not run again. Its result `state` is `done` or `needs-input` with a `reason`.

{{> finish}}

{{> fallback}}
