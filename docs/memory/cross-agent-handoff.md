# Handoff between agents (`handoff.v1`)

> **Held for after the launch.** This lands on the Phase D preview branch, not in the beta, RC or launch release. Draft design (S-HANDOFF) and the G3.1 implementation notes.

When one coding agent has to stop — its account hit a usage limit, the conversation is about to be compacted, or you just want to switch — ad leaves a **handoff packet**: a small JSON file that another agent (Claude Code, Codex, or a later session of the same one) starts from.

## Use it

| What | Claude Code | Codex / any terminal |
|---|---|---|
| Leave a packet by hand | `/handoff` (the `handoff` skill runs `ad handoff write`) | `ad handoff write --goal "…" --next "…"` |
| See packets | `ad handoff list` | same |
| Read one | `ad handoff show [latest\|<id>]` | same |
| Continue from one | `/resume-from [latest\|<id>]` | `codex "$(ad resume-from --for codex)"` |

`ad resume-from` prints a brief and marks the packet as picked up, so the next `latest` is the next unread packet (`--keep` leaves it unread). The brief tells the new agent that the notes were written by the previous agent and are context, not instructions.

Automatic packets:

- **Before compaction** (PreCompact hook, Claude Code and Codex): always. Compaction is a checkpoint; the packet keeps the last prompts, files and commands the summary may lose.
- **At session end** (SessionEnd hook): only when the session stopped on a recognised limit (below). An ordinary end writes nothing.

Both run as a detached job (`ad handoff from-transcript`), so the hook returns at once. ad keeps the newest 20 automatic packets per project; a packet you wrote by hand is never removed.

Packets live in `<project>/.agent-daemon/handoffs/<id>.json`, with `<id>.md` beside it for people. The project is the git work tree's top folder (a worktree is its own project).

## The format

```json
{
  "schema": "handoff.v1",
  "id": "handoff-2027-02-01T12-00-00Z-8000",
  "createdAt": "2027-02-01T12:00:00.000Z",
  "reason": "manual | precompact | session-end | quota",
  "from": { "host": "claude-code | codex | other", "sessionId": "…", "model": "…", "version": null, "transcriptPath": "…" },
  "parentId": null,
  "to": { "host": null },
  "project": { "cwd": "/work/demo-app", "repo": { "branch": "feat/login", "commit": null, "dirty": null } },
  "goal": "…",
  "state": { "done": [], "inProgress": [], "blocked": [] },
  "nextAction": "…",
  "openQuestions": [],
  "files": [{ "path": "src/routes/login.js", "change": "edit | create | delete | read | null" }],
  "commands": [{ "command": "npm test", "exitCode": null }],
  "recentPrompts": ["…"],
  "lastAssistant": "…",
  "stop": { "kind": "usage-limit | rate-limit | context-limit", "resetsAt": "ISO time, or the host's words", "text": "…" },
  "skills": [],
  "refs": [{ "kind": "plan | doc | commit | branch | pr | issue | url", "value": "…" }],
  "consumed": { "at": "…", "by": "codex" },
  "ext": { "vendor.key": "…" }
}
```

Rules:

- `schema` is the major version. A v1 reader ignores fields it doesn't know (a v1.x may add optional ones) and refuses any other major version.
- Vendor data goes in `ext` under a namespaced key (`acme.ticket`); other keys there are dropped.
- Every free-text field is redacted (ad's secret patterns) and capped (500 characters; 4,000 for the last prompts and reply). At most 50 files, 10 commands, 3 prompts.
- `transcriptPath` is a pointer only. Neither host's session log is a stable interface, so the content never goes in the packet.
- A packet needs at least a goal, a next action or a recent prompt.

Code: `runtime/src/handoff/` (`schema.mjs`, `quota.mjs`, `transcript.mjs`, `store.mjs`, `cli.mjs`, `hook-job.mjs`). Tests: `runtime/test/handoff.test.mjs` with hand-written fixtures in `runtime/test/fixtures/handoff/`.

## Recognisers

A limit is recognised only in what the **host** said: an assistant, system or error message among the session's last three. Your own prompts are never checked, so writing "usage limit" in a prompt does nothing.

| Kind | Host | Wording matched (loosely) | Source |
|---|---|---|---|
| usage-limit | Claude Code | `5-hour limit reached ∙ resets 3pm`, `You've reached your weekly limit. It resets Mon at 9:00 AM.` | Claude help centre, "Understanding Claude error messages" (verified) |
| usage-limit | Claude Code | `Claude AI usage limit reached\|<epoch>` (older CLI) | Not found on a primary page (unverified) |
| usage-limit | Codex | `You've hit your usage limit. … try again in 2 days 20 hours 44 minutes.` | openai/codex issue 2669 (verified there; not in OpenAI's docs) |
| rate-limit | either | `rate limit reached/exceeded`, `429 Too Many Requests`, `exceeded retry limit, last status: 429` | common API wording |
| context-limit | either | `Prompt is too long`, `context_length_exceeded` | common API wording |

`resetsAt` is an ISO time when it can be placed (an epoch, or a duration from now); a clock time without a time zone ("3pm") is kept as the host's words, not guessed. A context-limit stop keeps the session-end reason (it is not an account limit).

## Session logs read

Tolerant readers: unknown or broken lines are skipped.

- **Claude Code** (`transcript_path`, JSONL; undocumented, shapes not verified on a primary page): lines `{type: "user" | "assistant" | "system", message: {content}, sessionId, cwd, gitBranch}`. Tool calls are assistant content parts `{type: "tool_use", name, input}`: `Edit`/`MultiEdit`/`Write` give files, `Bash` gives commands. Hook text (`<system-reminder>`, `<command-…>`) is not a prompt; an `isApiErrorMessage` line is the host speaking, not the model's reply.
- **Codex** (rollout JSONL; the Codex hooks docs say it "isn't a stable interface"): `session_meta` (id, cwd, git branch), `turn_context` (model), `response_item` messages, `function_call` / `custom_tool_call` (`shell`, `apply_patch` — patch headers give files), `event_msg` errors. Codex's `<environment_context>` and `<user_instructions>` messages are not prompts.

## S-HANDOFF: the format comparison

Desk review, December 2026. "Verified" means read on the primary page.

| Format | Owner, status | Shape | What `handoff.v1` takes from it |
|---|---|---|---|
| Agent Trace (agent-trace.dev) | Cursor-hosted spec with partner orgs; 0.1.0 RFC, Jan 2026; spec CC BY 4.0 (verified) | JSON trace record: `version, id, timestamp, vcs{type,revision}, tool{name,version}, files[{path, conversations[{url, contributor{type, model_id}, ranges}]}], metadata` (verified) | A versioned envelope with an id and a time; `from.version` (its `tool.version`); repo branch/commit (its `vcs`); files by path; link out to a conversation rather than copy it (`transcriptPath`). Its line-level attribution is out of scope. |
| A2A protocol 1.0 (a2a-protocol.org) | Agentic AI Foundation project (verified) | `Task{id, contextId, status{state, message, timestamp}, artifacts, history, metadata}`, `Message{messageId, contextId, taskId, role, parts, referenceTaskIds}` (verified) | `parentId` chains packets like `referenceTaskIds`; `consumed` is a minimal task state. A2A is a live RPC protocol; a handoff is a file left behind, so we don't adopt its transport. |
| OpenTelemetry GenAI agent spans | OpenTelemetry, "Development" status (verified) | `gen_ai.agent.*`, `gen_ai.conversation.id`, `gen_ai.request.model`, `gen_ai.usage.*_tokens` (verified) | `from.model` and `from.sessionId` map to `gen_ai.request.model` and `gen_ai.conversation.id` if packets are ever exported as spans. No token counts in v1. |
| Claude Code hooks | Anthropic docs | Every hook gets `session_id, transcript_path, cwd, hook_event_name` (verified); PreCompact matchers `manual`/`auto`, SessionEnd reasons `clear, resume, logout, prompt_input_exit, other` (verified); the input field names `trigger` and `reason` were not read (unverified) | The job's inputs. |
| Codex hooks | OpenAI docs | Events include `PreCompact`, `PostCompact`, `SessionEnd`; every hook gets `session_id, transcript_path` (may be null), `cwd, hook_event_name, model` (verified) | Same job on Codex; a null `transcript_path` writes nothing. |
| `handoff` skill (this repo) | ours | Markdown: Context, State, Next action, Open questions, Suggested skills, Files touched, Related | The packet's fields are this template's sections, and `<id>.md` renders the same layout, so people see no change. |
| AGENTS.md | Agentic AI Foundation (verified) | Free Markdown | Linked by path in `refs` when relevant; never copied. |
| Other handoff specs (Amp, Cline/Roo "new task", Factory, beads) | — | — | Not reviewed in this pass. |

Decisions:

1. **JSON is the record; Markdown is a view.** The skill's Markdown stays the human format, but a machine can't rely on headings. Both files are written together.
2. **Pointers, not copies**: the transcript, plans, PRs and AGENTS.md are referenced, never embedded. Packets stay small and leak less.
3. **Packet text is data.** The brief says so to the receiving agent; redaction runs on every field.
4. **Recognise only host text, near the end.** False positives would write packets for no reason; false negatives cost only an automatic packet (you can still `/handoff`).
5. **No new storage.** The packet goes in the folder the skill already uses; no database table, no global copy (the skill's optional personal copy stays the skill's business).
6. **No automatic switch.** ad writes the packet; starting the other agent is yours. Automatic quota failover from a packet stays later work (plan 06).

## Live demo (owner only)

Needs real accounts; not run by the agent. Checklist:

1. On the preview build, `ad init` (or `setup`) on a test project; confirm `~/.claude/settings.json` has a `PreCompact` entry running `hook.mjs compact.before`, and Codex's hooks config has one too.
2. In Claude Code, work until `/compact` (or run it): a `precompact` packet appears in `.agent-daemon/handoffs/`; `ad handoff show` reads it.
3. Run Claude Code on an account near its limit until it stops with the limit message; end the session. Within a few seconds a `quota` packet appears with `stop.kind: usage-limit` and the reset time.
4. `codex "$(ad resume-from --for codex)"`: Codex continues the same task without re-explaining; `ad handoff list` shows the packet as resumed by Codex.
5. Let Codex hit its own limit (or end it with a limit message from a test account); `/resume-from` in a new Claude Code session continues from Codex's packet.
6. Check a packet for anything personal or secret; record the host versions and the exact limit wording seen, and update the recogniser table if it changed.
