---
name: parallel
description: "Plan a change in independent parts, build the parts in parallel workspaces, integrate and review, then apply when you say so. Typed only: /{{f}}:parallel <task>."
argument-hint: "<task>"
context: true
script: parallel-run
---
# /{{f}}:parallel: plan → parts in parallel → integrate → review

Task: $ARGUMENTS

{{> rules}}

{{> context}}

## Steps

{{> size-up}}

{{> start-question}}

### Plan

Spawn `{{f}}:planner` (`deep`). Parts own files with no overlap, name their dependencies, tier (a part marked high-risk may be `deep`) and skills; parts in one wave are independent; at most 6 parts.

{{> approval}}

The approval says parts are edit-only (tests written, not run, until integration), offers **parts run checks** when per-part setup is cheap, and offers **accept the planner's per-part skill map** (repo skills still only when ticked).

{{> workspace}}

{{> recall}}

### Parts, integration, review

1. A precondition agent (`tester`, `fast`) checks the snapshot.
2. Waves of at most 3 parts, each in its own worktree made from the snapshot. A part that depends on earlier parts first applies their owned files' diffs. Implementers never commit; each part ends with a snapshot.
3. The `integrator` applies each part's owned files into the run's workspace (never the user's tree), reports out-of-scope files and does not apply them.
4. Verify and diff in the workspace; review (find, then validate); fix and verify again. Caps: {{caps}}.

{{> workflow}}

With the `ad` runtime, background workers are an alternative the start question may name; print it, never run it:

```print
ad tc <team> && ad sp <team> <part>
```

{{> finish}}

{{> fallback}}
