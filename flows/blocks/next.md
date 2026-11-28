---
name: next
description: "Use only when the user explicitly asks which workflow or preset fits a task (build, iterate, critique, parallel), or what step comes next in define, plan, build, verify, review, ship."
invocation: model
---
# /{{f}}:next

Pick the preset that fits, in one or two lines, and the command to type:

- one change, plan first: `/{{f}}:build <task>`
- loop until the checks pass: `/{{f}}:iterate <task>`
- a second opinion on a diff, branch or PR: `/{{f}}:critique`
- independent parts in parallel: `/{{f}}:parallel <task>`
- a plan only: `/{{f}}:plan <task>`

The lifecycle: define, plan, build, verify, review, ship. Name the step the user is at and the one after it. Start nothing yourself: the user types the preset.
