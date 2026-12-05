# S-ELICIT and S-MRTR spikes (Phase D, H4a–e)

Spikes behind H4a–e Protocol breadth in the MCP platform plan (spike table in `06-RISKS-SPIKES-LATER.md` §1; C-ELICIT in §2). Checked 5 Dec 2026. The MCP server code is not changed here; this folder is a mock server, a host runner and this report.

| File | What it does |
|---|---|
| `mock-mcp-server.mjs` | Minimal stdio MCP server, one tool `confirm_note`. On a call it sends `elicitation/create` (form mode) and returns the answer it got. Logs every message. |
| `run-claude.mjs` | The real `claude -p` against the S-HOOKS mock Messages API (`../s-hooks/mock-anthropic.mjs`, fake key, loopback) plus the mock server, in a throwaway HOME. Four scenarios: default, `bypassPermissions`, an `Elicitation` hook that only observes, and one that accepts. |
| `answer-hook.mjs` | The `Elicitation` hook used by the hook scenarios. |
| `results-claude-code.json` | The run recorded below (Linux, Claude Code 2.1.337). |

```bash
TMPDIR=/some/dir/outside/your/profile node tools/spikes/mcp-protocol/run-claude.mjs --json out.json
```

The runner sets `ENABLE_TOOL_SEARCH=false` so the MCP tool is offered up front and the mock model can call it.

## Result on Claude Code (VERIFIED, live run)

| Scenario | Client capability | Reply to `elicitation/create` | Form reached the model? |
|---|---|---|---|
| `-p`, default mode | `elicitation: {form, url}`, protocol `2025-11-25` | `{"action":"cancel"}` | No |
| `-p`, `bypassPermissions` | same | `{"action":"cancel"}` | No |
| `-p`, observing `Elicitation` hook | same | `{"action":"cancel"}` | No |
| `-p`, `Elicitation` hook returning accept | same | `{"action":"accept","content":{"save":true}}` | No |

What this shows:

- The model never sees the form and is never asked to fill it. With no person present, the host cancels on its own, even with permissions bypassed.
- The only programmatic answer is a user-configured `Elicitation` hook. That is the user's own config, not the model. A hook could still be written to say yes to everything, so an accept is "human or human-configured", not proof that a person looked.
- Gap: the hook's own log file stayed empty in all hook runs, even though the accept clearly came from the hook. Not explained; it does not change the result.

## Per-host table

| Host | Elicitation shown to | Headless / auto-approve | Programmatic answer | Status |
|---|---|---|---|---|
| Claude Code | Person, as a dialog in interactive sessions ([MCP docs](https://code.claude.com/docs/en/mcp)) | `-p` cancels, also under `bypassPermissions` | `Elicitation` hook (`action`, `content`) ([hooks docs](https://code.claude.com/docs/en/hooks)) | VERIFIED (live run + docs) |
| VS Code (Copilot) | Person, host-rendered form or URL during an active turn | Cancelled in Autopilot; declined with no active turn | None documented | VERIFIED, docs ([VS Code MCP guide](https://code.visualstudio.com/api/extension-guides/ai/mcp)); not run live |
| Cursor | Lists Elicitation as supported | Behaviour in auto-review and cloud agents not documented | None documented | UNVERIFIED: the Cursor MCP docs URL now redirects to a page under another product name |
| Codex CLI | Official MCP docs do not mention elicitation | `codex exec`: reports of auto-cancel / an auto-decline policy flag (issue #24135, mirrors) | None found | UNVERIFIED; needs a live run with the S-HOOKS Codex runner |

No host documents letting the model answer an elicitation. On no host could we find the model answering one.

## Spec eras (S-MRTR)

| Claim | Status |
|---|---|
| The current revision is `2026-07-28`; `2025-11-25` and earlier are "handshake-based" ([versioning](https://modelcontextprotocol.io/specification/versioning)) | VERIFIED |
| `2026-07-28` is stateless: the version travels per request in `_meta` (and the `MCP-Protocol-Version` header on HTTP), with `server/discover` instead of `initialize` | VERIFIED (same page) |
| Deprecated features stay at least 12 months | VERIFIED (same page) |
| MRTR is SEP-2322, final, in `2026-07-28`: a server answers with an input-required result (`inputRequests` and/or `requestState`); the client retries with `inputResponses`, echoes `requestState`, under a new id; the server treats `requestState` as untrusted | UNVERIFIED (search snippets; full page not read) |
| Server-to-client `elicitation/create` deprecated under MRTR; sampling and roots deprecated in `2026-07-28` (VS Code guide says the latter) | UNVERIFIED for the spec; VS Code wording VERIFIED |
| Claude Code negotiates `2025-11-25` by default here; docs say the v2 runtime adds `2026-07-28` (`MCP_PROTOCOL_NEGOTIATION=auto|legacy`) | VERIFIED (live `initialize`; docs) |
| No host page names MRTR; no host verified to send `inputResponses` | VERIFIED (absence on pages read) |
| `structuredContent`/`outputSchema` from `2025-06-18`; resource subscribe and `progressToken` from `2024-11-05`; `completion/complete` from `2025-03-26`; Tasks experimental in `2025-11-25` | UNVERIFIED (from memory, not re-read) |
| Claude Code: Tasks (with `input_required`) since 2.1.304, progress shown; `-p` gets no MCP tasks | VERIFIED (docs) |
| VS Code: resources only for MCP Apps; completions and resource updates only in the deprecated local harness | VERIFIED (docs) |

## Go / fallback per H4 part

| Part | Call | Notes |
|---|---|---|
| H4a `structuredContent` + resources | **Go** | Always send text content alongside `structuredContent`. Resources are an extra, never the only path: VS Code reads them only for MCP Apps. |
| H4b completions | **Fallback-first** | No main host shows argument completion in its agent flow (VS Code: deprecated harness only; others not found). Ship behind a capability check; tools and CLI stay the path. |
| H4c subscriptions | **Fallback** | No host verified to act on `notifications/resources/updated`. Park until one is. |
| H4d MRTR elicitation + in-host accept (C-ELICIT) | **Go on Claude Code (legacy-era `elicitation/create`); fallback elsewhere** | Claude Code is proven: model never answers, headless cancels, only a user hook can accept. Treat accept as human-or-user-configured and keep it on the allow-list for mutations. VS Code is a candidate (docs say human-only) pending a live run. Codex and Cursor: no in-host accept; keep the `ad review`-style path. Build MRTR (`2026-07-28`) only after the spec page is read and one host sends `inputResponses`. |
| H4e progress and Tasks | **Go for progress; Tasks fallback** | Progress is harmless where ignored. Tasks: Claude Code supports them but not in `-p`; keep a synchronous result path. |

## Open items

- Live runs on Codex (`codex exec`, S-HOOKS runner) and VS Code; Cursor needs a person.
- Read the full `2026-07-28` changelog, MRTR pattern and deprecated-features pages and flip the UNVERIFIED spec rows.
- Interactive Claude Code dialog (needs a person at the terminal).
