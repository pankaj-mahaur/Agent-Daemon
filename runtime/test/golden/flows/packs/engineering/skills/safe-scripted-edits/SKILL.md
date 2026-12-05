---
name: safe-scripted-edits
description: "Use before changing files by script (bulk replace, codemod), before restoring a file from git, and when resolving a merge conflict: snapshot first, dry run, atomic write, assert, read the diff."
---
# Safe scripted edits: change files mechanically without losing one

The same accidents recur: a script empties a file before its write fails, a "restore" from git replaces live work with an old stub, a heredoc writes NUL bytes, a conflict is resolved by taking one whole side. Each fix is mechanical. This is the list.

## When to use

- Any edit made by a script or shell command rather than an editor tool: bulk replace, rename sweep, generated patch, codemod.
- Before restoring, resetting or checking out a file.
- When resolving a merge conflict in a file that both sides changed for good reasons.

For one or two hand edits, use the editor tools and skip this.

## Procedure

**Before**
1. **Snapshot first.** Copy every file the script will touch, and every untracked file and folder near it, to a scratch folder outside the repository. An untracked or never-committed file has no other copy anywhere.
2. **Know what git holds before trusting it as a backup.** Read the size and date of the last committed version. In a repo with a stale last commit, "the committed version" may be months old.
3. **Dry run.** Print what would change: the files and the match count per file. Require the count you expect: one where you expected one, zero where you expected zero.

**Writing**
4. **Write file content with the editor tools, not through a shell heredoc.** In a heredoc, backslashes are halved and an escape like `\x00` becomes a real NUL byte, which then hides the file from grep and from `git diff`.
5. **Never truncate and then write.** Opening a file for writing empties it at once; if the next line throws, the file stays empty. Build the new content in memory, **encode it first**, write it to a temporary file, then rename it over the original.
6. **In a replace, pass a function as the replacement**, so `$` sequences in the new text are not read as patterns. Require exactly one match unless you mean all.
7. **Write control and invisible characters as explicit escapes**, and check afterwards that the escape is still an escape and was not turned into the raw character.
8. **Assert before writing**, in the positive form: "the anchor I am about to replace is present once", not "the bad text is absent".

**After**
9. **Assert the result**: the file size is in the expected range and a structural count still holds (balanced tags, number of exports, number of rows).
10. **Read the diff and its stat** before anything is committed. A stat showing a file with hundreds of deleted lines and no insertions is the accident, caught.
11. **Staging one file by name does not empty the index.** Before the first of several per-file commits, read the staged column of `git status --short`; then check each commit with `git show --stat`.

**Restoring**
12. **`git checkout -- <file>` and `git reset --hard` are destructive writes, not repairs.** They put the last commit's version over the working tree. If the real content was never committed, they destroy it a second time. Restore from your snapshot or from another real copy (an editor's local history, a search index, a build output), and only then consider git.

**Conflicts**
13. **Resolve per region, not per file.** Taking one whole side throws away the other side's good changes. Read each conflict block; if the shared branch already carries the same fix, take that side for that block.
14. **A tool that was left out on purpose stays out.** Running it through a one-off runner to "just fix formatting" undoes a deliberate choice and rewrites files the project did not want touched.

## Examples

- **A status file written by a script.** The script opens the file for writing, builds a string, and crashes on an encoding error: the file is now 0 bytes. With step 5 the string is encoded first, written to `file.tmp` and renamed; a crash leaves the original intact.
- **"Just check the file out again."** The emptied file was last committed two months ago as a stub. Checking it out replaces today's 12 KB of work with 600 bytes. Step 2 would have shown the size; step 1 would have had the copy.

## Anti-patterns

- A bulk replace run for the first time on the real files.
- "It is in git" said about a file nobody has checked is in git.
- Counting on a substring check that the edit itself, or a comment, satisfies.
- Fixing a broken scripted edit with a second scripted edit, without restoring first.
- Resolving a conflict by choosing a side because the file was long.
