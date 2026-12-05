# Harness design: ad's own engine

Since v2, agent-daemon runs agents itself. This page explains how and why: the engine boundary, isolation from your own install, the safety model, and how memory, hooks and skills get into every run. For using the commands, read [harness.md](harness.md). For the terminal UI on top, read [tui-architecture.md](tui-architecture.md).

## The shape

```
ad (tui) · ad chat · ad run · ad loop · ad schedule · ad web · ad acp   ← ad's front ends
  └─ agent-daemon core: memory · skills · learning · teams · loops · scheduler
       ├─ auth broker      ad auth …  (ChatGPT login, OpenAI / OpenRouter keys)
       ├─ engine API       runtime/src/engine/index.mjs      ← the only thing core talks to
       │    └─ adapter    runtime/src/engine/codex/*        ← the only thing that knows the engine's protocol
       └─ harness home     ~/.agent-daemon/engine           (engine home: config.toml, hooks.json,
                            AGENTS.md, sessions) — never your ~/.codex
```

ad drives a pinned app-server over JSON-RPC on stdio. The engine owns the agent loop, the model calls, the sandbox and the ChatGPT login; ad owns everything around it.

Code outside `runtime/src/engine/` reaches the engine only through the façade's named capabilities (`threads`, `turns`, `review`, `guardian`, `terminals`, `config`, `models`, `skills`, `files`, `mcp`, `usage`, `modes`, `sandbox` on the engine object, plus the `engineHome`, `engineEvents`, `engineHooks`, `engineVersion`, `engineDoctor` and `engineDebugUi` helpers); the raw server is a private field. Features built on the engine's experimental API (plan mode, `/stop`) are gated on the protocol snapshot (`featureFlags`): when the pinned protocol lacks their methods they turn themselves off with a notice instead of failing mid-use. Errors carry codes (`ENGINE_*`, `HOME_*`, `FEATURE_UNAVAILABLE`, `TEST_DOOR`, or the engine's numeric JSON-RPC code) and the façade owns the words the user reads.

## Hard rules

- **Never fork the engine.** Drive the pinned binary over its app-server protocol, stable surface only, with one exception: `ad tui` opts into the engine's experimental API for an allowlist (`EXPERIMENTAL_ALLOWLIST` in `runtime/src/engine/codex/surface.mjs`: the engine's collaboration modes for plan mode, and cleaning background terminals for `/stop`), and opts out of every other experimental notification. Every other front end stays stable-only.
- **Never reuse Claude or Google subscription logins.** Their terms forbid it and it has been enforced. ChatGPT uses the engine's own login; other models go through API keys or OpenRouter. `ad agy` only hands a prompt to the user's own Antigravity CLI (opt-in).
- **Minimal dependencies.** The engine is a pinned binary (`@openai/codex` in `runtime/package.json`); ad's own code stays Node built-ins plus a handful of packages.

## Isolation

The user's own install (a global install, `~/.codex`, its daemon) must never be affected.

- ad's engine runs with its own home at `~/.agent-daemon/engine` (`AD_ENGINE_DIR` overrides it). `runtime/src/engine/codex/home.mjs` refuses `~/.codex`, a `CODEX_HOME` set by the user's shell, and network (UNC) paths, however the path is spelled.
- The engine never sees your `CODEX_HOME`, `CODEX_API_KEY` and similar variables.
- Only the pinned binary is used, never an install on PATH.
- Credentials stay in the harness home (`cli_auth_credentials_store = "file"`), so ad's login never collides with the user's own.

**Start-up isolation (3.0.2).** The engine also reads every `<dir>/.codex/` from a working folder's project root down to the folder, as a project layer. When one of those is the user's own `~/.codex/`, its skills load even while the layer is disabled (untrusted), and its settings load once it is trusted (spike S-HOME: `runtime/src/engine/codex/home.mjs` has the rules it found). So:

- **Launch folder.** The engine process starts in an empty folder outside every project: `~/.agent-daemon/launch`, or on POSIX a fresh `mkdtemp` folder if that one is inside a repository. When every candidate is inside a repository (a Windows profile that is a git repo), it starts with `-c project_root_markers=[]`. Every thread then passes the real markers back (`#threadConfig` in `engine/index.mjs`).
- **Refuse only when something would load.** `homeLayerRisk()` walks the path as given, as the engine does (no link resolution), and reports `skills` (a `SKILL.md` under `skills/`, up to 6 folders deep, links followed, the bundled `.system` folder left out) or `settings` (a non-empty `config.toml` in a trusted layer). The façade checks the folder each thread will actually run in: the explicit one, else the stored one from `thread/read` for a resume or a fork. It throws `HOME_FOLDER_REFUSED`, and each front end turns that into guidance: the TUI launcher, `/cd`, the CLI's 3.0.x note.
- **Overrides:** `--allow-home-folder` (on `ad chat`, `run`, `loop` and `schedule add`), `AD_ALLOW_HOME_FOLDER=1`, the TUI launcher's **Open home anyway**, and the pref `allowHomeFolder: true`. 3.0 schedules in such a folder are marked `grandfathered` once and keep running.
- **Trust is never the mechanism.** ad never writes `untrusted`, because that has side effects on approvals and the sandbox. At start it deletes each `trusted` entry for a folder that holds the user's own `~/.codex/`, in any spelling, using JSON-quoted key paths. If a delete leaves a key behind, it replaces the table with `expectedVersion`.
- **Still allowed:** `~/.agents/skills` (the shared cross-agent folder) and a project's own `AGENTS.md`.

**No calls home.** In each engine folder ad sets `analytics.enabled = false`, `feedback.enabled = false`, `otel.exporter = "none"` and `otel.metrics_exporter = "none"` (`ENGINE_PRIVACY` in `runtime/src/harness/setup.mjs`), and keeps a value you set yourself. A real-engine test runs a turn through a recording proxy and checks that no host but the model provider is reached. See [privacy.md](privacy.md).

**Windows note.** The engine's environment is otherwise the user's, with one exception: on Windows, every PATH entry with a `WindowsApps` segment is left out, at every engine spawn (`withoutStoreAliases()` in `runtime/src/engine/codex/app-server.mjs`). That covers the per-user app-alias folder (`…\Microsoft\WindowsApps`) and the Store package folders (`C:\Program Files\WindowsApps\Microsoft.PowerShell_…`, which PowerShell 7 puts first on its children's PATH). The engine runs commands in the first `pwsh` on PATH, and the Windows sandbox can't start a Store (MSIX) app, so with those entries every sandboxed command failed. Without them the engine uses an MSI-installed PowerShell 7 or Windows PowerShell 5.1, inside the sandbox. Store app aliases (`winget`, the `python` stub) are not on the agent's PATH either.

## Safety model

| Run | Sandbox | Approvals | Network |
|---|---|---|---|
| `ad tui`, `ad chat`, `ad web`, `ad acp` | `workspace-write` (writes only inside the project) | asks first (`on-request`) | as the engine's sandbox allows |
| `ad run` | same | nobody can answer, so anything needing approval is declined | same |
| `ad loop`, team workers, `loop` schedule jobs | workspace only | never asks | **off**; MCP servers other than memory off; live web search off |

- On Windows, unattended runs refuse to start without a ready sandbox (`ad sandbox setup`; `--elevated` for the stronger, machine-wide variant, which needs one UAC prompt).
- Team workers can't write to `.git`; their work is committed for them on their own branch, with repo hooks disabled for that commit.
- `ad loop` stops on a dual exit signal, a circuit breaker (no progress, repeated errors), iteration/time/token budgets, and a STOP file checked mid-turn.
- Provider keys are stored with DPAPI on Windows, libsecret on Linux (else a 0600 file), and on macOS in the keychain when the optional `@napi-rs/keyring` module is installed (else a 0600 file). They never reach the engine: ad's local gateway adds the key on the way out, and the engine holds only a per-run token (`AD_GATEWAY_TOKEN`), which is empty in the shells of the commands the agent runs. See [harness.md](harness.md#safety-model) and [architecture.md](architecture.md#the-provider-gateway-p33).
- Those tool shells carry `AD_TOOL_SHELL=1`. Account and fallback changes, memory review (`ad review`, `ad memory held`, `ad memory promote`) and `ad state` refuse to run there.

## Memory, hooks and skills inside every run

`ensureHarnessSetup` (`runtime/src/harness/setup.mjs`) prepares the harness home before each run:

- **Hooks.** The same hook handlers as the Claude Code install (`runtime/profiles/profiles.json`) are rendered into `CODEX_HOME/hooks.json`: SessionStart context, per-prompt recall and correction capture, edit and bash post-hooks. Only hooks from that file are trusted. On Windows they run through PowerShell.
- **Memory MCP.** The `agent-daemon-memory` server is registered, with its tools approved by default (`default_tools_approval_mode = "approve"`; a mode the user set is kept): its tools read ad's memory and record feedback into it.
- **AGENTS.md.** A managed block in the harness home's `AGENTS.md` tells the agent about memory, skills and the constitution.
- **Skills.** Skill roots (the user's and the project's) are mirrored into the engine home and passed to the engine.
- **Learning.** Hooks append corrections and notes to the project's learning journal during a session; the next session start folds them into memory. `ad tui` shows them as "Learned:" rows right away.

## Front ends

- **`ad tui`** (and bare `ad`): the terminal UI on a session controller with steer, queue, approvals, `/undo` and recovery. See [tui-architecture.md](tui-architecture.md).
- **`ad chat`**: a plain line mode (works in any terminal, scripts, pipes).
- **`ad run`**: one non-interactive turn.
- **`ad web`**: a local web UI, loopback only, token-protected, with a strict content security policy.
- **`ad acp`**: an Agent Client Protocol agent for Zed and JetBrains: several sessions on one engine, permission requests forwarded to the editor.
- **`ad loop`, `ad schedule`, `ad sp` (team workers)**: unattended runs under the stricter sandbox above.

## Staying current with the engine

The engine ships several releases a week, with no protocol changelog and no deprecation window.

1. The engine is **pinned exactly**.
2. A committed **protocol snapshot** (`runtime/src/engine/codex/protocol-snapshot.json`) lists the methods, notifications and parameter types ad relies on. The fake app-server used in tests is checked against it both ways: what it sends must be something the engine could send, and every request ad sends (`SENT_METHODS`, checked against the source) must fit the stable protocol, or be on the experimental allowlist. The snapshot also records the allowlisted experimental shapes (from `generate-json-schema --experimental`), and the fake refuses them on a connection that didn't opt in, as the engine does.
3. The weekly **`engine-upgrade` workflow** (`.github/workflows/engine-upgrade.yml`) bumps the pin, regenerates the snapshot, the engine's slash-command names (`runtime/src/engine/codex/upstream-commands.json`), `runtime/src/engine/codex/protocol-notifications.json` and `runtime/src/engine/codex/compat.json`, re-stamps the pin in the Apache headers of the files that reproduce the engine's upstream text and in `THIRD_PARTY_NOTICES.md` (`runtime/scripts/codex-restamp.mjs`; the reviewer still diffs those texts at the new tag), and flags removals as breaking. In its own Linux job it runs the suite and the real pinned engine against a mock model (`engine-real` and the live terminal UI tests), then opens a PR with the results. The PR's own CI (the suite and the real-engine job on Linux, macOS and Windows) runs only when the repo has an `ENGINE_UPGRADE_TOKEN` secret (the old `CODEX_UPGRADE_TOKEN` also works), because PRs opened with the default token don't trigger other workflows.
4. Unknown items and notifications degrade to plain rows or are ignored; they never crash a front end. `/warnings` in `ad tui` lists the ones this ad doesn't know.
5. CI has no real login and no working Windows sandbox, so before merging an upgrade, run the live `ad run` and `ad tui` smokes on Windows in a scratch folder (the `engine-upgrade` skill has the steps; see also [manual-test.md](manual-test.md)).

The `engine-upgrade` skill walks through an upgrade by hand.

## Where the engine's name appears

ad says "the engine" everywhere users read. The engine's own name stays in exactly these places:

- `THIRD_PARTY_NOTICES.md` — the engine's notices and license, and the upstream text ad reproduces;
- `docs/upgrade-3.0.md` — the 2.x → 3.0 upgrade guide (old names must be searchable);
- `CHANGELOG.md` — the release history;
- `ATTRIBUTION.md` — the list of upstream sources;
- one sentence in the README (kept verbatim from `runtime/src/engine/attribution.mjs`; a test checks it).

API tokens (`CODEX_HOME`, `codex app-server`, `runtime/src/engine/codex/`, `~/.codex`, …) stay wherever maintainers need them, covered by narrow allowlist entries. Everything else is rewritten. The brand lint (`runtime/scripts/check-brand.mjs`, strict in CI) enforces this; see [testing.md](testing.md#the-brand-lint).

## Decisions

| Decision | Reason |
|---|---|
| The engine's app-server as the only engine | It brings a maintained agent loop, sandbox, approvals and ChatGPT login; ad stays a client and adds memory, skills, teams and loops. |
| An isolated harness home | Never disturbs the user's own install; costs one extra ChatGPT sign-in. |
| Pin the engine as an npm dependency | Every user runs the version the tests ran; upgrades are deliberate PRs. |
| `workspace-write` + `on-request` by default | Safe for interactive work without constant prompts; unattended runs get no network and never ask. |
| Keep the Claude Code mode | v1 users keep hooks, memory and skills in Claude Code; the harness is additive. |
