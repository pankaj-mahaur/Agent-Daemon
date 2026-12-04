### Snapshot and workspace (after the approval)

The run works in its own git worktree under `.claude/worktrees/flows-<run-id>`, made from a snapshot of the user's current state (tracked and untracked files, not ignored ones). The user's tree, index and stash stay untouched until Apply. **On Codex this workspace is unguarded**: no hook screens the agents' edits, so say "unguarded workspace" in the approval and the run table. The leak check still compares the user's side before Apply, and Apply and undo work per file. The checks run once in the workspace as the baseline.

In place is opt-in (the user must ask for it): edit the user's tree directly, and before the first edit run `{{inplace-command}} begin --project "$PWD" --own <file>…` with the files the plan owns; undo restores only those files.
