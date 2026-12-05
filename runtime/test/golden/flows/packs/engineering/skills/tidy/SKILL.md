---
name: tidy
description: "Clean up a machine, workspace or repo (worktrees, branches, caches, leftovers): audit first, list with sizes split into safe and unsure, delete only what you approve, report space freed. Typed only."
argument-hint: "[drive, folder or repo to tidy]"
disable-model-invocation: true
---
# Tidy: audit first, delete only what you approve

Scope: $ARGUMENTS

**Use when** disk space, clutter, stale worktrees, old branches or leftover install files are the problem.
Deleting cannot be taken back, so this stays read-only until you approve a list.

## Phases

| # | Phase | Do | Gate to pass |
|---|---|---|---|
| 1 | Scope | Which drive, folder or repo. What is off-limits: anything you name, credentials, other people's work, synced or vendored repos | Boundary stated in one line |
| 2 | Audit | Sizes by folder, largest first. For repos: worktrees, local branches (merged, unmerged, no upstream), stashes, untracked files. For installs: leftover archives, temp folders, duplicate copies | Numbers, not impressions |
| 3 | Classify | Two lists with sizes. **Safe**: regenerable caches, merged branches, worktrees whose PR is merged, installers already installed. **Unsure**: anything with uncommitted or unpushed work, anything you cannot explain. Say what each item is | You can decide by number |
| 4 | Approve | **You pick.** Nothing is removed before this | An explicit list |
| 5 | Protect | For anything not trivially regenerable, confirm it is committed and pushed, or copy it aside first | No only-copy is at risk |
| 6 | Remove | Exactly the approved items. Remove worktrees through git, never by deleting the folder. Prefer the recycle bin or an archive folder over permanent deletion unless you said otherwise | Done, item by item |
| 7 | Organise | Only if you asked: propose the structure first, then move. Leave a pointer where something moved from when others may look for it | Organised by purpose, not just renamed |
| 8 | Report | Space freed, what was removed, what was kept and why, and what still needs you | The report is handed over |

## Rules

- "Check and tell me" means check and tell. Nothing else.
- A branch that is not merged is never "stale" on your say-so alone.
- An untracked or never-committed file has no other copy. `git clean`, `git checkout` and `git reset --hard` destroy it, so none of them is a tidy-up tool.
- Do not clean inside another tool's managed folders (agent homes, package caches with their own cleaner) by hand. Use the tool's own cleanup, or list it for the user.
- Shallow tidying is a failure: organise by purpose, not by file type.

## Stop and ask

- Before any deletion.
- Before moving anything another project links to.

## Done means

You approved a list, exactly that list was removed, the space freed is reported, and nothing unrecoverable was lost.
