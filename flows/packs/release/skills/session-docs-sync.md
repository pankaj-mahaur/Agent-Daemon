---
name: session-docs-sync
description: "Use at the end of a multi-step session: re-read all of it, route outcomes, decisions and lessons to the right docs, update in place, and check the numbers agree."
---
# Session docs sync: close a session so the next one starts from the files alone

Decide what to write and where, for any kind of session: coding, research, outreach, planning.

## When to use

At the end of any session with several steps, or when the user asks to bring the docs and notes up to date.

## Procedure

1. **Orient.** Get today's date from the system, never from file names. Find the project's doc system: its instruction file, docs folder, status file, changelog, backlog. If there is none, produce a handoff block in the reply instead. Read every file before editing it.
2. **Reconstruct the whole session**, not just the last task. Sort what happened into buckets:
   - Outcomes: what shipped or was sent, with counts and confirmations actually seen
   - Not done or dropped, and why
   - Pending on the user: a login, a decision, a date to wait for
   - Decisions and preferences stated
   - Corrections the user made
   - Mechanics learned: gotchas, tool limits, steps that worked
   - Numbers: totals and statuses
   Record only what was verified; mark the rest unverified.
3. **Route, one topic per file.** Today's events to the dated log; project outcome and state to the status file; a durable fact or decision to the memory or decisions file; how-tos and gotchas to the playbook or docs for that area; new folders or skills to the changelog and indexes.
4. **Write rules.** Update in place, never `-v2` files. Absolute dates. Exact counts. Clear status marks. No secrets, one-time codes, card numbers or home addresses. No new sync files unless the user asks.
5. **Organise.** A folder of dated files gets an index-by-type table at the top of its README. Do not move or rename files unless asked; it breaks links. If asked, fix every link and log it.
6. **Verify.** Re-read the changed sections. The same numbers must appear in every place that states them. Search for stale "pending" lines and old totals. Bump "updated" dates. A fresh session should be able to answer what was done, what is pending and how to do it again, from the files alone.
7. **Report briefly.** Synced, which files, the list of changes, what is pending on the user, and that nothing was committed unless asked.

## Examples

- A research session ends: outcomes go to the project status file, the sources that proved unreliable go to the area's notes, and the open question goes under "pending on the user".
- A release session ends: the changelog and README match the shipped build, the plan part is marked done with the date, and the push command is printed for the user to run.

```print
git push -u origin <branch>
```

## Anti-patterns

- Summarising only the last task.
- Recording intentions as facts.
- Editing generated or vendored copies.
- Committing or pushing as part of the sync: docs the user asked for are written without asking, but a commit is only made when asked, staging files by name, and the push is always the user's.
