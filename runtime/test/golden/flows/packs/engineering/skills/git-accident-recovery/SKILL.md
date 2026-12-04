---
name: git-accident-recovery
description: "Use when git went wrong: a wrong or misplaced commit, an accidental pull, merge or push, a tracked file that should be ignored, a leaked secret. Rescue point first, then the mildest undo."
---
# Git accident recovery: rescue point first, mildest undo

Prevention hooks do not help once the mistake is made. The danger then is the fix: a hurried hard reset or checkout that destroys the only copy of the work.

## When to use

A wrong commit, a commit on the wrong branch, a push to the wrong remote branch, an accidental pull or merge, a file that should never have been tracked, a leaked secret, or a pile of failed experiments to throw away.

## Procedure

1. **Stop and read the state.** `git status`, `git log --oneline -10`, `git branch -vv`, `git stash list` and `git reflog -15`. Say in plain words what actually happened.
2. **Make a rescue point before any fix.** Create a branch or tag at the current commit (`git branch rescue/<date>`). If there is uncommitted work, copy those files outside the repository: an uncommitted file has no other copy, and a stash can be lost.
3. **Classify the accident and choose the mildest tool:**

   | What happened | Mildest fix |
   |---|---|
   | Wrong message, or a file missing from the last local commit | Amend, only if not pushed |
   | Local commit that should not exist | `git reset --soft HEAD~1` keeps the changes staged |
   | Commit landed on the wrong local branch | Cherry-pick it to the right branch, then remove it from the wrong one |
   | Pushed commit that is wrong | `git revert` makes a new commit; no history rewrite |
   | Pushed to a branch others use | Revert. A force-push here needs your explicit yes and the branch owner's knowledge |
   | Accidental pull or merge, not pushed | `git merge --abort` if in progress; otherwise reset to the pre-merge commit found in the reflog, after the rescue point exists |
   | File tracked that should be ignored | `git rm --cached <file>`, add it to `.gitignore`, commit. The file stays on disk |
   | Secret committed | **Rotate the secret first.** Removing it from history does not un-leak it |
   | Several failed uncommitted experiments | Go back to the last commit, after saving anything worth keeping |

4. **Explain before running**: what the command changes, what cannot be undone, and what the rescue point protects. Then wait for the user's yes on anything that rewrites history, force-pushes or discards work.
5. **Run it, then verify** with `git status` and `git log`, and confirm the files the user cares about still have their content.
6. **Clean up** the rescue branch only when the user says the result is right.
7. **Close the hole**: a `.gitignore` line, a guard hook, or a note in the project rules.
8. Anything that would go to a remote is printed for the user to run, never run by you.

## Examples

- **An agent's working folder was committed by mistake.** Not pushed: `git rm -r --cached <folder>`, add it to `.gitignore`, amend. Pushed: the same, as a new commit. The folder stays on disk both ways.
- **Several experiments failed, nothing was committed.** Going back is cheap but destructive: save the one useful file elsewhere, list what will be discarded, get the yes, then restore the tree to the last commit.

## Anti-patterns

- `git checkout -- <file>` or `git reset --hard` as a "restore" on a file that was never committed. It overwrites the only copy.
- Force-pushing over a shared branch to hide a mistake.
- Deleting a leaked key from the file and calling it handled. Rotate it.
- Fixing first and explaining after.
- Patching forward on top of a broken state when going back one commit is cleaner.
