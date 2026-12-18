# Contributing

For new developers joining the agent-daemon project. Skim this once before your first change.

---

## Get the source

```sh
git clone https://github.com/pankaj-mahaur/Agent-Daemon.git
cd Agent-Daemon/runtime
npm ci            # devDependencies included; not --omit=dev
npm link          # optional: puts `ad` on your PATH
```

**The SQLite driver in a fresh clone or worktree.** `better-sqlite3` is a native module. `npm ci` normally fetches a prebuilt binary for your Node version. If your npm blocks install scripts (`--ignore-scripts`, or a policy that refuses `npm rebuild better-sqlite3`), fetch it by hand:

```sh
cd runtime/node_modules/better-sqlite3 && npx prebuild-install
```

**The memory package.** `agent-daemon-memory` comes from npm, pinned to an exact version, `3.5.1` (the `latest` dist-tag carries it; no range, so a newer release never replaces the package ad runs without an ad change). ad may import it only through its exports map (`.`, `/api`, `/hooks`, `/mcp`, `/cli`, `/package.json`); `node runtime/scripts/check-memory-imports.mjs` fails on any deeper path, and `runtime/test/memory-dependency.test.mjs` checks the API version and that both sides use the same store schema. To move to a new release, change the pin in `runtime/package.json`, run `npm install` in `runtime/` (the lock file follows), and keep `SCHEMA_VERSION` in `runtime/src/memory/sqlite.mjs` equal to the package's. ad's code reaches the store through one shared instance, `memory()` in `runtime/src/memory-api.mjs` (built lazily on ad's state folder, rebuilt when `AD_ROOT` changes); new callers use it instead of `runtime/src/memory/*`.

**Test state folders.** A test (or a lane's worktree) that sets `AD_ROOT` puts it under the system temp folder, outside the repo, the working folder and every git work tree: `adRoot()` ignores an `AD_ROOT` inside one (a repo's settings can set it), prints a line on stderr, and uses the home folder's `.agent-daemon`, which in a test is the fake HOME. "Inside" is judged against the system's home (`os.userInfo()`), not the `HOME` a test fakes; `adRoot({ trusted })` and `launcherServes({ home })` take it as an option. A `HOME` inside a git work tree or the project is replaced by the system's home for ad's state folder, so a test that needs "ad's root inside a project" names the folder to the code under test (`createEngine({ launchRoot })`). A spawned hook gets a working folder that does not contain its `AD_ROOT`.

A test that fails loading it (`invalid ELF header`, `NODE_MODULE_VERSION`, `Could not locate the bindings file`) is a setup problem, not your change. A git worktree has no `runtime/node_modules` of its own: run the same steps in its `runtime/`.

Verify:

```sh
ad --version       # → the version in runtime/package.json (or: node src/cli.mjs --version)
ad doctor          # → all green
npm test           # in runtime/: all should pass (fail 0)
```

---

## Project layout (the 60-second tour)

```
runtime/src/cli.mjs              ← Launcher: routes the terminal UI, loads cli-full.mjs for the rest
runtime/src/cli-full.mjs         ← Help text + command dispatcher
runtime/src/digest/digest.mjs    ← Pipeline orchestrator (read first)
runtime/src/hooks/*.mjs          ← One file per hook handler
runtime/src/adapters/*.mjs       ← Transcript parsers, one per agent
runtime/src/memory/              ← SQLite store (better-sqlite3 or node:sqlite), scope, capture safety
runtime/src/mcp/                 ← The memory MCP server and its tools
runtime/src/memory-install/      ← `npx agent-daemon-memory install`: per-host config edits, ledger, doctor
runtime/src/orchestration/       ← Multi-agent team layer (engine + claude workers)
runtime/src/engine/codex/        ← The engine adapter (the harness engine)
runtime/src/harness/             ← ad chat / run / loop / schedule / web / acp / auth / sandbox, session controller, /undo checkpoints
runtime/src/auth/                ← Accounts (registry, repair), the secret store, redaction
runtime/src/gateway/             ← The local gateway that adds keys on the way out; chat translation, native adapters
runtime/src/providers/           ← Provider presets, models, limits, spend, failure classes
runtime/src/routing/             ← The fallback order and its rules (`ad fallback`)
runtime/src/sessions/            ← The session record, mid-task switching, automatic fallback
runtime/src/portability/         ← `ad state export / import`: the .adstate format
runtime/src/safe-spawn.mjs       ← How every child process starts: no shell, full program paths
runtime/src/tui/                 ← ad tui: terminal/ layer (inline and fullscreen), view/ components, app, /undo wiring
runtime/testkit/                 ← Fakes and mocks for the tests (engine, providers, editor, mouse)
runtime/test/*.test.mjs          ← node:test suite

constitution/                    ← Loaded into every session
skills/<name>/SKILL.md           ← One per skill
hooks/*.json                     ← Snippets for ~/.claude/settings.json
runtime/profiles/profiles.json   ← What each install profile pulls in
```

Read [`docs/architecture.md`](./architecture.md) for the full picture.

---

## Coding conventions

### Code style

- **Plain ESM modules** (`.mjs`), no TypeScript, no transpilation
- **Node 22.16+** (the `agent-daemon-memory` floor; `engines.node` and the installers say the same); features OK (top-level await, `node:test`, `node:util/parseArgs`)
- **Prefer pure functions** for testable units; side effects (fs, child_process) at the edges
- **No formal style enforcement** (no Prettier / ESLint config yet) — match surrounding code
- **JSDoc types** on public APIs where it helps

### Naming

- File names: `kebab-case.mjs`
- Functions: `camelCase`
- Constants: `SCREAMING_SNAKE_CASE`
- Hook handlers: `<event>-<short-name>.mjs` (e.g. `bash-pre.mjs`)
- Skills: `<verb>-<noun>` (e.g. `debug-triage`, `review-slice`)

### Comments

- Comment **why**, not **what**
- Top of each module: 1-3 line purpose statement
- Inline comments for non-obvious decisions only

### Error handling

- **Hook handlers fail safe and never answer allow**: their own error and "no objection" are both `{}` — see [`SECURITY.md`](../SECURITY.md#the-fail-safe-decision)
- Top-level async functions wrap in try/catch and log to stderr with `[agent-daemon]` prefix
- Persistence (fs writes, SQLite inserts) is always best-effort — never let a write failure crash a CLI command

### Child processes and secrets

- **Start every child process through `runtime/src/safe-spawn.mjs`** (`resolveCommand`, `systemTool`): no shell, no `exec()`, no bare program name. A bare name lets Windows run a same-named program from the working folder; a shell lets task text run as commands. `test/no-shell-spawn.test.mjs` checks all of `runtime/src`; a real exception goes in `test/fixtures/spawn-allowlist.json` with its reason.
- **Text that may hold a key** passes the secret filter (`runtime/src/security/secret-patterns.mjs`, `runtime/src/auth/redact.mjs`) before it reaches memory, a journal, a log or an error line. A key is never taken on the command line.
- **Commands that change memory, accounts or the fallback order** refuse inside an agent's tool shell (`AD_TOOL_SHELL=1`, `runtime/src/security/agent-shell.mjs`); accepting notes also needs a terminal and a typed confirmation.

---

## Adding a new command

1. **Define what it does in one sentence.** If you can't, the command is too big.
2. **Add an entry to the help banner** (`HELP`) in `cli-full.mjs`
3. **Add a `case "<name>":` in the dispatcher** (the `switch (command)` in `cli-full.mjs`)
4. **Implement the handler** — either inline in `cli-full.mjs` (if < 50 lines) or in its own module
5. **Add at least one test** in `runtime/test/<name>.test.mjs`
6. **Document it** in `docs/workflow.md` (Claude Code mode) or `docs/harness.md` (harness) if user-facing

`cli.mjs` itself stays a small launcher: only commands that must start before the full command module loads (the terminal UI, `ad codex`) are routed there.

Example skeleton:

```js
// in cli-full.mjs
async function cmdHello(opts) {
  console.log(`hello, ${opts.cwd}`);
  return 0;
}

// later in the switch:
case "hello":  return cmdHello(opts);
```

```js
// in test/hello.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

test("hello command exits 0", async () => {
  // ... use spawn() to invoke `node src/cli.mjs hello`
});
```

---

## Adding a slash command to the terminal UI

1. **The engine has it?** Check `runtime/src/engine/codex/upstream-commands.json` (generated from the engine's source at the pin). An engine command keeps the engine's name and meaning: add a `source: "upstream"` row to `SLASH_COMMANDS` in `runtime/src/tui/app.mjs` and remove it from `NOT_IN_AD`. The engine's "during a task" rule and popup hiding come from the generated file.
2. **ad's own?** A `source: "ad"` row with a name the engine doesn't use (a test fails on a clash).
3. **A `case` in `slash()`.** Ask before anything destructive with `openConfirm`; a list of options is `openChecklist` or `openPicker`.
4. **A key?** Make it an action in `runtime/src/tui/keymap.mjs` with the engine's action name and default keys, checked with `keymap.is(ctx, action, ev)`; name the key in `docs/tui.md` (a test checks every default key is there) and add a cell to the key routing table test if a layer is involved.
5. **A new request to the engine?** Add the method to `SENT_METHODS` and regenerate the snapshot (see [testing.md](testing.md#the-fake-engine-speaks-the-pinned-protocol)).
6. **Tests:** the app flow on the fake app-server (`test/tui-app.test.mjs`), plus a live step in `test/tui-live.test.mjs` when it has a runtime effect.
7. **Docs:** a row in `docs/tui.md` and in `docs/commands.md` for an engine command (a test checks the parity table).

## Adding a new hook

Every installed hook runs the dispatcher, `runtime/bin/hook.mjs <event>`; a handler is a step behind one of its events.

1. **Decide the host event and the dispatcher event**: an existing route in [`hooks/routes.mjs`](../runtime/src/hooks/routes.mjs) `ROUTES` (add a step to its `steps`, or a `stepMatchers` entry when the step runs for certain tools), or a new row (one per host event and dispatcher event; `hosts` when only one host has it)
2. **Create the handler** at `runtime/src/hooks/<name>.mjs` taking the payload as an argument (`handler(given)`: the dispatcher has already read stdin). Use [`io.mjs`](../runtime/src/hooks/io.mjs) for the output shapes.
3. **Run it from the event** in `runtime/bin/hook.mjs` by dynamic import, so other events don't load it, and give it a `cmdHook` name in `cli-full.mjs` for running by hand
4. **Add the step to a profile** in `runtime/profiles/profiles.json` (its id is the step name); `ad init` and the engine's `hooks.json` then get the route
5. **Test it**: a spawned dispatcher test (`runtime/test/hook-routes.test.mjs`), and keep `startup.test.mjs` (what each event loads) and `hook-latency.test.mjs` (the budgets) green
6. **Document** in the README's "How the hooks run" table and `hooks/README.md`

The engine's home gets the same routes (`CODEX_HOME/hooks.json`, see `runtime/src/engine/codex/hooks-config.mjs`) with `--host ad`, so read input and write decisions through `io.mjs`, which adapts the engine's shapes. Routes for events the engine doesn't have (Skill, UserPromptExpansion, CronCreate, SubagentStop) are skipped there.

Hook handler contract:

- Reads its payload from the dispatcher (or JSON on `stdin` when run by hand)
- Writes a JSON decision to `stdout`
- Logs warnings to `stderr` (never `stdout`); what the user should see later goes to the hook log (`hooks/hook-log.mjs`)
- Stays within the budgets (`tool.before` 150/200/400 ms, `session.start` and `prompt.submit` 250/350/900 ms on Linux/macOS/Windows)
- **Never answers allow on its own**: no objection is `{}` (`{"decision":"approve"}` on PreToolUse skips the user's permission prompt); an unexpected error is `{}` and exit 0
- **Never migrates the memory store** (the dispatcher sets `AD_HOOK_NO_MIGRATE=1`; `db()` returns null on a store that isn't at this ad's version: buffer instead)

---

## Adding a new skill

A skill is a single `SKILL.md` file under `skills/<name>/`:

```yaml
---
name: my-skill
description: Use when ... (≤ 500 chars, kebab-case name)
---

# Skill body (markdown)

Concrete steps the agent should follow when this skill triggers.
```

Lint your skill:

```sh
node runtime/scripts/lint-skills.mjs
```

The linter checks frontmatter shape, line length, "Use when..." in description, etc.

---

## Adding a new test

Tests live in `runtime/test/*.test.mjs`. We use `node --test` (no Jest, no Mocha):

```js
import { test } from "node:test";
import assert from "node:assert/strict";

test("description of what's being tested", async () => {
  assert.equal(1 + 1, 2);
});
```

Run:

```sh
cd runtime
npm test
```

For subprocess tests (CLI commands, hook handlers), see [`runtime/test/hooks.test.mjs`](../runtime/test/hooks.test.mjs) for the established pattern.

The full map of test layers, the live terminal UI tests and CI is in [testing.md](testing.md). The test tools (`@xterm/headless`, `@lydell/node-pty`) are devDependencies: install with plain `npm install` (or `npm ci`), not `--omit=dev`.

Working in a git worktree or a fresh clone? See [the SQLite driver note](#get-the-source).

Harness tests come in two kinds:

- **Fake engine (default).** Most harness tests drive the scripted fake app-server in [`runtime/testkit/fake-codex-app-server.mjs`](../runtime/testkit/fake-codex-app-server.mjs): fast, and good for crashes and odd traffic. A test that builds `CodexAppServer` around the fake directly marks the command `source: "test-double"`.
  - **The fake speaks the pinned protocol.** `test/tui-resilience.test.mjs` checks its messages with [`runtime/testkit/protocol-check.mjs`](../runtime/testkit/protocol-check.mjs) (required fields, enums, variants from the snapshot). A new scenario must keep passing it. The `future` scenario is the deliberate exception: a synthetic newer engine.
- **Real engine (opt-in).** [`runtime/test/engine-real.test.mjs`](../runtime/test/engine-real.test.mjs) runs the pinned engine binary against [`runtime/testkit/mock-responses.mjs`](../runtime/testkit/mock-responses.mjs), a scripted stand-in for the Responses API. No login and no network are needed. It catches behaviour changes in an engine release that a protocol snapshot can't. [`runtime/test/tui-live.test.mjs`](../runtime/test/tui-live.test.mjs) goes one step further: the real `ad tui` in a pseudo-terminal, on the real engine and the mock model, running the manual test's terminal UI script and ad's own TUI features. CI's `engine-real` job runs both (and `engine-real-translate`) on Linux, macOS and Windows; other real-engine tests are opt-in only ([testing.md](testing.md#run-it)).

  ```sh
  cd runtime
  AD_REAL_ENGINE=1 node --test --test-concurrency=1 --test-force-exit test/engine-real.test.mjs test/tui-live.test.mjs
  ```

**Test homes and fakes.** New tests that create engines, locks or memory run in a temp home and call `assertFakeHome()` ([`runtime/testkit/real-home-guard.mjs`](../runtime/testkit/real-home-guard.mjs)). Fake keys only (`sk-test-…`). Use the testkit's mocks for providers, the editor and mouse reports ([testing.md](testing.md#other-test-helpers)).

**Golden files.** Terminal UI output is compared byte for byte with files under `runtime/test/golden/` (kept LF by `.gitattributes`) through `assertGolden()` in [`runtime/testkit/golden.mjs`](../runtime/testkit/golden.mjs). After an intended change, rewrite them and review the diff before committing:

```sh
cd runtime
AD_UPDATE_GOLDEN=1 node --test test/tui-text.test.mjs
git diff test/golden
```

**Screen tests.** Renderer tests run against two terminals from [`runtime/testkit/screen.mjs`](../runtime/testkit/screen.mjs). `xtermScreen` is real `@xterm/headless`, which reflows on resize like Windows Terminal and Zed. `modelScreen` is a small VT model that never reflows. Both can delay CPR answers (`cprDelayMs`) to expose races. `test/tui-pty-smoke.test.mjs` runs `scripts/tui-demo.mjs` in a real pseudo-terminal (ConPTY on Windows) through `@lydell/node-pty`. All three packages are devDependencies only. To check the terminal layer by eye, run `node runtime/scripts/tui-demo.mjs`.

**Width table.** `runtime/src/tui/terminal/width-table.mjs` is generated: `node runtime/scripts/gen-width-tables.mjs [version]` (pinned to Unicode 16.0.0). Bump it on purpose and re-run the width tests.

**Never start the real engine outside an isolated home.** Every spawn site builds its environment with `codexEnv()` (`runtime/src/engine/codex/home.mjs`). That refuses the user's own `~/.codex` and their `CODEX_HOME`, and drops their `CODEX_HOME`, `CODEX_API_KEY` and similar variables. On Windows the spawn also goes through `withoutStoreAliases()` (`runtime/src/engine/codex/app-server.mjs`), which drops every `WindowsApps` entry from PATH. A test fails when a new file resolves the engine binary without `codexEnv()`. Tests use temp homes.

**Bumping the engine pin.** `test/tui-resilience.test.mjs` checks two files against the pin in `runtime/package.json`:
- `runtime/src/engine/codex/upstream-commands.json` (the engine's slash-command names at the pinned tag; regenerate with `node runtime/scripts/codex-slash.mjs`), so ad's own commands never collide with the engine's;
- `runtime/src/engine/codex/compat.json`, which must list the pin as tested, with a user-facing "what changed" note. `AD_COMPAT_NOTE_PENDING=1` lets the upgrade bot's run pass until a person writes it.

CI has no real login and no working Windows sandbox. Before merging an engine bump, run the live `ad run` and `ad tui` smokes on Windows in a scratch directory; the [`engine-upgrade`](../skills/daemon/engine-upgrade/SKILL.md) skill has the steps.

---

## How the tests are organised

- **Unit and integration tests:** `runtime/test/*.test.mjs`, one file per module or feature, run by `npm test` (`node --test`). Fixtures live in `runtime/test/fixtures/`, golden terminal output in `runtime/test/golden/`, shared fakes in `runtime/testkit/`.
- **Frozen corpora:** `runtime/test/corpora/` is held-out gate data; never edit it to make a gate pass ([testing.md](testing.md#keeping-tests-honest)).
- **Opt-in live tests:** the real engine, the real Claude Code and the held-out recall gates run only with an environment flag (`AD_REAL_ENGINE=1`, `AD_REAL_CLAUDE=1`, `AD_HELDOUT=1`); the table is in [testing.md](testing.md#run-it).
- **Scripts with their own tests:** each `runtime/scripts/*.mjs` that computes something exports its pure parts and has a test that runs offline on a fixture (for example `ci-quality.test.mjs`).

While you work, run the files you touched (`node --test test/<name>.test.mjs`); run `npm run ci:local` before every push or PR (below). CI's recent pass rates and flaky tests are in [testing.md](testing.md#ci-quality-numbers).

---

## The lints

| Lint | Run | What it checks |
|---|---|---|
| Brand lint | `node runtime/scripts/check-brand.mjs --strict --tracked` | the engine's name only in its allowed zone, protocol calls only in the adapter, and more ([testing.md](testing.md#the-brand-lint)); a legitimate new place is one entry in `runtime/scripts/brand-allowlist.json`, with a reason and the exact phrase (`match`); edit that file as text, since a JSON rewrite reformats it. `--tracked` reads only files git knows, so `git add` a new file first. In CI |
| Claims lint | `node runtime/scripts/check-claims.mjs [files]` | public copy (README, `docs/compare.md`, `docs/memory/`, `docs/site/`): no superlatives, numbers only with a link and a baseline, hosts only when tested live ([testing.md](testing.md#the-claims-lint)). Not in CI yet: run it when you touch public copy |
| Doc links | `node runtime/scripts/check-doc-links.mjs` | every relative link points at a tracked file, no `## ` heading twice in a file. In CI |
| Skill linter | `node runtime/scripts/lint-skills.mjs` | every `SKILL.md` against the Agent Skills spec (rules in `runtime/src/skill-lint.mjs`). In CI |

---

## Adding a host

A host is an agent the memory server installs into; `HOSTS` lists the current ones.

1. Add a row to `HOSTS` in [`runtime/src/memory-install/hosts.mjs`](../runtime/src/memory-install/hosts.mjs): `id`, `name`, a `driver` (`cli`, `json` or `toml`), `detect(ctx)`, `defaultCapture`, `entry(ctx, capture)` and `where()`. Read the host's config facts from its vendor docs and record the date in the header comment.
2. Edit the host's config only through the text-preserving helpers (`edit-json.mjs`, `edit-toml.mjs`): add only new lines, remove only those, and verify the edit by re-parsing.
3. Test in a fake home only (HOME, USERPROFILE, APPDATA, XDG_CONFIG_HOME and the host's own variable); the installer matrix lives in the agent-daemon-memory repo and must stay at its gate there.
4. Add the host to [`docs/support-matrix.md`](support-matrix.md) as `built`. It becomes `tested live` only after a real copy of the host started the server and its tools answered; marketing copy names only tested-live hosts.

## Adding a rule family

The starter safety policy asks before a few dangerous commands, one family each.

1. Add the id to `FAMILIES` and a one-line `FAMILY_TEXT` in [`runtime/src/rules/policy.mjs`](../runtime/src/rules/policy.mjs), and the matcher branch. The matcher is pure (no fs, no spawn) and must handle both bash and PowerShell.
2. Cover it in `runtime/test/l7b-policy.test.mjs`, including look-alikes that must not match (a feature branch, `.env.example`).
3. The gate corpus `runtime/test/corpora/starter-policy/` is written by someone who hasn't read the matcher, then re-hashed (`--write-manifest`). Tune on a separate dev set, never on the corpus.
4. Say what the family does not catch in the user docs; indirection (`eval`, a target in a variable) is a stated limit.

---

## Commit conventions

We use **conventional commits**:

```
<type>(<scope>): <subject>

<body: wrap at 72 chars, explain the why>

Co-Authored-By: <name> <email>
```

Types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`. One concern per commit; stage files by name (no `git add -A`), and never skip hooks with `--no-verify`.

Examples:

- `feat(digest): add --force flag to bypass triage`
- `fix(watch): use polling on Windows`
- `docs(workflow): document digest-latest command`

Body should explain **why**, not what. The diff shows what. Add an entry under `[Unreleased]` in `CHANGELOG.md` for anything a user or contributor would notice.

---

## Branching + PRs

- Branch from `main`; name it `feat/<thing>`, `fix/<thing>`, `docs/<thing>` or `chore/<thing>`
- Fill in the pull request template: what changed, why, how you tested it, and the checklist
- Open PRs early as drafts if you want feedback
- Squash-merge into `main` (we prefer linear history); only maintainers merge
- **The tests run on your machine, not on GitHub's PR checks.** Run `npm run ci:local` (in `runtime/`) before every push or PR: it is the gate. A PR's GitHub checks are only `lint` and `skills-lint` (about a minute). The full matrix (the whole suite on Ubuntu / macOS / Windows × Node 22, the memory install jobs on Node 22.16 and 24, the state export / import jobs, the real engine, the flows run) runs every night and on demand (`nightly.yml`) and opens a `nightly-ci` issue when it fails. The full list: [testing.md](testing.md#ci).
- Public copy: run the claims lint (see [The lints](#the-lints)).
- Before pushing, run `npm run ci:local`; the [`ad-ci-readiness`](../.claude/skills/ad-ci-readiness/SKILL.md) project skill mirrors the CI pipeline on your machine and in a Linux container, and holds the release-readiness checklist.

---

## What never goes into the repo

- **Secrets:** API keys, tokens, `.env` files, credentials, real account files. Tests use fake keys only (`sk-test-…`).
- **Personal data:** your name, email, home paths (`/home/<you>`, `C:\Users\<you>`), machine names, real transcripts or memory rows from your own agents. Fixtures are captured in throwaway homes against a mock model.
- **Internal notes:** plans and scratch notes stay out (`docs/plans/` is git-ignored), as do logs, local databases (`*.db`) and your `.agent-daemon/` folder.
- **Build output and dependencies:** `node_modules/`, `out/`, packed tarballs.
- **Third-party code** without its license header and a line in `THIRD_PARTY_NOTICES.md`.

Check `git diff --cached` before every commit; `.gitignore` covers the common cases, not all of them.

---

## Good first issues

Small, self-contained tasks from the project's later list. Comment on an issue (or open one) before you start, so two people don't take the same one.

- **Rule matcher: shell redirection into protected paths.** A redirection (`>`) into a protected path isn't matched today. Add the case to the policy matcher's tests first, then the matcher.
- **Mistakes report: very large transcripts.** A transcript over about 512 MB is skipped as unreadable; report it as skipped with its size instead, and test it with a generated file in a temp folder.
- **Mistakes report: worktrees of one repo.** Other worktrees of the same repo count as other projects; group them by the repo's common git folder.
- **Instruction-file import: nested files.** Import also picks up nested instruction files in a monorepo and `.claude/rules/`; start with a fixture tree and a test.
- **Recall: pin a learning.** A `learnings pin <id>` command that keeps a learning in the session-start brief; the brief's size cap still holds.
- **CI quality numbers in a scheduled job.** Run `runtime/scripts/ci-quality.mjs` weekly in a read-only workflow and post the table to the job summary.

---

## Versioning + releases

- We use **semver** (current version: `runtime/package.json`)
- Bump `runtime/package.json` `version` field
- Update `CHANGELOG.md` with the new section
- Tag the release after merge: `git tag -a vX.Y.Z -m "…" && git push origin vX.Y.Z`
- v1 bug fixes go to the `release/v1` branch (tags `v1.x.y`)
- `runtime/src/cli.mjs` and `runtime/src/cli-full.mjs` read the version from `package.json` — no separate update needed

---

## Local development tips

### Run the CLI without `npm link`

```sh
node runtime/src/cli.mjs <command> <flags>
```

### Run the CI checks locally (`npm run ci:local`)

```bash
cd runtime
npm run ci:local                          # lint, skills lint, doc links, brand lint, memory imports, the whole suite (--test-concurrency=<cpus>)
npm run ci:local -- --quick               # only test files changed vs origin/main, plus their dependents found by name
npm run ci:local -- --file review         # only test files whose path contains "review" (`*` is a wildcard; repeat --file)
```

It prints a pass/fail line per step and the time taken, and exits 1 on any failure. Every step runs with `HOME`, `USERPROFILE`, `XDG_*`, `APPDATA`, `CLAUDE_CONFIG_DIR` and the engine's home variable pointed at a fresh temp home, removed afterwards. That is not enough on its own, because `ad` reads the passwd home on purpose. So on Linux with `bwrap` (bubblewrap) on `PATH`, every step also runs inside `bwrap --dev-bind / /` with a temp dir bound over the real `~/.agent-daemon`, `~/.claude`, `~/.claude.json`, `~/.codex`, `~/.gemini`, `~/.cursor` and `~/.config/Code/User` (if it exists): the real ones are not touched. An unprivileged sandbox shows root-owned files (such as `/usr/bin/git`) as owned by another user, and the memory package only trusts a root-owned git, so two test files that need one (`l5-repo-folder`, `recall-hook`) are skipped and counted there: run them with `--allow-real-home` in your own terminal, or let the nightly cover them. On macOS, Windows, or without `bwrap`, it warns that the real home can be touched and lists the tests known to write there (`memory-scope`, `mcp-capture`, `l7-s4-sweep`); the full suite is then refused unless you pass `--allow-real-home` (`--quick` and `--file` still run). It sets `CI=true` for the tests, as GitHub does, so the speed budgets are the CI ones. In an agent's shell (`AD_TOOL_SHELL=1`, which it never unsets) the seam tests that refuse to run there (`SEAM_TESTS` in [`ci-local.mjs`](../runtime/scripts/ci-local.mjs)) are skipped and counted, not failed: run them in your own terminal, or let the nightly cover them.

### Run a single test file

```sh
node --test runtime/test/<name>.test.mjs
```

### Debug a hook handler

```sh
echo '{"tool_name":"Bash","tool_input":{"command":"git push"}}' |
  node runtime/src/cli.mjs hook bash-pre
```

### Watch the watcher without polluting your real `~/.claude/projects/`

Edit `~/.agent-daemon/watch.json` to point at a sandbox directory.

### See what a terminal sends (terminal UI work)

```sh
node runtime/scripts/tui-probe.mjs keys     # keys and pastes as raw bytes
node runtime/scripts/tui-probe.mjs screen   # wrapping, autowrap-off, sync output, resize reflow
node runtime/scripts/tui-probe.mjs mouse    # mouse reports (fullscreen) as raw bytes and the decoded event
```

Logs land in `~/.agent-daemon/logs/tui-probe-*.log`. How the terminal UI is built, and why: [tui-architecture.md](tui-architecture.md). How it is tested: [testing.md](testing.md).

### Edit files that contain backslashes or `$`

Use an editor or a script file, not a shell heredoc: heredocs in some Windows shells silently halve backslashes. In Node scripts, pass a function to `String.prototype.replace` (`s.replace(a, () => b)`), because `$'` and `$&` in a replacement string are patterns.

Write invisible characters (zero-width, bidi, control) as braced escapes such as `\u{200b}`, never raw. Some editing tools turn 4-hex escapes into the raw character. `grep -nP '[^\x00-\x7F]' <file>` shows what landed.

---

## Where to ask

- GitHub Issues for bugs / feature requests
- Pull request comments for code review
- `pankajmahaur2003@gmail.com` for security issues (see [SECURITY.md](../SECURITY.md))

---

## See also

- [Architecture](./architecture.md) — how it all fits together
- [Workflow](./workflow.md) — daily use
- [Troubleshooting](./troubleshooting.md) — common failure modes
- [SECURITY.md](../SECURITY.md) — threat model + responsible disclosure
- [Manual test checklist](./manual-test.md) — end-to-end checklist (Claude Code mode + harness)

Welcome aboard.
