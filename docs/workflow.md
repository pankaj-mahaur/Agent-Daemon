# Daily workflow

**As of v0.3 the daemon captures continuously — no end-of-session ritual required.** A `UserPromptSubmit` hook fires before every user turn, runs regex extractors over the user prompt + previous assistant turn, and appends matches to `.agent-daemon/learning-journal.jsonl`. The next session's `SessionStart` hook drains the journal into `activeContext.md` automatically. **Works in the VS Code Claude Code extension** (where `SessionEnd` hooks are unreliable).

You do nothing. Just talk to Claude normally. Corrections, conventions, decisions, gotchas, and explicit `"remember: X"` notes get captured.

---

## TL;DR

After `ad init --profile developer`, the continuous extractor is wired automatically. Verify it's working:

```sh
# After a session where you said something like "actually we use pnpm not npm",
# check the journal:
cat .agent-daemon/learning-journal.jsonl   # one JSON line per captured learning

# After the NEXT session start, drained entries land in:
cat .agent-daemon/memory/activeContext.md
cat .agent-daemon/sessions.jsonl           # audit ledger — one line per drain run
```

The on-demand commands still exist for edge cases:

```sh
# Set-and-forget watcher: digests Claude/Cursor/harness sessions (plus your own install's) and runs `ad schedule` jobs
# (or register it as a service: ad service install)
ad watch --verbose --force

# Manual one-shot digest of the most recent session (rescues end-of-session digest blocks)
cd /path/to/your/project
ad digest-latest --verbose
```

The end-of-session `<agent-daemon-digest>` block is still parsed when present (with a lenient parser as of v0.3 — accepts both `<agent-daemon-digest>` and `<agent-daemon:digest>`, JSON or YAML), but it is no longer the primary path.

---

## Setup (once per project)

```sh
cd /path/to/your/project
ad init --profile developer
```

That scaffolds:
- `.agent-daemon/memory/` — 7 markdown templates ready for the digest pipeline to fill
- `AD-INSTRUCTIONS.md` — the full operating manual, linked from `CLAUDE.md`
- `session-logs/` — local-only (gitignored) journal directory with a README
- Adds an `## agent-daemon` managed section to `CLAUDE.md`
- Merges hook entries into `~/.claude/settings.json`

All idempotent — safe to re-run.

## Bootstrap (once, after init)

In your first Claude Code session in the project, tell Claude:

> *"bootstrap the daemon memory using the bootstrap-daemon skill"*

Claude reads `package.json`, key folders, recent commits, and populates all 7 memory files with real project context (stack, conventions, in-flight work, gotchas). Cost ~$0.05–0.10 in tokens. One-time.

You can also skip bootstrap and let the digest pipeline fill memory organically across the next 3–5 sessions. Bootstrap just gives future sessions a rich starting point on day one.

## Session logs (`session-logs/`)

A local-only journal of each Claude Code session. Gitignored — never committed. Sits alongside `.agent-daemon/memory/` (which IS committed and contains durable distilled learnings).

Format: one file per session, named `YYYY-MM-DD_session-NN.md`. See `session-logs/README.md` (scaffolded by `ad init`) for the full template.

**Update triggers** — Claude responds to these phrases without any extra prompting:

- *"log tokens"* + paste `/cost` output → appends a timestamped token entry
- *"close session" / "end session" / "session khatam"* → fills the **End of session** block (closing time, outcome, deliverables, pending work, what next session must start with) **and** emits the agent-daemon digest block in the same response. Both happen automatically — no confirmation asked.
- *"new session"* → creates the next-numbered file and links the previous one

Why two log systems?
- `session-logs/*.md` — your **personal working journal**. Verbose. Token usage. Half-formed ideas.
- `.agent-daemon/memory/*.md` — **shared, distilled knowledge**. Committed. Lessons that survive across sessions.

---

## Option A — `ad watch` (autopilot)

Open a dedicated terminal window:

```sh
ad watch --verbose --force
```

Flags:

| Flag | Effect |
|---|---|
| `--verbose` | Log every file event (`+ add`, `~ change`) and every digest fire |
| `--force` | Bypass the triage threshold — digest every session, even short ones |
| `--once-on-existing` | Also digest transcripts that already exist when the watcher starts |
| `--fallback-to-llm` | Opt-in only: if no agent-emitted digest block is found, run authenticated LLM extraction |

The watcher:

1. Monitors `~/.claude/projects/**/*.jsonl` (Claude Code), `~/.cursor/sessions` (Cursor), `~/.codex/sessions/**/*.jsonl` (your own install) and `~/.agent-daemon/engine/sessions` (the harness: `ad` / `ad tui`, `ad chat`, `ad run`, `ad loop`; opt out with `"harnessSessions": false`)
2. Waits for a file to be "stable" — no writes for ~30 seconds, size unchanged across two 5-second polls
3. Reads the `cwd` field from inside the transcript so memory lands in the right project
4. Fires `ad digest` with the right transcript + cwd

Minimize the window. Daemon silently runs in the background. Check progress with `ad status` or by tailing `.agent-daemon/sessions.jsonl`.

**Stop with Ctrl+C.**

### Known issue on Windows

On some Windows configurations, `chokidar` (the underlying file-watch library) misses new-file events even in polling mode. If `ad watch` runs but never logs `+ add` lines:

- Confirm new transcripts ARE being created in `~/.claude/projects/<encoded>/` (check `LastWriteTime`)
- If yes — fall back to **Option B** (`ad digest-latest`) for that session, then file a bug

Polling can also be forced on with `AGENT_DAEMON_WATCH_POLL=1`.

---

## Option B — `ad digest-latest` (one-shot)

After a session ends:

```sh
cd /path/to/your/project
ad digest-latest --verbose
```

This:

1. Encodes your current directory the way Claude Code does (e.g. `D:\projects\my-app` → `d--projects-my-app`)
2. Finds the newest `.jsonl` under `~/.claude/projects/<encoded>/`
3. Forces digest on it (bypasses triage — short test sessions still get captured)
4. Writes learnings to `.agent-daemon/memory/` + SQLite + `sessions.jsonl`

**Idempotent:** running `digest-latest` twice on the same transcript is harmless. The episodic SQLite store dedupes.

### Flags

| Flag | Effect |
|---|---|
| `--verbose` | Print extract / classify / apply steps |
| `--cwd <path>` | Digest the latest transcript for a *different* project |
| `--dry-run` | Preview without writing |
| `--fallback-to-llm` | Optional authenticated LLM extraction if no agent block found; not installed in default hooks |
| `--llm <claude, ad or auto>` | Which engine the LLM fallback uses (also `AD_LLM_BACKEND`); `auto` tries `claude`, then ad's engine |

### Composable workflow

If you run `ad watch` AND occasionally `ad digest-latest`, the second run will detect "already digested" via SQLite and skip. **Safe to use both.**

---

## The ending protocol

Both commands need the agent to emit a `<agent-daemon-digest>` block in its final response. The block format lives in [`constitution/ending-protocol.md`](../constitution/ending-protocol.md) and is loaded into every Claude Code session via the `SessionStart` hook.

The agent **does not always remember** to emit it. To guarantee capture:

> Before the session ends, ask the agent: *"emit the agent-daemon digest block before ending"*

The agent will then write a JSON block like:

```
<agent-daemon-digest>
{
  "learnings": [
    {
      "type": "pattern",
      "text": "1–3 sentence lesson written for a future session",
      "evidence_quote": "exact quote from the user or codebase",
      "evidence_speaker": "user" | "agent",
      "scope": "project" | "global",
      "confidence": 0.0,
      "tags": ["keyword", ...]
    }
  ],
  "session_summary": "≤2 sentences: what the session accomplished"
}
</agent-daemon-digest>
```

The tags render as nothing in markdown — invisible to you, parseable by the daemon.

---

## Verifying it worked

```sh
# Per-session audit ledger (one line per digest run):
tail -n 5 .agent-daemon/sessions.jsonl | jq .

# Memory file growth over time:
git log --since="7 days ago" --oneline -- .agent-daemon/memory/

# Anything queued for your review (high-risk diffs):
ad status

# Token + cache stats (after a few real sessions):
ad doctor --tokens
```

### What a healthy `sessions.jsonl` line looks like

```json
{
  "ts": "2026-05-12T14:32:00.123Z",
  "session_id": "abc-...",
  "adapter": "claude-code",
  "duration_min": 23.4,
  "user_turns": 8,
  "assistant_turns": 11,
  "tool_calls": 17,
  "edits": 3,
  "triage": "above-threshold",
  "digested": true,
  "learnings_extracted": 4,
  "learnings_applied": 8,
  "learnings_queued": 1,
  "extract_source": "agent-emitted",
  "extract_cost_usd": 0
}
```

`digested: true` + `learnings_extracted >= 1` = the loop is working.

`digested: false` with `triage: "below threshold..."` = session was too short; if you want it captured anyway, run `ad digest-latest` (force is default-on) or re-run with `--force`.

---

## Reviewing high-risk learnings (`ad status`)

Low-confidence or large diffs land in `.agent-daemon/proposed/` instead of being auto-applied. Review them:

```sh
ad status        # list queued proposals
ad review        # interactive accept / reject
```

## Reviewing skill changes

Skill changes come from three places: `ad evolve <skill>`, `/evolve` in a session (it queues its result with `ad skill propose`), and the digest, which proposes a lesson for a skill it recognised. None of them changes a skill: each queues a proposal.

`ad review` shows a skill proposal as a diff against the SKILL.md your sessions load today (the project's `.claude/skills` copy, else `~/.claude/skills`, else the bundled one). Type `accept` to apply it:
- it becomes a new version in `~/.agent-daemon/skills/<name>/` (the first accept also keeps the version before it);
- it is written to the copy Claude Code loads (ad's engine follows it), and to every other agent ad's memory is installed in ([which folder each gets](https://github.com/pankaj-mahaur/agent-daemon-memory/blob/main/docs/hosts.md#skills-you-accepted)) (`ad skill publish`). OpenCode, VS Code and Cursor read Claude Code's folder, so they get it too;
- the proposal moves to `applied/`.

A rejected proposal moves to `rejected/`. When the skill changed since the proposal was made, review says so and asks before applying. A lesson that names no skill asks which skill it belongs to.

Accepting and `ad skill undo` need you at a real terminal: both refuse inside an agent's own shell and without a terminal, and there is no `--yes`.

```sh
ad skill history debug-triage      # every version, with where it came from
ad skill diff debug-triage         # the last change
ad skill undo debug-triage         # the previous version becomes current (as a new version)
```

`ad init` keeps a skill you accepted a change to, even after an upgrade ships a newer one: it says so, and `ad skill diff <name> --bundled` compares the two.

## Compacting project memory

`.agent-daemon/memory/activeContext.md` grows as digests append to it. SessionStart injects at most about 4 KB of memory, so `ad doctor` flags "Session context budget" when the file passes 4,100 bytes. When it does:

1. Copy the file to `.agent-daemon/archive/activeContext-<date>-pre-compact.md` (SessionStart never reads `archive/`).
2. Move each durable fact to where it belongs: engine behaviour to the `engine-upgrade` skill, terminal-UI facts to `ad-tui-dev`, test lessons to [testing.md](testing.md) ("Pitfalls met in practice"), user-facing errors to [troubleshooting.md](troubleshooting.md). Drop what the CHANGELOG or git history already records, and duplicates.
3. Rewrite the file, aiming for 3,200 bytes or less, with these sections: `## Now` (the current state and work), `## Open issues`, `## Rules` (how to work in this repo), `## Pointers` (which skill or doc holds what), and `## Inbox` (where new digests land).
4. Run `ad doctor`: the row turns ✓.

If the file grows past the budget again, SessionStart still injects `## Now`, `## Open issues` and `## Rules` first, then the newest lines from the end of the file, so new knowledge isn't cut. Without a global QMD setup, the project's own memory goes before the global `~/.agent-daemon/user.md`.

---

## Multi-project workflow

`ad watch` watches **all** Claude Code transcripts. It detects each transcript's project via the `cwd` field inside the JSONL, so memory always lands in the right project's `.agent-daemon/memory/`.

For `ad digest-latest`, run it from each project's root.

**Harness sessions:** `ad digest-latest` only searches `~/.claude/projects`, so it never finds `ad` / `ad tui`, `ad chat` or `ad run` sessions. Those are digested by the harness's SessionEnd hook or by `ad watch`. Manual fallback: `ad digest --transcript ~/.agent-daemon/codex-home/sessions/<…>/rollout-*.jsonl --cwd <project>`.

---

## When ad runs the agent (`ad`)

The same memory works when ad runs the agent itself, in the terminal UI (`ad`, see [tui.md](tui.md)):

- **Capture is the same.** The harness runs the same prompt hooks, so corrections and `"remember: X"` notes go into the learning journal, and a "Learned:" row shows them after the turn. They are saved to memory when ad next starts.
- **`/remember <text>`** saves a note straight to the project's memory; **`/memory`** searches it, lists recent learnings, and forgets one by `#id`.
- **`/private`** wraps your prompts in `<private>` until you turn it off, so nothing in them is learned.
- **`/proposals`** lists queued skill changes; review them with `/ad review`.
- **Digest:** the harness's SessionEnd hook starts a digest in the background; `ad watch` also picks up harness transcripts.

---

## Decision matrix — which command to use when

| Situation | Use |
|---|---|
| Daily work, leave terminal running | `ad watch --verbose --force` |
| One important session you want captured **now** | `ad digest-latest --verbose` |
| Watch missed a session (Windows quirk) | `ad digest-latest` |
| Verifying daemon end-to-end after install | `ad digest-latest --dry-run --verbose` |
| Multiple projects open in parallel | `ad watch` (handles all) |
| Want to see the LLM fallback path | `ad digest --transcript <path> --cwd <path> --fallback-to-llm --force --verbose` |

---

## See also

- [Architecture](./architecture.md) — how the digest pipeline works internally
- [Troubleshooting](./troubleshooting.md) — common failures and fixes
- [Installation](./installation-guide.md) — first-time setup
- [Terminal UI](./tui.md) and [agent harness](./harness.md) — when ad runs the agent itself
- [Manual test checklist](./manual-test.md) — end-to-end checklist (Claude Code mode + harness + terminal UI)
