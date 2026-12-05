---
name: docs-update
description: "Bring the project's own documents back in line with what actually shipped: only the ones the change made stale, edited in place, describing what exists. Typed only."
argument-hint: "[the change that shipped]"
disable-model-invocation: true
---
# Docs update: say what the code now does

Target: $ARGUMENTS

**Use when** a change is done and verified, and the docs should match it. Do this as part of finishing, so nobody has to ask.
**Not when** the work is a documentation rewrite. This touches only what the change made stale.

## Phases

| # | Phase | Do | Gate to pass |
|---|---|---|---|
| 1 | Find the stale | Search the docs for the names you touched: routes, commands, env vars, file paths, config keys, version numbers, screenshots of changed UI. Include agent instruction files, the README, the docs folder, the backlog and any plan whose part you just finished | A list of files and the lines that are now wrong |
| 2 | Update in place | Edit the existing file. No `-v2`, no new summary file, no parallel copy | No new files created |
| 3 | Write what exists | Describe behaviour as shipped and verified. Intent and "will" go in the backlog, not the docs | Every claim was seen working |
| 4 | Keep instruction files in step | Where a project has more than one agent instruction file, a change to one is a change to the others | The files agree |
| 5 | Mark plan and backlog | The finished part is marked done with the date and commit; the next step is stated | The next reader knows where to start |
| 6 | Record decisions | A decision is written as a decision: what was chosen, why, and what would reopen it | Each decision has its reason |
| 7 | Check links and commands | Every path you touched exists and every command you touched runs | Nothing dangling |
| 8 | List | One line per updated file | The list is handed over |

## Rules

- Only docs the change touched.
- Do not rewrite an instruction file wholesale; edit the lines that changed.
- Shared docs are plain English.
- No secrets, credentialed hostnames or personal details in docs.
- Commit only when asked, staging files by name. When the docs ship, print the push command for the user to run; never push.

```print
git push -u origin <branch>
```

## Stop and ask

- The only fix for a doc is to rewrite most of it.
- Two docs disagree and the code does not settle which is right.

## Done means

A reader of the docs would describe the system the way the code now behaves.

## Failure modes

- Docs that describe the plan instead of the result.
- A new file created because finding the old one took effort.
- A changelog entry for work that was not shipped.
- Updating the README and leaving the agent instruction file stale, so the next session works from the old map.
