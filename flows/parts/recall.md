### Recall (you, no agent; when the memory plugin is installed)

Call `memory_search` on the task and `memory_files` on the likely files; include the user's accepted command rules and project-wide learnings. Say one line: "Applies here: N learnings, M rules", or "No reviewed learnings apply here yet." Corrections the user types during the run are saved for review:

```print
Saved for review. Once you accept them ({{pkg}} review), they apply next time.
```
