---
name: ship-it
description: "Take finished work to a branch, a PR or production: pre-flight, a per-action yes, the project's own deploy path, and a live check that proves the new build answers. Prints the push command; never pushes. Typed only."
argument-hint: "[what to ship, and where]"
disable-model-invocation: true
---
# Ship it: from done to live, with proof

Target: $ARGUMENTS

**Use when** the work is finished and verified locally, and it has to go somewhere: a remote branch, a PR, staging, production.
**Not when** the work is unfinished. Do not pitch shipping early.

## Phases

| # | Phase | Do | Gate to pass |
|---|---|---|---|
| 0 | Final review | If no review ran on this work, read the whole diff first: correctness, then security, then maintainability. Pushing, deploying and then finding the bug on live is the pattern this phase prevents | Verdict: ship |
| 1 | Pre-flight | Repo state, current branch and its base, what is unpushed, CI status, pending migrations, env changes the target needs | A one-screen summary of exactly what will ship |
| 2 | Confirm | State which commits, to which branch or environment, with which migration or env change | **You say yes to that specific action** |
| 3 | Back up | Before a production migration or a risky deploy: a database backup, and the rollback step written down | The rollback is one command you have read |
| 4 | Ship | Commit only if asked, staging files by name. Use the project's own deploy script or pipeline, never a hand-rolled copy. Print the push command for the user to run | The pipeline or script reports success |
| 5 | Prove it live | Identify the new build on the live URL past any cache, exercise the changed path, read the logs, watch services for a few minutes | The **new** version answered, not just a 200 |
| 6 | Close | A sync line (`HEAD=<short hash> on <branch> · ahead/behind origin 0/0 · tree clean`), at most five bullets on what shipped, docs brought up to date (the `/flow-release:docs-update` workflow covers this), changelog entry for what really shipped | The summary is handed over |

## Printing the push

The user runs the push; you never do. Print this block with the real branch name filled in, then stop:

```print
git push -u origin <branch>
```

## Variant: PR until green

Wait for CI, read the failing job's log, fix the cause, and print the push command again for the user to run. Stop when CI is green on the exact final commit and every blocker-level review comment is addressed. Each push is the user's own action. Three failed rounds on the same job: stop and report.

## Rules

- A push does not roll into a merge or a deploy. Each is its own yes, and the merge is the user's unless handed over. If the user asked only for the push, stop after printing the push command.
- Read CI after every push yourself. The user should not be the one who notices it is red.
- Process managers keep a saved environment. After a secret or env change, read the effective value from the running process.
- Never restart a process manager from inside a remote session that depends on it.
- A restart seen on staging may be a deploy in progress. Check before treating it as a fault.
- If phase 5 fails, roll back first and diagnose second.
- Check for drift at the start too: production should still equal the last deployed commit.
- When verifying live, assert a marker from an older commit as well as the new one. The new marker alone does not prove the rest of the build arrived.
- A migration that adds a column the code reads carries its backfill in the runbook, and a data check after the deploy.
- Take production names (database, host, service) from the project's access document, never from a neighbouring command. Local and production names differ.
- Never record something as live from the command that created it. A draft or inactive record can answer with a success status.
- Pin the exact image or package tag, and rebuild every consumer of it.
- Never skip hooks or checks to get a push through.

## Stop and ask

- Phase 2, always, and again for each further push, merge or deploy.
- A migration that is destructive or cannot be rolled back.
- CI is red.

## Done means

The sync line is true, the live check passed on the new build, and the rollback step is recorded. If any of the three is missing, the reply says which.
