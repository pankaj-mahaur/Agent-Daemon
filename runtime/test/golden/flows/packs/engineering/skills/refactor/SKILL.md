---
name: refactor
description: "Change a codebase's structure without changing its behaviour: pin the behaviour with checks, move in small green steps, prove nothing changed. Typed only."
argument-hint: "[what to restructure]"
disable-model-invocation: true
---
# Refactor: same behaviour, better shape

Target: $ARGUMENTS

**Use when** the code works and its shape is the problem: duplication, tangled modules, a file doing three jobs, a rename across the codebase.
**Not when** behaviour should change too. Do that as its own feature or bug fix, separately.

## Phases

| # | Phase | Do | Gate to pass |
|---|---|---|---|
| 1 | Understand | Map who calls what; read the callers before the code you will move | You can name the target shape in three lines |
| 2 | Pin the behaviour | Check that tests cover what will move. Where they don't, add characterisation tests that record current behaviour, bugs included | The suite is green, and it would fail if the behaviour changed |
| 3 | Plan the moves | An ordered list of small, reversible steps; each leaves the suite green | **You approve** the target shape and the order |
| 4 | Move | One step, run the suite, offer a commit point. Repeat. No behaviour change inside a step | Green after every step |
| 5 | Review | Read the whole diff with one question on top: did any behaviour change? Fix what you find and read again | No finding at medium severity or above |
| 6 | Verify | Walk the same real paths as before: same results, public API and response shapes unchanged | Before and after match |
| 7 | Close | Summarise what moved, what was deleted and the list of bugs found on the way | The summary is handed over |

## Rules

- A bug found on the way is written down, not fixed in this diff.
- A rename across many files is one mechanical commit with nothing else in it.
- Do not normalise values that are deliberately exact.
- If a step can't keep the suite green, the step is too big: split it.
- Deleting dead code is a deletion: list it and wait for the yes.
- Commit only when asked. When the work ships, print the push command for the user; never push.

## Stop and ask

- The refactor needs a public API, schema or config change.
- Coverage is too thin to pin the behaviour and writing the tests would take longer than the refactor.

## Done means

The suite and the real paths behave exactly as before, the target shape from phase 3 exists, and the side list of bugs found is handed over.
