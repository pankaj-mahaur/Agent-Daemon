# /handoff — leave a handoff packet for the next agent

Write a `handoff.v1` packet so another agent (Codex, Claude Code, or a later session) can continue. Guide: `docs/memory/cross-agent-handoff.md`; the `handoff` skill has the rest.

## Arguments
`$ARGUMENTS`: optional — what the next session will focus on.

## Protocol
Follow the `handoff` skill: decide the goal, state, next action, open questions, files and skills from this conversation (tailored to `$ARGUMENTS`), then run `ad handoff write` with them and tell the user the packet id and how to continue (`/resume-from`, or `codex "$(ad resume-from --for codex)"`).
