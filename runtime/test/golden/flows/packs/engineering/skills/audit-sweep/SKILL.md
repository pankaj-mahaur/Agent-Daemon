---
name: audit-sweep
description: "Work through an existing list of findings (audit, review, lint or dependency backlog) chunk by chunk: highest severity first, one concern per commit, a progress file that survives sessions. Typed only."
argument-hint: "[findings list or file]"
disable-model-invocation: true
---
# Audit sweep: close a findings list, chunk by chunk

List: $ARGUMENTS

**Use when** a list already exists: a security audit, a code review, a lint or dependency backlog, post-merge cleanup.
**Not when** the list still has to be produced. Review first, then sweep.

## Phases

| # | Phase | Do | Gate to pass |
|---|---|---|---|
| 1 | Load the list | Put every finding in one ledger (id, severity, file, status, evidence) or adopt the existing file. Check each finding is still real against the current code | Stale findings are marked, not silently removed |
| 2 | Order and chunk | Severity first. Group findings that share a root cause or a file. Refactors that are not fixes are **deferred by design** and listed as such | **You approve** the order and the deferrals |
| 3 | Per chunk: plan | Three lines: what changes, what could break, how it is checked | You say go, unless you asked for a non-stop run |
| 4 | Per chunk: fix | Make the smallest change that closes the finding, one concern only; add a regression check where feasible | The check passes |
| 5 | Per chunk: review | Read the chunk diff cold, fix what you find, read again. For a guard, remove or break it once and watch a check fail | No finding at medium severity or above |
| 6 | Per chunk: record | Update the ledger and the progress file; offer a commit point | Ledger row closed with evidence |
| 7 | Final verify | Run the whole project's checks once; re-run the original audit tool if there was one | No regression |
| 8 | Close | Hand over a done / deferred / declined table and make sure the progress file matches it | The table is handed over |

Phases 3 to 6 repeat for each chunk. In a non-stop run the unit of work is one chunk and the stop condition is no open row at the agreed severity.

## Variant: wave audit for "make this project production-grade"

With no list yet and the whole project in scope, run waves. Each wave is a review that produces findings, then this sweep to close them, then a short notes update before the next wave.

1. Foundation: docs, baseline commands, what runs and how
2. Verification and security: make the checks runnable first, then trust boundaries and auth
3. API contracts and data integrity: callers, serialisers, pagination, business rules
4. Performance: payloads, duplicate fetches, N+1 queries, repeated work
5. Dead code and docs drift: remove only after proof of non-use
6. UX and end-to-end: real workflows, once correctness is stable

Do not optimise a path whose contract or permissions are still wrong, and do not call browser validation complete while runtime health is broken.

## Rules

- One concern per commit, so one fix can be reverted without losing another.
- "Add X to the backlog" means append a row. It never means implement X.
- A finding that needs a design decision is escalated, not guessed.
- Never weaken a check to close a finding.
- Commit only when asked, staging files by name. When the work ships, print the push command for the user; never push.

## Stop and ask

- A finding needs a design or product decision.
- Fixing it needs a public API, schema or config change.
- Closing a finding would mean removing a check or a permission.

## Done means

Every row is fixed, deferred or declined with a reason, the progress file says so, and the final check passed.
