> Beta, untested on Cursor: no run in a real Cursor has checked this yet.

# /flow-undo

Run id: (the text the user typed after the command) (none: list the undo points with their age and stop)

Refuse while the run is running. Before Apply there is nothing to undo in the user's tree; offer to drop the workspace instead. After Apply, restore each file Apply wrote to its version from the undo point, only where the file still holds exactly what Apply wrote (remove a file Apply created); leave anything changed since and list it. Each restore is checked right before the write.
