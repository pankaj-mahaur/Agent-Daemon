---
name: "flow-next"
description: "Use only when the user explicitly asks which workflow or preset fits a task (build, iterate, critique, parallel), or what step comes next in define, plan, build, verify, review, ship. (beta, untested on GitHub Copilot)"
agent: "agent"
---
> Beta, untested on GitHub Copilot: no run in a real GitHub Copilot has checked this yet.

# /flow-next

Pick the preset that fits, in one or two lines, and the command to type:

- one change, plan first: `/flow-build <task>`
- loop until the checks pass: `/flow-iterate <task>`
- a second opinion on a diff, branch or PR: `/flow-critique`
- independent parts in parallel: `/flow-parallel <task>`
- a plan only: `/flow-plan <task>`

The lifecycle: define, plan, build, verify, review, ship. Name the step the user is at and the one after it. Start nothing yourself: the user types the preset.
