### Size-up (you, no agent)

Name the files likely touched, the risk and the check commands, and read the data block. Pick a depth:

- **chat**: one file, obvious change. Say in one line that you will edit the tree directly, offer **run in a workspace** instead, then check the change the way `/{{f}}:prove` does.
- **light**: no validator, at most 2 rounds.
- **full**: every step below.
- **too big**: say "split it and run `/{{f}}:build` per part" and stop.

Refuse, with the reason in one line, when the data block shows `git: none`, `git: unborn`, or a `state` other than `ok` (merge, rebase, cherry-pick, unmerged, sparse). A dirty tree is fine: the run works from a snapshot of it. If `worktrees-ignored: no`, ask before adding the line `.claude/worktrees/` to `.git/info/exclude`; without a yes there is no run.
