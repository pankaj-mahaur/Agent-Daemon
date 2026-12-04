---
name: final-review
description: "Use before commit, merge or deploy: senior sign-off on the task's diff in any stack. Review first, fix only blockers and should-fixes, label the evidence, give one verdict."
---
# Final review: review first, fix second

A stack-neutral sign-off pass. If the project has its own checklist, commands or protected paths, apply them on top.

Judge the change on evidence, not confidence. **Report only what you observed.** "Should work" is not a result.

## When to use

A task is complete and about to be committed, merged, deployed or handed over. Not for auditing a whole repository, and not as a place to add features.

## Rules

- **Scope** is the files this task touched plus what they directly affect. A shared include or stylesheet reaches every page that uses it. Do not audit the repository.
- **Assume it works.** Prove a problem exists (a trigger, a measurement, a count) before changing anything. Unease from reading code is not proof.
- **Fix only Blockers and Should-fix.** Everything else is reported, not touched.
- No new dependencies, abstractions, renames or config. No unrelated tests or docs. No rewrites for taste.
  - A regression test or reproduction for a finding you are about to fix **is** related: write it first when feasible.
  - A change the explicit task needs is not a taste rewrite.
- "Already correct" is a valid finding. A short report is a good report.
- **A gate you could not run is a finding, not a pass.** Say which and why. Never bury a risk under passes.
- Record pre-existing failures and warnings; a run that printed warnings is not "clean". A small, provable pre-existing bug in scope may be fixed, labelled pre-existing.
- A review-only request does not authorise edits. No commit, merge or deploy without the user's instruction; pushing is printed for the user, never run.

**Severity**

| Level | Means | Action |
|---|---|---|
| **Blocker** | Breaks, fails the build, insecure, leaks or loses data, wrong output, or a required gate that could not run | Fix |
| **Should-fix** | Contained, cheap, clear correctness or quality win | Fix |
| **Note** | Taste, speculation, a product decision, or out of scope | Report only |

A Note may not hide a failed acceptance requirement.

## Procedure

1. **Establish scope and acceptance.** Read what the task asked for and its done-when. Read the branch, its base and the complete diff, including untracked files.
2. **Checkpoint.** Before editing anything, save a copy of the changed files outside the repository, so this task's changes can be told apart from earlier uncommitted work and nothing is lost.
3. **Load the project's own checklist** if it has one (a review file or a review section in its agent instructions): exact commands, stack-specific items, protected areas.
4. **Pass one, behaviour.** Trace the main path and one failure path. Check each acceptance item against actual behaviour, not against the existence of code. Try empty, invalid and boundary inputs, old or half-filled data, and every branch you touched (logged out, logged in, no profile).
5. **Pass two, adversarial.** Re-read the diff asking different questions: authorisation and ownership, data and secret leakage, untrusted input reaching markup, a query or a shell, backward compatibility of contracts, migration and deploy order, retries and idempotency, concurrent use. For a new write path: who can reach it, does it write anything shared, is it authenticated and rate-limited.
6. **Walk the areas that apply; mark the rest N/A.**
   - Correctness, structure and layering, over-engineering (one-caller abstractions, config never varied, derivable state)
   - Dead code and leftovers
   - Types and boundaries (unchecked casts, external data trusted without validation)
   - UI states (loading, error, empty, disabled, focus), accessibility, fit at phone width
   - Performance, security, privacy (no personal data in logs or URLs), configuration (no hardcoded environment assumptions), production parity (local is not production)
7. **Verify: run, do not assume.**
   - The project's type check, lint, tests and **production** build. A dev-server response is not build verification.
   - Exercise the main path and one failure path in the real thing, as a user would.
   - If a check does not exist, say "not configured"; never report it as passed.
   - Before trusting a green result on anything irreversible, check it against the traps below.
8. **Label the evidence**: *Agent-run* (you executed it now), *User-confirmed* (the user said they tested it), *Inferred* (follows from reading, not re-run), *Blocked* (could not run, with the reason). Never merge these into one "verified".
9. **Report.**
   1. **Verdict**, exactly one: **Ship** (every gate ran and passed), **Ship with notes** (gates passed; named risks remain for the user to decide), **Fix first** (a gate failed or could not be run)
   2. **State**: local, committed or pushed; whether CI ran on the exact final commit
   3. **Blockers**: `file:line`, what is wrong, the trigger, the fix
   4. **Should-fix**: same format
   5. **Notes**: what was deliberately left alone, and why
   6. **Verified** (with the number or output that proves it), **Not verified** and **Pre-existing**, as separate lists, N/A areas named
10. **Then fix** only Blockers and Should-fix, if fixes are authorised. Re-run the affected checks, re-read the final diff, and report what changed status.
11. **Do not commit.** The user says when. After a deploy the review is not over: re-probe the live system with the same markers used locally, plus a control that must still pass.

## Verification traps: ways a check passes while the thing is broken

- **A 200 is not a pass.** Gate on status, a non-empty body and a counted marker. Every probe needs a control that must keep passing, and the old thing must be shown gone, not only the new one present.
- **A line count is not an occurrence count**, and `cmd | tail && echo OK` reports the status of `tail`. Capture the exit code explicitly.
- **The browser hides malformed markup.** Count opening and closing tags in the rendered HTML. Visible is not clickable: hit-test the element's centre.
- **A value can be set and never read** (a config key, an env var).
- **A gate must be able to fail.** Two computations of the same predicate cannot disagree; a control must not call the code under test; a check that only reads cannot fail. Break the guard once and watch a test fail.
- **A text match can be satisfied by a comment** or by the text you add in the same edit. Assert the positive form.
- **When everything fails at once, it is the harness.** Open one output first. A stale server on the port can answer for the new build: one server per session and a build marker in every probe.
- **Data:** "add if not exists" does not convert a column; strictness differs between local and production. Migrations are additive, backed up first, run twice.
- **Security:** code reachable only by a forged request is a finding; emitting a token is not enforcing it; a guarded page can answer 200 with a body; a fix can be worse than the bug.
- **After deploying**, re-probe the live system with the same markers plus a control and compare sizes with the pre-deploy numbers.

## Examples

- **A small UI fix.** Verdict: Ship. State: local, uncommitted. No Blockers. One Should-fix: a leftover debug print at `Cart.tsx:88`. Verified: type check, 42 tests, production build (Agent-run). Mobile width: Inferred.
- **A required check cannot run.** The acceptance says "verified on staging" and there is no staging access. Verdict: **Fix first**, with that item listed as Blocked. A mock or a local run does not stand in for it.

## Anti-patterns

- Turning the review into a refactor.
- Reporting a preference as a Should-fix.
- A green badge obtained by weakening a test, widening a permission or deleting a cache.
- "Lint passed" when the project has no lint script.
- Calling an HTTP 200 a UX validation, or "CI is green" a sign-off when CI ran on an earlier commit.
