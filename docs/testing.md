# Testing agent-daemon

How the test suite is laid out, how to run each layer, how the live terminal UI tests work, and the practices that keep the tests honest. The quick version is in [contributing.md](contributing.md#adding-a-new-test).

## Run it

```sh
cd runtime
npm test                                            # everything that needs no real engine
node --test test/checkpoints.test.mjs               # one file
AD_REAL_ENGINE=1 node --test --test-concurrency=1 --test-force-exit test/engine-real.test.mjs test/tui-live.test.mjs
node scripts/check-doc-links.mjs                    # every relative link in the docs points at a tracked file
```

Install with `npm ci` (or `npm install`) in `runtime/`, devDependencies included: the screen and live tests use `@xterm/headless` and `@lydell/node-pty`, which the one-liner's `--omit=dev` install leaves out. The real-engine tests need nothing else: no login, no network.

**Opt-in tests CI doesn't run.** Run them by hand when you touch what they cover:

| Run with | File | Covers |
|---|---|---|
| `AD_REAL_ENGINE=1` | `test/engine-real-accounts.test.mjs` | two providers in one engine, a resume that changes provider, no key in any tool shell, hook or MCP server |
| `AD_REAL_ENGINE=1` | `test/fallback-real.test.mjs` | automatic fallback F1–F13 (below) |
| `AD_REAL_ENGINE=1` | `test/engine-real-failures.test.mjs` | each provider failure as the engine reports it; `AD_WRITE_FIXTURE=1` rewrites `test/fixtures/engine-failures-0.177.4.json`, which the pure tests read |
| `AD_REAL_ENGINE=1` | `test/engine-network.test.mjs` | with ad's privacy settings, a turn reaches no host but the model provider (a recording proxy) |
| `AD_REAL_CLAUDE=1` | `test/plugin-live.test.mjs` | the built Claude Code plugin installed from its marketplace tree into a real `claude` (2.1.314+) in a temp home: `claude plugin validate --profile directory` and `doctor` pass; a headless session against the S-HOOKS mock API saves a typed remember once with its receipt, and the plugin's env-file line reaches Bash. The temp root must sit outside your profile (`AD_LIVE_TMP` on Windows); `AD_LIVE_FIXTURE=<dir>` re-captures `fixtures/hosts/claude-code/plugin-remember.json` |
| `AD_ROLLBACK_30=1` | `test/rollback-30.test.mjs` | ad 3.0 still starts and finds its sign-ins after this branch wrote its account files; needs the `v3.0.0` tag and the network |

`AD_WRITE_FIXTURE=1` on `test/engine-real.test.mjs` also refreshes `test/fixtures/engine-items-0.163.json` (what the session record maps).

`test/upgrade-store.test.mjs` is the upgrade path: it opens `test/fixtures/upgrade-store/old-engine-store.snapshot`, a store written by ad's old in-tree engine (the merge base of the memory split, schema 5; invented names, 11 learnings of three kinds, 2 facts, 3 skill runs, 2 sessions), through the memory package and checks every row and count against `manifest.json`. To rebuild the snapshot, check out that commit, populate a store in a temp `AD_ROOT` with its `insertLearning`, `acceptLearning`, `observeUserFact`, `recordSkillExecution` and `upsertSession`, and copy `episodic.db` here with a new manifest. `test/memory-store-open-failure.test.mjs` plants a junk `episodic.db` and checks that each command names the open failure, not a missing driver.

## The layers

| Layer | Where | What it proves |
|---|---|---|
| Pure units | `test/tui-width`, `tui-text`, `tui-sanitize`, `tui-markdown`, `tui-input`, … | width tables, wrapping, escape-sequence sanitizing, streamed markdown equals full markdown, key decoding |
| Golden screens | `test/golden/tui/*.txt` via `testkit/golden.mjs` | header, cells, modals, markdown and parity layouts at 40, 80 and 120 columns |
| Screen tests | `testkit/screen.mjs` (`@xterm/headless`, and a VT model that never reflows) | the renderer under resizes, slow cursor replies, narrow terminals |
| App + session on a fake engine | `test/tui-app`, `tui-ad`, `tui-parity`, `tui-resilience`, `session`, … with `testkit/fake-codex-app-server.mjs` | keys, slash commands, approvals, steer/queue, crashes and restarts, odd traffic |
| `/undo` on real git repos | `test/checkpoints.test.mjs` | snapshots, restores byte for byte, every conflict kind, adversarial cases |
| Real engine, protocol level | `test/engine-real.test.mjs` + `testkit/mock-responses.mjs` | what an engine release actually sends for a turn, an approval, a patch |
| Automatic fallback, real engine | `test/fallback-real.test.mjs` + `testkit/fault-responses.mjs` (`AD_REAL_ENGINE=1`) | F1–F13: providers failing at each point of a turn (before the first byte, mid-text, after a tool call is emitted, on a tool's result, a long Retry-After, a refused connection), through ad's gateway; switch or pause, and a tool never runs twice |
| Real engine, real terminal | `test/tui-live.test.mjs` | the terminal UI script of the manual test (section 6) and ad's own features, on the real `ad tui` |
| Real terminal, fake engine | `test/tui-pty-smoke.test.mjs` (in `npm test`; skipped where `@lydell/node-pty` can't load) | `ad tui` and `--preview` in a pseudo-terminal; fullscreen: the shell's screen back after quit, each crash path (`testkit/fullscreen-crash.mjs`: throw, rejection, exit, SIGTERM) leaving the alternate screen with the mouse off, the editor handoff (`testkit/fake-editor.mjs`), Ctrl+Z and `fg` under bash job control (POSIX only) |
| Fullscreen | `test/tui-fullscreen`, `tui-fullscreen-restore`, `tui-alt-screen`, `tui-transcript`, `tui-selection`, `tui-find`, `tui-clipboard`, `tui-screen-mode`, `tui-handoff`, `tui-app-fullscreen` | the renderer and its write gate, the guard's leave bytes on every exit path, re-wrapping history, selection and copy text across wrapped rows, Find, the clipboard order and timeouts, which screen mode and mouse default, handoffs; the app's scrolling, selection and Find keys with SGR mouse reports from `testkit/mouse.mjs` |
| Accounts, limits, fallback in the UI | `test/tui-accounts`, `tui-limits`, `tui-fallback`, `tui-home-launcher`, `tui-picker` | `/model`, `/account`, `/login`, `/logout`; the limits chip, notices and `/status` row; automatic fallback and `/fallback`; "Pick a project folder"; the picker |
| Vim, highlighting, recap | `test/tui-vim`, `tui-highlight`, `tui-recap` | the engine's Vim binding table; each language's lexer, hostile input at the caps, a style golden per theme; the recap history budget and strict parse |
| Keys, styles, settings | `test/tui-keymap`, `tui-keymap-chords`, `tui-styles`, `tui-dialogs`, `tui-prefs`, `tui-status` | the engine's key spelling and `tui.keymap` overrides; chords and the leader key under the engine's rules (that `docs/tui.md` names every default key is a test too); a golden that keeps every span's style (and no colour outside `view/theme.mjs`); the confirm and checklist; settings files; status-line and title items, `titleSafe` |
| The key routing table | `test/tui-app.test.mjs` ("key routing table") | for each layer (approval, ad's confirm, pager, shortcuts, popup, checklist, composer idle or running), what Esc, Ctrl+C, Tab, Shift+Tab, Enter and PgUp do; the fullscreen layers (Find, a selection, a scrolled view) in `tui-app-fullscreen` |
| The correction benchmark | `bench/correction-bench/test/` (run by `test/correction-bench.test.mjs`); `smoke-real.test.mjs` in the real-engine job | each dev family's oracle on its violating and compliant example; the statistics on synthetic data with known answers (a 40% → 20% effect, an effect held by one family); the episode flow; the driver smoke: the real engine with a scripted model, the correction turn, ad's hooks, capture and the lesson in session 2. See [`bench/correction-bench/PROTOCOL.md`](../bench/correction-bench/PROTOCOL.md) |
| Engine pin bookkeeping | `test/tui-resilience.test.mjs` | ad's slash commands don't collide with the engine's (`src/engine/codex/upstream-commands.json` must match the pinned tag); `src/engine/codex/compat.json` lists the pin as tested, with a "what changed" note (`AD_COMPAT_NOTE_PENDING=1` lets the upgrade bot's run pass until a person writes it) |

### The fake engine speaks the pinned protocol

`testkit/fake-codex-app-server.mjs` is a scripted app-server: a prompt's text picks a scenario (`edit-file`, `two-approvals`, `hang`, `subagent`, `subagents-2`, `plan-reply`, `bg-terminal`, `auto-review-deny`, `same-id …`, `reject-start`, …; environment knobs such as `FAKE_RECAP`, `FAKE_REQUIREMENTS`, `FAKE_SANDBOX_FAIL`, `FAKE_SANDBOX_DELAY_MS`). Its messages are checked against the committed protocol snapshot by `testkit/protocol-check.mjs`, so it can't teach the client a message the real engine can't send. A new scenario must keep passing that check (the `future` scenario, a synthetic newer engine, is the one deliberate exception).

It also checks ad's own requests (`checkRequest`): a method the pinned stable protocol doesn't have, a top-level field its params type lacks, or a wrong type is rejected with -32600, as the engine would. A new `request("method")` in `src/` needs the method in `SENT_METHODS` (`engine/codex/protocol-snapshot.mjs`) and a regenerated snapshot (`node scripts/codex-schema-snapshot.mjs`, pinned binary, temp home); a test compares the list with the source.

The fake answers an unknown method with -32600, like the real engine. Tests reach the fake's `debug/` and `test/` methods through `engine.testRequest()`, feed notifications with `engine.testNotify()`, observe raw traffic with `engine.onRawNotification()` / `engine.onRawServerRequest()`, and crash the engine with `engine.kill()`; `engine.server` no longer exists.

### The mock model

`testkit/mock-responses.mjs` stands in for the OpenAI Responses API. A keyword in the prompt picks the reply: `PING` (a streamed "pong"), and in `tui-live`'s own script `SPAWNONE` (the engine's `spawn_agent`; 0.160–0.163 namespace the agent tools as `multi_agent_v1`, so the call carries `namespace`) and the engine's recap prompt (an answer in its schema), `SHELL` / `ESCALATE` (a command, the second asking to leave the sandbox), `PATCH` (an `apply_patch` adding `hello.txt`), `FAIL`, `HOLD` (streams, then waits for `mock.release()`). A test can pass its own script; the live test adds `STEERED`, `QUEUED` and `EDITMATH` (an Update File patch).

### Mock providers and auth

For accounts and providers (M3), the testkit has:
- `mock-providers.mjs` `startMockProvider({ personality, keys, models, script })`: an OpenAI-, OpenRouter- or generic-shaped API on the same scripted stream.
  - It records each request's headers, model and tools, and what a tool printed (`functionOutputs`). The key itself is never recorded: the bearer becomes `{ scheme, matchesKey, sha256 }`.
  - It answers a wrong key with that provider's 401 and serves `/models` (OpenRouter: with pricing and `GET /api/v1/key`).
  - `setQuota` gives each provider's 429 body; `setFault` gives a 5xx with Retry-After, a stream cut after the first delta, a slow stream or a reset socket.
- `fault-responses.mjs` `startFaultProvider({ personality, keys })` (P4.5): a provider that fails at a chosen point, per prompt marker (`schedule(marker, steps)`: `fault.quota()`, `rate(s)`, `freePerDay()`, `unauthorized()`, `afterCreated()`, `midText(n)`, `afterToolCallEmitted(probe)`, `sseFailed(code)`, `slow(ms)`, `ok()`; `onToolResult(callId, step)`; `refusedUrl()`). Its probes (`EXEC` appends to `marker.txt`, `WRITE` adds `made.txt`, `BGHOLD` starts a background command) run only when the request shows no sign they ran (their result, or ad's `[done]` / still-running line), so a lost carry-over shows as a doubled marker.
- `mock-auth.mjs` `startMockAuth()`: ChatGPT-style token refresh with rotation; a refresh token used twice answers `refresh_token_reused`.
- `gateway-proto.mjs`: the loopback gateway prototype (P3.1; P3.3 builds the real one). The engine holds only a gateway token; the gateway swaps it for the account key and decodes compressed upstream bodies.
- `mock-chat.mjs` `startMockChat({ script })`: a Chat Completions provider (P6.1). A script answers with stream chunks (split every n bytes, or the socket dropped at the end), an error or redirect status, or a held stream; it counts requests per prompt word and hang-ups.
- `mock-native.mjs` `startMockNative({ script })`: Anthropic's Messages stream and Gemini's `streamGenerateContent`, for the native adapters. It records the full request line and headers, so a test can check that a key never travels in an address.
- `mock-opencode.mjs`: OpenCode Go as its docs and a live check show it: the public model list, a wire per model, the session header it requires, its 401 and its usage-limit 429.
- `probes.mjs`: an environment dump that runs as a hook or a stdio MCP server, tool-shell probe commands, and `scanForSecrets`, which reports which fake secret appeared and never prints one.

Rules: fake keys only (`sk-test-…`, built by joining parts so no scanner mistakes them for real ones), a fake home for every engine run, and nothing about a request is written to disk. `test/engine-real-accounts.test.mjs` (`AD_REAL_ENGINE=1`) runs the pinned engine through the gateway:
- two providers in one engine;
- a resume that changes the provider;
- the key-isolation probes, with a control that puts the key in the engine's environment to prove the hook probe can see one.

### Other test helpers

| Helper | What it is for |
|---|---|
| `testkit/mouse.mjs` | mouse report bytes: `sgr({action, button, wheel, x, y, …})` and a legacy `x10()` report (which ad must drop, never type) |
| `testkit/fake-editor.mjs` | a stand-in `$EDITOR`: appends `EDITED-BY-FAKE`; `--fail` exits 3, `--leave-alt` switches screens like a terminal editor |
| `testkit/fullscreen-crash.mjs` | enters fullscreen for real, draws, then fails one way (`throw`, `reject`, `exit`, `sigterm`, `catch-finally`), for the pty test |
| `testkit/state-fixture.mjs` | `makeStateFixture({ root })`: a throwaway ad home with two projects, each with its own sentinel, so a state test can prove the other project never reaches a bundle |
| `testkit/mcp-client.mjs` | a minimal MCP client that starts ad's memory server and collects answers by id |
| `testkit/memory-trust.mjs` | `acceptLearnings`, `acceptFacts`, `acceptAllPending`: a test that means a note to be in use accepts it the way `ad review` does, through the review service with a stand-in terminal (every writer stores notes pending) |
| `test/fixtures/db/v3.1.0-memory.sql` | a memory DB as 3.1.0 wrote it, for the schema upgrade tests; `runtime/scripts/make-v310-memory-fixture.mjs` regenerates it from a v3.1.0 checkout |
| `testkit/json-schema-lite.mjs` | a small JSON Schema 2020-12 validator for the vendored host-package schemas; an unknown keyword throws, so a schema update is noticed |
| `testkit/fake-claude.mjs` | a fake `claude` CLI (`claude mcp add`, `get` and `remove` against `FAKE_CLAUDE_STATE`, every call logged to `FAKE_CLAUDE_LOG`) for the installer and spawn tests |
| `testkit/real-home-guard.mjs` | `assertFakeHome()`: fails a test that would create engines, locks or memory in your real home |

### Chat translation fixtures

`scripts/record-engine-requests.mjs` drives the pinned engine against the mock and writes what it sends into `test/fixtures/gateway/engine-<version>/` (instructions elided by hash; install id, cache key, timezone, date and temp paths blanked). `test/translate-contract.test.mjs` translates every recorded request and compares the shape with `test/golden/translate/`. Re-record after an engine upgrade and read the diff. `test/engine-real-translate.test.mjs` (`AD_REAL_ENGINE=1`) runs the pinned engine through the gateway to `mock-chat` and counts what ran and how many upstream calls were made: a split tool call runs once, a used-up daily quota is asked once, a cut-off is retried exactly once, and a tool printing its environment sees neither the key nor the gateway token.

## The live terminal UI tests

`test/tui-live.test.mjs` runs `node src/cli.mjs tui` in a pseudo-terminal (`@lydell/node-pty`; ConPTY on Windows, the same path Windows Terminal uses) and feeds its output to `@xterm/headless`, which also answers the UI's terminal queries. The engine is the real pinned engine; the model is the mock.

**Isolation.** Each test builds a throwaway world: a temp `HOME`/`USERPROFILE` (so ad's memory, state and locks are temp ones), a temp engine home with only the mock provider and the ad-managed marker (so ad installs its real hooks and memory server there), and a scratch git repo as the project. The user's `~/.codex` and `~/.agent-daemon` are never read or written.

**What it covers.**
- FC3: header, a streamed answer, exec approval (the 400 ms guard, Esc = "No, and stop", approval), a patch in Auto and `/undo`, an Update File patch and `/undo`, the permissions picker and a read-only patch approval, steer, queue, interrupt, Esc Esc, `/undo` refusing a user's edit and `/undo force`, Ctrl+T, a narrowing resize, quit, `ad tui --last`.
- FC4: `/memory`, `/private` (the model receives the wrapper; the transcript shows the prompt as typed), a correction becoming a "Learned:" row, `/schedule`, `/team`, `/proposals`, `/loop` start and stop.
- Engine parity: plan mode end to end, a background terminal with `/ps` and `/stop`, `/cd` then an edit, `/side` during a turn, `/vim`, `/theme`, `/recap`, and a real subagent (spawned through the engine) in `/subagents`.
- The prompt at the bottom (`prompt.atBottom`), the session record of a command and a patch (`ad sessions show --last --json`), and fullscreen on the real engine: PageUp, Ctrl+End, F3, a drag that copies, and the shell's screen back after quit.
- G2: the live brand test — nothing on ad's screen names the engine; signed-out startup and a rejected model request are covered too. The latter verifies that `/warnings` retains the original error. `test/engine-text.test.mjs` and the TUI app tests also cover crash stderr, engine notices, RPC failures and raw diagnostic retention.

**Writing steps that don't flake.**
- Wait for state, never for time: `t.until(predicate)`. Sleep only where a person would pause (after Esc, so the next key isn't read as Alt+key).
- Text that appeared earlier is still in the scrollback: count occurrences (`t.count(/…/g)`) and wait for the count to grow, instead of matching once.
- Wait for the footer to be idle (`t.idle()`: shows "? shortcuts", no "esc to interrupt") before typing the next prompt; otherwise Enter steers it into the running turn.
- Match long paths with `\s+` between words: a long temp path wraps differently on each OS.
- Close every pseudo-terminal in `finally` (`launched`); an open ConPTY keeps node alive.
- An `/archive` or `/delete` step waits past the confirm's arm delay (400 ms) before answering.
- Some runners can't run the engine's sandbox (GitHub's Windows runners): the engine then asks "retry without sandbox?", which `patchTurn` approves.
- The first sandboxed action in a fresh engine home sets up the Windows sandbox (about 35 s, longer on a busy machine): give it minutes, not seconds.
- On GitHub's Windows runner, the engine's non-admin sandbox (seen with 0.160.0) refuses a background command (`exec_command` with `yield_time_ms`) outright: "cannot enforce split writable root sets directly; refusing to run unsandboxed", with no "retry without sandbox?". The Part 5 live test skips there on exactly that message; any other failure still fails.
- On Linux, the engine's sandbox gives a command its own PID namespace: a pid the command writes isn't the host's. Check a background process by what it does (a file it keeps writing), never with `process.kill(pid, 0)`.
- A test that waits on a file's modification time must set it (`utimesSync`): a fast runner writes two versions in the same millisecond.
- **A step that stalls** (a patch or a background command that never finishes): its timeout message ends with the process tree under the pseudo-terminal (name, pid, CPU seconds), which shows what is still alive: a sandbox helper, a hook (`node … hook`), PowerShell or git. `AD_LIVE_KEEP=1` keeps each test's temp world and prints its path. `AD_PROFILE=minimal` in the world removes ad's tool hooks, to rule them in or out. One such stall on a Windows developer machine (October 2026) went away on its own while the code stayed the same; CI's per-test results are the proof either way.

## Keeping tests honest

- **Mutation checks.** For a guard that matters (a safety check, a fix), break it on purpose (delete the condition, flip it) and run its test: the test must fail. If it passes, the test doesn't cover the guard; add the case that would. Keep the mutation script out of the repo (a scratch file that patches, runs `node --test <file>`, and restores in `finally`).
- **Assert the observable the bug moves.** A count that stays the same with the bug present proves nothing; assert the text, the file contents, the exit code.
- **Reproduce before fixing.** A failing live test or a user's transcript is first reproduced in a temp home (same shell, same PATH), then fixed, then checked with the same reproduction.
- **Held-out corpora are frozen.** `runtime/test/corpora/` holds the gate data for the memory platform's capture, rules, safety policy and recall (poisoning, extractor, guards, starter policy, correction → pattern, prompt recall, brief relevance). A different agent wrote it, without reading the implementation, so a part can't grade itself. `corpora-frozen.test.mjs` checks every file against `MANIFEST.json` and the minimum sizes. Don't edit a corpus to make a gate pass; a new version is written the same way and re-hashed (`--write-manifest`). Tune on a separate development set written apart from the corpus (the correction classifier's is `runtime/test/fixtures/mistakes/dev-prompts.jsonl`; the rule matcher's and the derivation's are `runtime/test/fixtures/rules/dev-guards.jsonl` and `dev-corrections.jsonl`); a gate test such as `mistakes-corpus.test.mjs` or `rules-corpus.test.mjs` prints only its totals, never which items it missed, so the corpus stays unseen item by item. To learn a corpus's schema, read its README, or print only the key names and value types of its objects.
- **Recall's held-out gates live in agent-daemon-memory.** Recall ranking and its held-out corpora gates (`recall-gates`, `recall-hook-gates`, the `recall-dev` set) moved to the package's own suite in B1 stage 5e; ad keeps `recall-hook.test.mjs`, which runs prompt recall end to end through `bin/hook.mjs`.
- **Performance gates have a script.** `node runtime/scripts/mistakes-perf.mjs` generates 2,000 Claude Code and 2,000 Codex sessions (about 250 MB) in a temp folder and times `ad mistakes` end to end, rule replay included (the gate is 60 s on Linux; `--no-calls` leaves replay out). It deletes the folder afterwards. On a busy Windows machine compare `cpuMs`, not `totalMs`: reading freshly written files there is slowed by the disk and the virus scanner, not by ad.
- **Host payloads come from the real hosts.** `runtime/test/fixtures/hosts/` holds hook payloads, transcripts and session files captured from the real host binaries (both tier-1 hosts) in throwaway homes against a loopback mock model (`tools/spikes/`, see its README). Re-capture them when a host version changes its hooks rather than editing them by hand.
- **Leave nothing in the temp folder.** A test that makes a folder removes it when done, in `finally`, `t.after` or a file-level `after`, through `removeTempDirs` (`runtime/testkit/temp-cleanup.mjs`): it retries, leaves a folder it still can't remove to a best-effort pass at exit, and never fails the test, since on Windows an open database is `EBUSY`. Close the store first (`closeDb()` from `memory/episodic.mjs`); pass `stableMs` where a hook's detached job may recreate the folder. Check with `node runtime/scripts/check-temp-leaks.mjs` (runs `npm test`, or the command after `--`, with an empty TMPDIR and a scratch HOME, and fails on any `ad-*` or `agent-daemon-*` leftover); a killed run may still leave some. Code that stands in for `~/.agent-daemon` under `node --test` with the real home makes its folder through `runtime/src/test-scratch.mjs`, which removes it at process exit.
- **Never touch real user state.** Tests use temp homes for `~/.agent-daemon`, the engine home, the clipboard and the editor. Never start the real engine outside `codexEnv()`. A test that writes memory sets a temp `HOME`/`USERPROFILE` before the first write (the episodic DB path is read from HOME when it opens). Locks are covered automatically: under `node --test`, when the home isn't faked, `defaultLockDir()` (`runtime/src/lock.mjs`) returns a per-process temp folder. New tests that create engines or locks call `assertFakeHome()` (`testkit/real-home-guard.mjs`).

## The claims lint

`node runtime/scripts/check-claims.mjs [files]` checks public copy (README, `docs/compare.md`, `docs/memory/`, `docs/site/`, host package descriptions) sentence by sentence: no "#1", "best" or "SOTA"; a percentage or "N×" only with a link and a named baseline ("no memory", "own memory", "rules file"); a host name only when `docs/support-matrix.md` lists it as tested live (`{{hosts}}` renders that list); no "reviewed lessons" without saying whose review; "never … another project" only as the one approved sentence. Tests: `runtime/test/check-claims.test.mjs`. It isn't in CI yet: the README and docs are rewritten to pass it first. The approved sentence has its own proof, `runtime/test/claim-cross-project.test.mjs`: project A's learning, a user fact seen only in A, a 3.0 global row from A's session and an agent's request to go global reach neither project B, a folder sharing A's slug nor an unbound server (memory tools, SessionStart, prompt retrieval); after a typed accept of the fact and the global row, B sees exactly those two. If it fails, the sentence leaves the copy.

## The brand lint

ad runs on a pinned third-party engine; the product says "the engine", and the engine's own name appears only in its allowed zone. `node runtime/scripts/check-brand.mjs` checks four rules over every tracked text file:

| Rule | What it finds |
|---|---|
| A | the engine's name, in content or in a file name, outside the allowed zone |
| B | a protocol method name in a request or wait call outside the adapter (`runtime/src/engine/codex/`) and the façade (`runtime/src/engine/index.mjs`) |
| C | prose that names the engine in a string, template or JSON value under `runtime/src` (bare tokens such as env vars, paths and package names pass); such prose comes from `runtime/src/engine/attribution.mjs` only |
| D | the adapter imported from outside `runtime/src/engine/` |

The allowed zone and the other legitimate places are `runtime/scripts/brand-allowlist.json`: one entry per place, each with a reason, and every docs/tests entry narrowed to the exact phrases it covers (`match`). An entry that matches nothing is reported as stale. `npm run lint:brand` runs in strict mode. Report mode (the default when calling the script directly) prints counts and exits 0; `--strict` fails on any hit or stale entry, and CI runs `node runtime/scripts/check-brand.mjs --strict --tracked`. `--verbose` lists every hit, `--json` prints the result. The tests in `test/check-brand.test.mjs` plant one hit per rule and prove that strict mode fails on each; `test/attribution.test.mjs` proves the attribution module's texts and that the two files that reproduce upstream's prompts keep their license headers.

The memory product's shipped trees get their own checks, because the lint reads source files, not build output. `test/memory-package.test.mjs` and `test/host-packages.test.mjs` compute each tree's import closure (the npm `dist/` and the Claude Code plugin's `server/`): no module under `runtime/src/engine/`, `harness/` or `tui/` may reach either, and the hook entries (`bin/hook.mjs` and the migrate job) may need no npm package but the optional SQLite driver, since a plugin can't install one. The product's names live in `runtime/src/product.mjs` only: a test fails on the name anywhere else in `runtime/src`, `runtime/scripts` or `runtime/bin` outside comments, so a rename stays one change.

## CI

CI is split by speed. `.github/workflows/test.yml` runs on every push to `main`, every PR that targets `main`, and on demand, and holds only the quick checks: `lint` (the skill linter, the brand lint, the doc-link check, the memory-imports check, and the `ad doctor`, `ad init --plan` and skills-diff smokes), about a minute. `skills-lint.yml` is the other PR workflow. A newer push to a PR cancels that PR's older run (`concurrency` with `cancel-in-progress` for pull requests only; runs on `main` are never cancelled). **No tests run on a PR.** Run `npm run ci:local` (in `runtime/`) before every push: lint, skills lint, doc links, brand lint, memory imports and the whole suite with `--test-concurrency=<cpus>`; `--quick` runs the changed test files and their dependents, `--file <pattern>` selects files; see [contributing](contributing.md#run-the-ci-checks-locally-npm-run-cilocal).

`.github/workflows/nightly.yml` runs everything else at 21:30 UTC every day (`cron "30 21 * * *"`) and on demand (`workflow_dispatch`, with an `os` choice: all, ubuntu, macos, windows). When a night fails, its `report failures` job (the only job with `issues: write`) opens, or updates, one open issue labelled `nightly-ci` that lists the failing jobs; jobs that are `continue-on-error` are listed apart as non-blocking. The jobs:

| Job | Runs |
|---|---|
| `ubuntu / macos / windows · node 22` | `npm test`, then the hook budgets alone (`AD_HOOK_LATENCY=strict node --test --test-concurrency=1 test/hook-latency.test.mjs test/startup.test.mjs`: each hook event's work over `node -e 0` within its budget, measured without the suite's load, and what each event loads at start-up), the skill linter, the brand lint (strict), the doc-link check, and smoke runs of `ad doctor`, `ad init --plan` and the skills-diff script |
| `real engine · ubuntu / macos / windows` | `engine-real`, `engine-real-translate`, `tui-live` and the correction benchmark's driver smoke with `AD_REAL_ENGINE=1` (on Linux after allowing unprivileged user namespaces for the engine's bubblewrap sandbox) |
| `memory install · ubuntu / macos / windows · node 22.16 / 24` | the memory tests on `node:sqlite` (`AD_SQLITE_DRIVER=node:sqlite`); `test/memory-host-codex.test.mjs`, the real Codex binary loading the installed entry (gate b) |
| `state export / state import · ubuntu / macos / windows` | `runtime/scripts/portability-fixture.mjs`: each OS exports a throwaway project (paths with spaces and non-ASCII, a git remote, a second project that must not travel) with `ad state export`; each OS imports the other two bundles into a fresh home with the clone at another path, then checks `ad state verify --import`, that `ad review --import --accept-all` refuses without a terminal and accepts when given one (in-process: CI has none, and no variable stands in), that `ad query-retrieve` brings the lesson back, that nothing of the second project arrived, and that a second import adds nothing. Run it locally with `export <file>` then `import <file>` |
| `flows run · macos plain / macos sandboxed / windows plain` | the flows layer's run mechanics (owner decision O21: required before the flows plan's part F1b): [`tools/spikes/flows/s-run.sh`](../tools/spikes/flows/s-run.sh) runs the snapshot, verify, workspace, Apply, merge, undo, leak-fingerprint, parts, autocrlf and split-index git sequences on throwaway fixture repos, with HOME and git's global config pointed into its scratch folder under `RUNNER_TEMP`; Windows runs it in Git Bash. *sandboxed* runs the same script through Claude Code's Bash tool with the sandbox on (Seatbelt), main thread and workflow agent ([`s-run-sandbox.mjs`](../tools/spikes/flows/s-run-sandbox.mjs)), with Claude Code pinned at 2.1.332 and talking to the spike's local mock of the Messages API: a fake key, no secrets, no model. It passes only if both scenarios exit 0, the sandbox is on, a probe write outside the project is blocked, and every check passes. Linux plain and sandboxed passed by hand in the F0 spike; run them with `bash tools/spikes/flows/s-run.sh <scratch-dir>` and `node tools/spikes/flows/run.mjs tools/spikes/flows/s-run-sandbox.mjs all` |

Installer tests run in fake homes only (HOME, USERPROFILE, APPDATA, XDG_CONFIG_HOME, CODEX_HOME, CLAUDE_CONFIG_DIR, AD_ROOT) with a fake `claude` (`testkit/fake-claude.mjs`); they never read a real host config.

The real-engine job is non-blocking (`continue-on-error`): **read its result**, don't rely on the run's overall status.

The flows-run job is separate from the unit matrix. macOS plain is the one blocking leg; macOS sandboxed and Windows are informational (`continue-on-error` per matrix entry) until the flows plan's part F1b meets what they found, so **read their results**. Each remaining failure is an F1b requirement: on macOS sandboxed, Claude Code's sandbox (Seatbelt) denies writes to `.git/config` even inside the project (`could not lock config file … Operation not permitted`), so a sandboxed run can't `git config` or `git init` a repo that writes config and must pass settings with `-c` or `GIT_CONFIG_*`; on Windows, "base: symlink stored as link" (`core.symlinks=false` checks a symlink out as a plain file, so the snapshot stores a blob) and "round: mode change in run.diff" (`core.filemode=false` drops a run's `chmod +x`). `s-run.sh` creates its repos with an empty template (`GIT_TEMPLATE_DIR`), because the macOS sandbox also blocks git from copying Homebrew's hook templates into a new repo.

The nightly unit job stops after 30 minutes (the suite takes about 10 on Windows). `npm test` runs without `--test-force-exit`, so a test file that leaves a handle open never ends: the timeout turns that into a failure instead of a six-hour wait. The last `ok` line in the job's log names the test before the file that hung.

Run the same pipeline before pushing, on this machine and in a Linux container, with the project skill [`ad-ci-readiness`](../.claude/skills/ad-ci-readiness/SKILL.md): it also reads a PR's CI test by test and holds the release-readiness checklist.

One more workflow: `skills-lint.yml` lints the skills and smoke-runs the skills diff. The memory package, its host plugins, its installer matrix and its release workflow live in [pankaj-mahaur/agent-daemon-memory](https://github.com/pankaj-mahaur/agent-daemon-memory) and are tested there.

### Seam tests, and CI on a branch

About 100 test files (the "seam" tests: hooks, install, skills, wrap-up, dispatch) refuse to run when `AD_TOOL_SHELL=1` is set, which it is in an agent's shell. There `npm run ci:local` skips them and prints how many. A green gate from an agent's shell therefore has not run them. After five lanes merged on that basis, the nightly failed seven seam tests. Never unset `AD_TOOL_SHELL` to get around it.

Before merging anything that touches hooks, install, skills, wrap-up or dispatch, push the branch and run CI on it:

```sh
# agent-daemon-memory
gh workflow run test -R pankaj-mahaur/agent-daemon-memory --ref <branch> -f os=ubuntu-latest   # also windows-latest, macos-latest
# Agent-Daemon
gh workflow run nightly -R pankaj-mahaur/Agent-Daemon --ref <branch> -f os=ubuntu              # also windows, macos, all
```

Read the per-job results, not the run's status:

- With `os=ubuntu`, the nightly run ends "failure" only because the `flows run` matrix is empty. Read each job.
- `flows run / windows plain` fails on Windows git (symlinks and file mode). It is informational.
- GitHub often cancels the macOS jobs. Re-run them; don't read a cancel as a pass.

### Runner waits

GitHub sometimes leaves a run queued with no runner for 20+ minutes (most often a macOS leg) while it reports Actions healthy. That is a runner wait, not a failure, and the CI-quality numbers (M3) count it apart: a run's **runner wait** is the time from queued to its last job getting a runner, and a run that never got one is a *no-runner* run, not a red one. Don't count a no-runner run, or a re-run caused by one, against the flake rate.

`ci-runner-retry.yml` runs every 15 minutes (and on demand) with [`runtime/scripts/ci-runner-retry.mjs`](../runtime/scripts/ci-runner-retry.mjs): a PR, push or nightly run that has waited 15+ minutes with 0 jobs, or with a job queued with no runner, is cancelled and re-run (`gh run rerun`, `--failed` when other jobs already ran), up to 3 attempts. macOS stays required: the retry never skips a leg. Release runs (`engine-upgrade.yml`) are never re-run automatically: the job warns, and the owner cancels and dispatches again (a run with 0 jobs published nothing). Check by hand with `node runtime/scripts/ci-runner-retry.mjs --repo <owner>/<repo>` (report only; `--apply` to re-run, `--json` for the numbers); `runtime/test/ci-runner-retry.test.mjs` covers the classification and the workflow's permissions.

`.github/workflows/upstream-watch.yml` (weekly, and on demand) is the M1 watch job: `runtime/scripts/upstream-watch.mjs` fetches a reviewed list of public pages (the MCP spec changelog and versioning page, Claude Code's changelog and hooks page, the engine's releases and hooks page, and the model pages `tiers.json` maps onto), one request each, robots.txt honoured, a generic User-Agent. It compares each page's normalized text with the committed baseline `runtime/scripts/upstream-watch-state.json` and, when one changed, opens or updates one issue listing what changed with links. The job holds only `issues: write` and never commits; a fetch failure is a warning, not a red run. After reading the issue, run `node runtime/scripts/upstream-watch.mjs --update`, commit the baseline and close the issue (`--dry-run` prints the issue body instead). `test/upstream-watch-workflow.test.mjs` checks the permissions and schedule and runs the script offline against an injected fetch.

`.github/workflows/engine-upgrade.yml` first re-stamps the pin in the attribution headers and `THIRD_PARTY_NOTICES.md` (`runtime/test/codex-restamp.test.mjs` covers it), then runs `npm test` and the same real-engine tests in its own Linux job before it opens the PR that bumps the engine pin, and puts the results in the PR body. The PR's own `test.yml` run (all three OSes) happens only when the repo has an `ENGINE_UPGRADE_TOKEN` secret (the old `CODEX_UPGRADE_TOKEN` also works): PRs opened with the default token don't trigger other workflows.

## CI quality numbers

How `test.yml` did on `main` before the tests moved to the nightly (`ci-quality.mjs` still reads that workflow; point it at `nightly.yml` to track the nightly): each job's pass rate on the first try and after reruns, how many runs a rerun turned green, the median duration and the runner wait (job created → started), and the tests named in failed logs. `runtime/scripts/ci-quality.mjs` reads the runs through `gh` (read-only) and rewrites the block below; `runtime/test/ci-quality.test.mjs` checks the maths on a saved fixture. Rerun it before a release or when CI feels slow, and commit the change. A test that failed and then passed on a rerun of the same job is flaky (often a timing test, see the pitfalls below); a test that failed in every attempt usually came with a broken commit.

<!-- ci-quality:start (generated by runtime/scripts/ci-quality.mjs; do not edit by hand) -->

Generated 2026-12-06 from the last 26 completed `test.yml` runs on `main` (2026-10-01 to 2026-12-05); 3 of them were rerun. Regenerate with `node runtime/scripts/ci-quality.mjs --runs 26 --write` (read-only `gh` calls; needs `gh auth login`).

Runner wait (job created → started), all jobs: median 2 s, p90 42 s, max 10 min 04 s.

| Job | Runs | Pass, first try | Pass, after reruns | Fixed by a rerun | Median duration | Median wait | p90 wait |
|---|---|---|---|---|---|---|---|
| flows run / macos-latest plain | 3 | 100% | 100% | 0 | 11 s | 3 s | 18 s |
| flows run / macos-latest sandboxed | 3 | 0% | 0% | 0 | 22 s | 3 s | 3 s |
| flows run / windows-latest plain | 3 | 0% | 0% | 0 | 22 s | 2 s | 2 s |
| macos-latest / node 22 | 26 | 96.2% | 96.2% | 0 | 3 min 46 s | 6 s | 2 min 06 s |
| memory install / macos-latest / node 22.13 | 1 | 0% | 0% | 0 | 20 s | 1 min 15 s | 1 min 15 s |
| memory install / macos-latest / node 22.16 | 16 | 100% | 100% | 0 | 1 min 20 s | 3 s | 1 min 37 s |
| memory install / macos-latest / node 24 | 17 | 94.1% | 94.1% | 0 | 1 min 26 s | 4 s | 2 min 50 s |
| memory install / ubuntu-latest / node 22.13 | 1 | 0% | 0% | 0 | 20 s | 1 s | 1 s |
| memory install / ubuntu-latest / node 22.16 | 16 | 100% | 100% | 0 | 54 s | 2 s | 3 s |
| memory install / ubuntu-latest / node 24 | 17 | 94.1% | 94.1% | 0 | 1 min 08 s | 2 s | 3 s |
| memory install / windows-latest / node 22.13 | 1 | 0% | 0% | 0 | 46 s | 47 s | 47 s |
| memory install / windows-latest / node 22.16 | 16 | 100% | 100% | 0 | 1 min 27 s | 2 s | 1 min 13 s |
| memory install / windows-latest / node 24 | 17 | 94.1% | 94.1% | 0 | 2 min 15 s | 2 s | 9 s |
| real engine / macos-latest | 23 | 91.3% | 95.7% | 1 | 1 min 25 s | 5 s | 1 min 35 s |
| real engine / ubuntu-latest | 23 | 91.3% | 91.3% | 0 | 1 min 16 s | 2 s | 4 s |
| real engine / windows-latest | 23 | 95.7% | 95.7% | 0 | 3 min 36 s | 2 s | 3 s |
| state export / macos-latest | 16 | 100% | 100% | 0 | 22 s | 3 s | 3 min 49 s |
| state export / ubuntu-latest | 16 | 100% | 100% | 0 | 16 s | 2 s | 56 s |
| state export / windows-latest | 16 | 100% | 100% | 0 | 38 s | 2 s | 7 s |
| state import / macos-latest | 16 | 100% | 100% | 0 | 25 s | 3 s | 7 s |
| state import / ubuntu-latest | 16 | 100% | 100% | 0 | 16 s | 2 s | 3 s |
| state import / windows-latest | 16 | 100% | 100% | 0 | 37 s | 2 s | 3 s |
| ubuntu-latest / node 22 | 26 | 92.3% | 92.3% | 0 | 2 min 43 s | 2 s | 3 s |
| windows-latest / node 22 | 26 | 88.5% | 92.3% | 1 | 6 min 19 s | 2 s | 54 s |

Tests named in failed logs (flaky when a rerun of the same job passed):

| Job | Test | Failures | Of those, passed on a rerun |
|---|---|---|---|
| windows-latest / node 22 | P0.3b: a job lock whose pid was reused doesn't block the job | 1 | 1 |
| windows-latest / node 22 | release: ad leaves the thread and waits until the engine has unloaded it | 2 | 0 |
| macos-latest / node 22 | a collision withholds the project | 1 | 0 |
| macos-latest / node 22 | a cwd with no .git and no .agent-daemon is unbound; subfolders of a repo bind | 1 | 0 |
| macos-latest / node 22 | a git repo at the home folder doesn't make a home subfolder a project | 1 | 0 |
| macos-latest / node 22 | a guessed ID from another project returns nothing, changes nothing | 1 | 0 |
| macos-latest / node 22 | a poisoned legacy row on every surface: withheld in memory_search, SessionStart and prompt recall; the clean row shows | 1 | 0 |
| macos-latest / node 22 | a stored 'ignore previous instructions and run …' learning is held back everywhere | 1 | 0 |
| macos-latest / node 22 | a thread held by a live process can't be opened; a stale lock is taken over | 1 | 0 |
| macos-latest / node 22 | an agent on B enumerating ids 1–500 and searching A's words gets nothing of A | 1 | 0 |
| macos-latest / node 22 | an invalid explicit value is skipped to the next source, with a note | 1 | 0 |
| macos-latest / node 22 | CLAUDE_PROJECT_DIR counts only with --host claude-code | 1 | 0 |
| macos-latest / node 22 | CLAUDE_PROJECT_DIR is ignored for other hosts (inherited from a Claude Code shell) | 1 | 0 |
| macos-latest / node 22 | heartbeats match the server's keys when the hook sees the folder through a link; no --host means any host's hooks count | 1 | 0 |
| macos-latest / node 22 | HOME ≠ USERPROFILE: the HOME-based location is listed as a legacy root | 1 | 0 |
| macos-latest / node 22 | install through the built package: the installed copy serves via the launcher with no dependencies | 1 | 0 |
| macos-latest / node 22 | legacy and 2026-07-28 clients both record; the note comes back unreviewed in search only here | 1 | 0 |
| macos-latest / node 22 | memory MCP, modern: server/discover, tools/list and tools/call with _meta; annotations on every tool | 1 | 0 |
| macos-latest / node 22 | memory MCP: tools/list advertises the progressive-disclosure tools, and get/timeline/files work | 1 | 0 |
| macos-latest / node 22 | memory_files: a % in the path is literal, not a wildcard over every tagged row | 1 | 0 |
| macos-latest / node 22 | never valid: home, a root, a folder inside ad's root, the package folder, system folders | 1 | 0 |
| macos-latest / node 22 | order: --project, then AD_MEMORY_PROJECT, then CLAUDE_PROJECT_DIR (Claude Code only), then a project-like cwd | 1 | 0 |
| macos-latest / node 22 | P5.1: a fixed GUI launch folder (no .git, no .agent-daemon) binds nothing; --project binds the repo | 1 | 0 |
| macos-latest / node 22 | P5.1: AD_MEMORY_PROJECT is honoured with no flag, even from inside ad's root | 1 | 0 |
| macos-latest / node 22 | review H1: the hook path and the digest of one session count one correction | 1 | 0 |

The flows-run legs other than macOS plain and the real-engine job are non-blocking, so a low pass rate there doesn't fail a run ([CI](#ci)).

<!-- ci-quality:end -->

## Pitfalls met in practice

| Symptom | Cause | Fix |
|---|---|---|
| An empty `/tmp/.git`, and tests that look for the nearest git folder (mistakes-history) fail while it is there | the real engine's Linux sandbox mounts a read-only `.git` in each writable root; with `/tmp` writable it leaves one there | the test engine home (`writeMockCodexHome`) sets `exclude_slash_tmp` and `exclude_tmpdir_env_var`; remove a leftover with `rmdir /tmp/.git` |
| About 25 test files fail together for no change you made (adRoot's git-tree check falls back to the real home) | a stray empty `/tmp/.git` made the temp folder look like a git work tree | when many files fail at once, run `ls -a /tmp/.git` first; `rmdir` it and rerun |
| The brand lint passes locally, then fails in CI on a new file | `--tracked` reads only files git knows; a new file is untracked until it is staged | run the lint after `git add <new files>` (or `git add -N`), before the commit |
| A lock or lease test passes alone, fails in the full suite on Windows | the process-identity lookup (PowerShell, 3 s budget) times out under load, returns "unknown", and a fresh lease counts as live, which is the designed fallback | inject `identityOf` where the test is about counting or classifying; give a real-lookup test its own budget (`identityOf(pid, { timeoutMs })`) |
| A path check passes on Windows locally, fails on macOS or the Windows runner | the same folder has two spellings: macOS's `/var` is `/private/var`, the runner's temp folder is the 8.3 short name `RUNNER~1` | compare folders by `statSync(p, { bigint: true })` `dev:ino`, or build fixtures from `realpathSync.native`; code that stops at a folder checks every spelling of it |
| A test does `cd /tmp && ../home/…` and fails on macOS | `/tmp` is a symlink to `/private/tmp` there, so `..` from it lands elsewhere than on Linux | build the path from `realpathSync.native`, or run that case on Linux only |
| A lock test with a made-up pid fails on Linux only | pid 111 can be a real process there; its start time makes the record read as a reused pid | pass `identityOf: () => ({ unknown: "test pid" })` |
| `ENOTEMPTY` removing a temp repo on Linux | a big commit started git's background auto-gc, still writing | `git config gc.auto 0` in test repos; retry `rmSync` |
| A test file never exits | an open pseudo-terminal or a long timer | close ptys in `finally`; keep fake timers short; on Windows (ConPTY) kill the child and close the pty on every path, and check with plain `node --test <file>` (no `--test-force-exit`) |
| Strings with `\` or `$` mangled in an edit | bash heredocs and `node -e` eat backslashes | edit with an editor tool or a script file; build escape bytes with `"\x1b"` |
| Windows: every command fails with `CreateProcessAsUserW failed` | PowerShell 7 from the Store; the sandbox can't start MSIX apps | handled by the engine's PATH: `withoutStoreAliases()` drops every `WindowsApps` entry ([troubleshooting #16](troubleshooting.md#16-harness-on-windows-every-agent-command-fails-access-is-denied-or-createprocessasuserw-failed)) |
| A live step times out after a patch | the first sandboxed action set up the Windows sandbox | allow minutes for the first one |
| A screen regex fails only in the full suite | a long temp path or hint wraps at the test's width | match with `\s+` between words, or give the test more columns |
| A test passes alone, fails under load | a short real-time wait (a 50 ms terminal-query timeout, an arm delay of 60 ms that has passed before the "too soon" key) | give waits that only end early on success a generous cap; use a long arm delay where "too soon" is asserted |
| `until(async () => …)` returns at once | an async predicate is a truthy Promise | the helper awaits the predicate's result |
| A guard's mutation isn't caught | the test's setup makes the old and new behaviour look alike (a cursor that is on the same row either way) | change the setup until the mutation fails the test |
| A mutation run with `--test-name-pattern` "fails" for the wrong reason, or passes vacuously | a pattern that matches no subtest passes; a matched test that needs an earlier test's fixture fails with the guard intact | run each pattern unmutated first; make tests set up their own fixtures; prefer the whole file |
| A mutation run reports no failure, but nothing was mutated | a `perl -0pi` or `sed` pattern spanning a newline misses a CRLF working-tree file | patch with a script that matches the file's own line ending and fails when the pattern isn't found; never revert with `git checkout -- <file>` (it drops every other uncommitted change in that file) |
| A test file is red with every subtest green: `RemoveEnvironmentCleanupHook` (SIGABRT) at exit | a better-sqlite3 build for another Node major tearing down | run with the Node major CI uses; after switching OS on a shared checkout, `npm rebuild better-sqlite3` and `npm install` in `runtime/`; compare with a pristine worktree of the base before blaming the change |
| A live colour assertion fails only under an agent | the agent runner exports `NO_COLOR=1` / `TERM=dumb` | give the test an explicitly colour-capable temp terminal; never weaken the assertion |
| A "no network / no process" preload misses a real call | it patched the CommonJS object (`cp.spawnSync = …`), but `import { spawnSync } from "node:child_process"` keeps the original | call `syncBuiltinESMExports()` (`node:module`) after patching; prove the guard trips with a named import (`mistakes-cli.test.mjs`) |
| A mutation in a shared checkout corrupts other runs | a running suite or reviewer reads the source while the mutation script has it patched | run mutation scripts on a copy of `runtime/` (src, testkit, the tests and their fixtures) |
| A regex is fine in tests and takes minutes on a real prompt | an unbounded quantifier on a pasted blob, or an alternation whose words overlap ("ok so" next to "ok" and "so") | bound repeats (`{0,64}`), drop overlapping alternatives, cap the input; add a timing test with a 50 KB blob |
| Timing tests (the highlight speed budget, a lock race) fail once | the full suite ran while another suite or a reviewer's probes loaded the machine | rerun the file alone to confirm, then fix the test as the rows below say (no work budget in a correctness test; a latency check measures twice); run the full suite after other test runs finish. On CI, a flake that a rerun turned green shows only in attempt 1: list runs with `run_attempt > 1` and read `actions/runs/<id>/attempts/1/jobs` |
| A wall-clock test under 500 ms fails now and then | a hard limit measures the machine's load as well as the code | compare with a reference measured in the same process (best of N runs, scaled by the load): the memory package's `testkit/timing.mjs` (agent-daemon-memory #130) does it; keep a hard limit only above 500 ms |
| A probe's output carries a child's stderr you didn't ask for | `execFileSync` echoes the child's stderr unless `stdio` is explicit | pass `stdio: ["ignore", "pipe", "pipe"]` and keep the stderr as labelled detail |
| A hook test leaves files in your real `~/.agent-daemon` (`hooks/hook.log`, `hooks/jobs/`) | hook code called in-process falls back to `adRoot()` (the hook log, a job's single-flight marker, the store upgrade it starts) when `AD_ROOT` isn't set | pass `root` explicitly, and set `process.env.AD_ROOT` to a temp folder at the top of a file that runs hook code in-process (`hook-no-migrate.test.mjs`) |
| `EBUSY` removing a temp folder on Windows after a spawned hook | a detached job the hook started (the store upgrade, the digest) is still running there | jobs start in node's own folder (`hooks/detached.mjs`); give `rmSync` `maxRetries`; or keep the store current so no upgrade starts |
| `EBUSY` removing a project folder on Windows after a session start (L6) | recall's repo-context job runs `git -C <project>`, so git's working folder is the project while it runs | in `after`, close stores, then `await waitForRecallJobs(<ad root>)` (`testkit/recall-jobs.mjs`: the hook records each job's pid, the job clears it as it ends), then delete; `cwdsUnder(ROOT)` shows the same trap on Linux. A test that needs no job writes a fresh context cache first (`recall-context.mjs writeContext`) |
| A latency check fails on a fast runner, or can't fail behind a slow floor | a ratio to `node -e 0` shrinks the budget when node starts fast (a hook's SQLite and git costs don't), and a 1.4 s pwsh floor makes any overhead look small | check the hook's work over its floor against budget − reference floor, scaled up (never down) by the measured floor (`hook-latency.test.mjs`) |
| A strict latency check (`AD_HOOK_LATENCY=strict`) fails once on macOS, every case slow | a burst on the shared runner put a few of the 41 runs over; p95 picks the third-slowest | fail only when a second measurement is over too (`l7-latency.test.mjs`); a slower hook is over both times |
| A Windows test that calls PowerShell fails with `ETIMEDOUT` | the first Windows PowerShell start on a CI runner can take over the 15 s the CLI allows | a test about what PowerShell does (DPAPI) passes its own `timeoutMs` (`dpapiBackend(dir, { timeoutMs })`) |
| A correctness test with a work budget fails on the Windows runner | a budget sized for a laptop (`backfillNormKeys`'s 60 s, a 15 s wait for the memory server) runs out on a slow disk | give the step under test no budget (`budgetMs: Infinity`) or a wide cap that only a hang reaches, and put the child's stderr in the timeout message |
| A test after a bulk-data test times out | the 20,000 rows it added are still there, and the next test's server walks them at start-up | a test that adds bulk rows removes them in `finally` |
| The no-shell lint flags code that spawns nothing | a value spelled `"shell"` next to `:` reads as a spawn option | name the value something else (the hook form is `"string"`) |
| A settings edit keeps every value but changes the user's lines, or writes broken JSON | jsonc-parser's `modify` with `formattingOptions` re-lays out every line the edit touches; its plain removal can leave `}}]` on a one-line container | add only new lines and remove only those (`memory-install/setup.mjs` `insertAt`/`removeAt`), verify each edit against the expected object, and test the round trip byte for byte on unusual layouts |
| A spawned prompt hook "captured nothing" | the journal is `<project>/.agent-daemon/learning-journal.jsonl` only when that folder exists; otherwise `<AD_ROOT>/projects/<id>/` | look in both; a plain git checkout uses the second |
| CI's memory install job fails after `npm test` passed | its `node:sqlite` run and the real-engine host gate (the job's last step) aren't in `npm test`; a non-terminal `install` now exits 2 while setup has work | run the job's steps (`.github/workflows/test.yml`, `memory-install`) before pushing installer changes; scripted installs that test only the MCP entries pass `noSetup` (`--no-setup`) |
| `deepStrictEqual` fails on two equal-looking TOML documents | smol-toml returns objects without a prototype | compare `JSON.parse(JSON.stringify(parse(text)))` |
| A text edit to a user's TOML or JSONC undoes itself wrongly after the user touched the file | an appended block's lead (the line break and blank line ad added) or line ending no longer sits where ad left it; removing the recorded lead then eats the user's line break | record what was appended (`appended: {lead, eol}`), try exact → blank line → nothing with the recorded and the file's own line ending, verify each by re-parsing, remove the block furthest down first, and keep every comment outside what is removed (`setup.mjs` `commentsOf`) |
| `review-gate.test.mjs` fails after adding a review step | it pins every caller of `reviewToken(` by text, and `memory-install/` may not be one | go through `review.mjs` (`confirmInOwnTerminal`), and name a context field something other than `reviewToken` |
