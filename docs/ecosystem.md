# Ecosystem interop

`agent-daemon` and [Hermes Agent](https://github.com/nousresearch/hermes-agent) (Nous Research) share much of the same vision: a self-improving AI agent with persistent memory, evolving skills, and a digest pipeline. They're built independently — different stacks, different ergonomics — but **the skill format is identical**, and we deliberately mirror Hermes's data model so skills + memory travel between the two.

This document explains what's shared, what differs, and how to use both side-by-side.

---

## What's shared

### 1. SKILL.md format — agentskills.io standard

Every skill in this repo follows the [agentskills.io specification](https://agentskills.io/specification): YAML frontmatter (`name`, `description`, optional `license` / `compatibility` / `metadata` / `allowed-tools`) followed by markdown body.

This is the same format Hermes uses, plus Claude Code, OpenClaw, OpenCode, VS Code Copilot agent skills, and Microsoft Agent Framework. **Our skills work in any of those tools without conversion.**

```yaml
---
name: debug-triage
description: Investigating a bug, unexpected behavior, empty data...
license: MIT
metadata:
  author: agent-daemon
  spec: agentskills.io
  version: "1.0"
---

# Debug a runtime issue without jumping to code first
...
```

### 2. SQLite + FTS5 schema (mirrored)

Our [runtime/src/memory/sqlite.mjs](https://github.com/pankaj-mahaur/agent-daemon-memory/blob/main/src/memory/sqlite.mjs) schema mirrors the Hermes pattern:

- `sessions` — one row per agent session
- `messages` — turn-by-turn events
- `tool_calls` — denormalized tool invocations for analytics
- `learnings` — distilled lessons (the actual memory)
- `skill_executions` — trace data for self-improvement
- `user_facts` — Honcho-style cross-project user profile
- `messages_fts` / `learnings_fts` — FTS5 virtual tables for full-text recall
- `skill_variants` — GEPA evolution candidates (our addition)
- `proposals` — queued review items (our addition)

The schema is idempotent (`CREATE TABLE IF NOT EXISTS` everywhere), uses WAL journal mode, has a `schema_version` table for future migrations.

### 3. Self-evolution via GEPA

Both projects use GEPA (Genetic-Pareto prompt evolution; [*GEPA: Reflective Prompt Evolution Can Outperform Reinforcement Learning*](https://arxiv.org/abs/2507.19457), Agrawal et al., ICLR 2026 oral) for skill self-improvement. Our implementation in [runtime/src/digest/gepa/](../runtime/src/digest/gepa/) ports the algorithm to Node + headless `claude` or ad's engine calls (`--llm`), while Hermes's [hermes-agent-self-evolution](https://github.com/NousResearch/hermes-agent-self-evolution) runs it in Python with DSPy.

The five stages — sample → reflect → generate → evaluate → Pareto-select — are identical. Either implementation can produce candidates against either skill library because the input format (SKILL.md) is the same.

---

## What differs

| Dimension | Hermes Agent | agent-daemon |
|---|---|---|
| **Agent loop** | Owns it (Hermes IS the agent) | Layers on Claude Code / Cursor, and since v2 runs agents itself (`ad`: the terminal UI, `ad chat`, `ad run`, `ad loop`) |
| **Trigger** | Internal task lifecycle | Claude Code hooks (`SessionStart` / `SessionEnd` / `PreCompact`), the same hooks inside ad's harness, + cross-agent fswatch (`ad watch`) |
| **Stack** | Python | Node ESM, few dependencies (incl. the pinned `@openai/codex` engine) |
| **Distillation engine** | OpenAI-compatible API (Anthropic / Gemini / OpenRouter / TokenMix) | Headless `claude` CLI or ad's engine (`--llm`) |
| **Constitution** | Personalities (soft, configurable) | Hard cardinal rules (12 in [constitution/core.md](../constitution/core.md)) |
| **Skill content** | Mostly assistant tasks (messaging, search, automation) | Software engineering disciplines (debug-triage, audit-runner, db-migrations, …) |
| **Distribution** | Self-hosted always-on agent | Skills + runtime for your existing agent, plus an optional local harness |

Different products, complementary use cases. Most users will pick one based on whether they want **a new agent** (Hermes) or **a layer on their existing agent** (agent-daemon).

---

## Using both side-by-side

### Skills travel automatically

Drop our `skills/` directory into Hermes's `~/.hermes/skills/` (or vice versa). Both runtimes read SKILL.md as agentskills.io intends. No conversion script needed.

```bash
# Pull our skills into Hermes
cp -r skills/* ~/.hermes/skills/

# Or run Hermes's skill importer
hermes import-skills ./skills/
```

### Memory does NOT travel automatically

We use the same schema *shape* but the `*.db` files are independent — different column-default bytes, different paths, different evolution. Don't copy `episodic.db` between the two; the FTS5 tokens may differ, the schema_version trail will diverge.

There's no export/import between the two stores today.

### Hooks vs lifecycle

If you run **both** Hermes (as your background agent) and Claude Code with `agent-daemon` hooks (as your IDE assistant), they coexist cleanly — they read each other's transcripts but write to separate `learnings` rows in their respective DBs. The `agent_type` column distinguishes provenance.

### Constitution: ours, not Hermes's

Hermes's "personalities" are configurable per-user prompts. Our [constitution/core.md](../constitution/core.md) is a **hard floor** — 12 rules treated as immutable, with cardinal rules 5-8 (`--no-verify`, push-without-OK, security-widening, destructive-ops) un-overridable even by project config.

If you want our constitution active in Hermes too, copy the `constitution/` content into a Hermes personality file. The text is portable; the enforcement model differs (Hermes treats it as soft preference; agent-daemon treats it as hard).

---

## When to choose which

**Use Hermes if:**
- You want a 24/7 always-on agent reachable via Telegram / Discord / Slack / Email / CLI
- You're OK with Hermes owning the agent loop end-to-end
- You want OpenAI-compatible model flexibility (mix Claude / GPT / Gemini per task)
- You're writing tasks broader than coding (research, scheduling, comms, automation)

**Use agent-daemon if:**
- You're primarily coding in Claude Code or Cursor, or want a local agent with memory (the `ad` terminal UI, `ad loop`, `ad schedule`)
- You want hard guardrails (the constitution)
- You want skills + memory specifically for software engineering disciplines
- You want to keep using your existing agent — agent-daemon is a layer first; the harness is optional

**Use both if:**
- You want background-agent capability AND IDE-augmentation
- You're willing to maintain two memory stores (they don't sync)
- You want to publish your evolved skills to both ecosystems

---

---

## obra/superpowers interop

[obra/superpowers](https://github.com/obra/superpowers) is a markdown-only agentic skills framework with 179K+ stars. Pure harness piggyback — no API key, no DB.

**What we borrow:**
- SKILL.md format spec (kebab-case name, "Use when..." description ≤500 chars, frontmatter ≤1024 chars). Our lint script (`npm run lint:skills`) validates against this.
- 14 methodology skills shipped as our default seeds (TDD, brainstorming, code review, etc.) — MIT-licensed, attributed in each file.
- Multi-host distribution pattern: thin manifests per platform (`.claude-plugin/`, `.cursor-plugin/`, etc.) all pointing at the same markdown.

**Our wedge:** superpowers skills are frozen. Ours evolve via GEPA + Pareto selection from real execution data.

---

## claude-mem interop

[claude-mem](https://github.com/thedotmack/claude-mem) is a memory layer with 72K+ stars. SQLite + ChromaDB, worker daemon on port 37777, 5 lifecycle hooks.

**What we borrow:**
- `pending_messages` queue pattern: when SQLite writes fail (DB locked, etc.), queue to a JSON file for retry on next digest run. Adopted in our `apply.mjs`.
- Token-cost visibility: our `doctor --tokens` command mirrors their cost-per-session reporting.

**Path conventions:** claude-mem uses `~/.claude-mem/`. We use `~/.agent-daemon/`. Parallel but separate — no conflicts.

**What we skip:** ChromaDB (sqlite-vec/FTS5 is sufficient for our retrieval needs), their Agent SDK dependency (risks surprise billing per issue #733).

---

## QMD integration

[QMD](https://github.com/tobilu/qmd) is a local BM25 + vector + LLM rerank search engine for markdown. Available as both CLI and MCP server.

**How we use it:**
- As of v0.5, QMD is the preferred retrieval path for agent memory. When QMD is detected (via MCP config), `session-start` injects a one-line pointer (`mcp__qmd__search`) instead of bulk-loading memory files (~10x token reduction).
- The `PreToolUse` hook in `hooks/pre-tool-use-qmd-redirect.json` intercepts direct Read/Grep on memory directories and redirects to QMD.
- Constitution `core.md` instructs the agent: "For memory recall, call `mcp__qmd__search <query>`."

**Install:** `npm install -g @tobilu/qmd`, then add to Claude Code MCP config.

---

## Repomix integration

[Repomix](https://github.com/yamadashy/repomix) compresses entire codebases into a single context-friendly output (~70% token reduction).

**How we use it:**
- Constitution `core.md` instructs: "For codebase exploration, use `mcp__repomix__pack` (compresses ~70%)."
- The agent uses Repomix instead of bulk Read/Grep when it needs broad codebase context.

**Install:** available as a Claude Code plugin (`repomix-explorer`, `repomix-commands`).

---

## Sources

- [Hermes Agent — Nous Research](https://github.com/nousresearch/hermes-agent)
- [Hermes self-evolution (GEPA + DSPy)](https://github.com/NousResearch/hermes-agent-self-evolution)
- [agentskills.io specification](https://agentskills.io/specification)
- [obra/superpowers](https://github.com/obra/superpowers) — agentic skills framework
- [claude-mem](https://github.com/thedotmack/claude-mem) — AI memory layer
- [QMD](https://github.com/tobilu/qmd) — markdown search engine
- [Repomix](https://github.com/yamadashy/repomix) — codebase compression
