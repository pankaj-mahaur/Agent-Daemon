---
name: ad-ci-readiness
description: Use in the Agent Daemon repo before pushing to an open PR, before a release, and whenever CI fails — "CI check karo", "run CI locally", "check the CI/CD before pushing", "CI fail kyun hua", "is it production ready", "production readiness", "ready to merge?", "release readiness", "PR green hai?". Runs `npm run ci:local` (the gate before every push) on this machine plus a Linux container leg, reads the PR's CI (the real-engine job is non-blocking: read it per test), and runs the production-readiness checklist before a release.
license: MIT
metadata:
  author: agent-daemon
  spec: agentskills.io
  version: "1.2"
allowed-tools: Bash, Read, Edit, Write, Grep, Glob
disable-model-invocation: false
---

# CI locally, CI read properly, release readiness

GitHub runs only the lints on a pull request or push to `main` (`test.yml`: `lint`, plus `skills-lint.yml`). The tests run on your machine: `npm run ci:local` is the gate, before every push or PR. The full OS matrix (the old `test.yml` jobs) runs nightly from `nightly.yml`, so a feature branch's tests meet macOS and Windows only after the merge, or when you dispatch `nightly` by hand with an `os` choice. Before this split, a branch's tests met the three runners for the first time when the PR opened. On the 2.2.0 PR that surfaced two new live tests that failed only on CI runners (a wrapped macOS path, Linux's sandbox PID namespace) and a unit-test timing flake on Windows. Running the pipeline locally first, on two OSes, and reading CI per test turns those into fixes before the push instead of red runs after it.

It complements `ad-pre-push`: that one syncs docs, CHANGELOG, skills, memory and hygiene before every push. This one proves the code is ready (CI and release). Run `ad-pre-push` too.

## When to use

- Before pushing to a branch that has an open PR, and before opening one.
- When the PR's CI is red, or someone asks whether it's green or ready.
- Before a release (version bump, tag, GitHub release): the readiness checklist.

## Procedure

### 1. Run the gate on this machine

```bash
cd runtime && npm run ci:local               # lint, skills lint, doc links, brand lint, memory imports, the whole suite in parallel; exit 1 on any failure
npm run ci:local -- --quick                  # only the changed test files vs origin/main plus dependents by name
npm run ci:local -- --file <pattern>         # one test file or a few (`*` is a wildcard)
```

In an agent's shell (`AD_TOOL_SHELL=1`) it skips the seam tests that refuse to run there and prints how many: run them in your own terminal, or the nightly covers them. Never unset `AD_TOOL_SHELL`.

**A green gate from an agent's shell has not run the seam tests** (~100 files: hooks, install, skills, wrap-up, dispatch). Before merging anything that touches those, push the branch and run CI on it (details in `docs/testing.md`, "Seam tests, and CI on a branch"):

```bash
gh workflow run nightly -R pankaj-mahaur/Agent-Daemon --ref <branch> -f os=ubuntu     # or windows | macos | all
gh workflow run test -R pankaj-mahaur/agent-daemon-memory --ref <branch> -f os=ubuntu-latest   # memory repo
```

- GitHub often cancels macOS jobs: re-run them, a cancel is not a pass.

The same steps one by one (the old `test.yml` `test` job), from the repo root:

```bash
cd runtime && npm test                       # npm ci only if the lockfile changed: it wipes node_modules, and the global `ad` is npm-linked here
node runtime/scripts/lint-skills.mjs         # 0 errors; the ~22 warnings are old style notes on untouched skills
node runtime/scripts/check-brand.mjs --strict --tracked  # no hits or stale allowlist entries
node runtime/src/cli.mjs doctor              # non-zero is allowed; read each ✗ (see Gotchas)
S=$(mktemp -d); node runtime/src/cli.mjs init --profile security --plan --cwd "$S"; ls -A "$S"; rm -rf "$S"   # --plan writes nothing
node runtime/scripts/skills-diff.mjs --json  # must parse with a numeric `ours` and an array `net-new`
node runtime/scripts/check-doc-links.mjs     # links and duplicated sections
```

CI runs Node 22. To match it on a newer local Node, run a Node 22 with `AD_SQLITE_DRIVER=node:sqlite`: the checkout's better-sqlite3 is built for the newer Node.

The `engine-real` job (real Codex, mock model, real pseudo-terminal), in the background (15–20 min on Windows):

```bash
cd runtime && AD_REAL_ENGINE=1 node --test --test-concurrency=1 --test-force-exit test/engine-real.test.mjs test/tui-live.test.mjs
```

### 2. A Linux leg in a container

`node:22-alpine` is in the local Docker cache, so no new image is pulled. Ask before pulling one. The commit goes in as a tar, so the checkout is never touched:

```bash
git archive --format=tar HEAD | MSYS_NO_PATHCONV=1 docker run --rm -i \
  -v "$PWD/.claude/skills/ad-ci-readiness/scripts/ci-linux.sh:/ci.sh:ro" node:22-alpine sh /ci.sh
```

- It tests the last commit: commit first.
- It runs `npm ci`, the suite with `CI=true` (GitHub sets it, and the speed tests' budgets read it), lint and the smokes.
- It re-runs any test file that failed to load on its own, to show why.
- It doesn't run the real-engine job: Codex's sandbox needs privileges a plain container lacks.

### 3. Read the PR's CI, and the nightly, per test

A PR's checks are only `lint` and `skills-lint`. The nightly (`nightly.yml`, 21:30 UTC) holds the tests: a failing night opens or updates the issue labelled `nightly-ci`, which links each failing job (`gh issue list --label nightly-ci`). Dispatch it for one OS with `gh workflow run nightly.yml -f os=windows`.

```bash
gh run list --branch <branch> --limit 6 --json databaseId,headSha,status,conclusion,name
gh run view <id> --json jobs --jq '.jobs[] | "\(.name): \(.conclusion)"'
gh run view <id> --log-failed | grep -E "not ok [0-9]+ - " | sed 's/^.*Z //' | sort -u
```

- **`real engine / <os>` is `continue-on-error`.** The run can be green with it red. Read its failing tests every time.
- **New test or regression?** Compare with the previous PR's run for the same jobs (`gh run view <older id> --json jobs`). A test that never ran on CI before is a new-test problem.
- **A flake** is a test that fails, then passes on the next commit with no change to it. Fix its cause anyway (Gotchas): don't just re-run.
- **Flakes a rerun turned green** are only in attempt 1, and `gh run list --status failure` never shows them: list runs with `run_attempt>1` (`gh api repos/<o>/<r>/actions/workflows/test.yml/runs --jq '.workflow_runs[]|select(.run_attempt>1)'`), then read the first attempt's failed jobs from `actions/runs/<id>/attempts/1/jobs`. Check every job in the run, not only `<os> / node 22`.
- **A job's log:** `gh run view --job <id> --log` (the `actions/jobs/<id>/logs` API can return nothing). Grep `not ok|✖`, and skip passing tests whose names contain "not ok".

### 4. Production readiness (before a release)

- **Version, everywhere:** `runtime/package.json`, both `version` fields in `runtime/package-lock.json`, the README badge, and `CHANGELOG.md`:
  - an empty `## [Unreleased]`;
  - `## [X.Y.Z] — YYYY-MM-DD`;
  - the `[X.Y.Z]:` link at the bottom.

  Check with `node runtime/src/cli.mjs --version`.
- **Installs without dev packages:** `node .claude/skills/ad-ci-readiness/scripts/check-prod-imports.mjs`. Users run `npm install --omit=dev`, so an import of a devDependency in `runtime/src` breaks every install while every test passes.
- **Codex pin:**
  - `@openai/codex` must be exact in `package.json`.
  - `node runtime/scripts/codex-schema-snapshot.mjs --check` must say up to date.
  - `node runtime/scripts/codex-slash.mjs` regenerates `runtime/src/engine/codex/upstream-commands.json` from the pinned tag over `gh`. `git status` must stay clean.
- **Dependencies:** `npm audit --omit=dev` shows 0 vulnerabilities; `npm ls --omit=dev --depth=0` is clean.
- **The release diff** (`git diff origin/main...HEAD`):
  - no `console.log(`, `debugger;`, `TODO` or `FIXME` added in `runtime/src`;
  - no `.only` in tests;
  - no unexpectedly large files.
- **README:**
  - a top note for the version that links the release notes;
  - the feature bullets of the section the release changes (e.g. "Terminal UI");
  - docs that match the code (`ad-pre-push` step 2).
- **The experimental Codex API:** only the user-approved allowlist (`EXPERIMENTAL_ALLOWLIST`). The tests enforce it; a change needs the user's OK.
- **After the merge** (each step on the user's OK): CI green on `main`, then tag `vX.Y.Z` on the merge commit, then the GitHub release from that CHANGELOG section.

### 5. Report

One table per leg (this machine, the Linux container, the PR's CI per job), each failing test with its cause, then GO or NO-GO. Say plainly what wasn't run (macOS locally, the real engine on Linux). Push only on the user's OK.

## Gotchas met on CI runners

| Symptom | Cause | Fix |
|---|---|---|
| Many test files fail together, for a reason none of them shares | an empty `/tmp/.git` made `adRoot()`'s git-tree check fall back to the real home (about 25 files once) | `ls -a /tmp/.git`, remove it, rerun |
| A test that does `cd /tmp && ../home/…` fails on macOS | `/tmp` is a symlink to `/private/tmp` | no Linux path assumptions: use `realpathSync.native` |
| A wall-clock test under 500 ms is flaky | a hard limit measures load too | compare with a reference measured in the same process (best of N, scaled by load); see the memory package's `testkit/timing.mjs` |
| macOS live test: `timed out waiting for changed` with the text on screen | macOS temp paths are long (`/private/var/folders/…`) and wrap; `.*` stops at the line end | `\s+\S*`, or `[\s\S]*`, between words in a screen regex |
| Linux live test: a background process "not alive" though it runs | Codex's Linux sandbox gives commands their own PID namespace: the pid they write isn't the host's | check what the process does (a file it keeps writing), never `process.kill(pid, 0)` |
| Windows unit test fails once, passes on the next commit | a file's mtime compared in the same millisecond on a fast runner | set the mtime (`utimesSync`) |
| Windows: a child process exits 1 in a multi-process lock test (`providers-spend` "two processes × 50 charges") | `EPERM … open '….lock'`: an O_EXCL create of a lock file the other process is still deleting fails with EPERM, not EEXIST, and wasn't retried | `lock.mjs createExclusive`/`removeFile` retry on Windows; reproduce with 4 processes × 30 rounds and the children's stderr kept (2 processes rarely show it locally) |
| Windows live test: the command never ran | GitHub's Windows runners can't run Codex's sandbox. Codex either asks "retry without sandbox?" (a patch), or refuses outright: a background `exec_command` gets "windows unelevated restricted-token sandbox cannot enforce split writable root sets directly; refusing to run unsandboxed" (Codex's `unsupported_windows_restricted_token_sandbox_reason`) | approve the retry in the test; skip on exactly that refusal (Part 5 live does). Put the command's output in the mock reply so the log says which it was |
| A live test times out only on a fresh home | the first sandboxed action sets up the Windows sandbox (35 s to 2+ min) | wait minutes, not seconds |
| Test cleanup `ENOTEMPTY` on Linux/macOS (~11 s: the whole `rmSync` retry schedule), or its temp home reappearing after cleanup | a hook run in a temp HOME with no memory store starts the store upgrade as a detached job (hooks never migrate) and returns; the job outlives the hook and writes `episodic.db`, `locks/`, `hooks/hook.log` into the home being deleted. A retry only hides it | write a fresh `<home>/.agent-daemon/hooks/jobs/migrate.started` first (the single-flight marker, so no job starts) and set `AGENT_DAEMON_DISABLE_SWEEP=1`; check with a `/proc` scan for processes whose environ holds the temp HOME |
| Speed test over budget in a container | `CI` unset: the tight local budget applies | run with `CI=true`, as GitHub does |
| `test/tui-pty-smoke.test.mjs` fails as a whole file in the container (`signal: 'SIGSEGV'`) | `@lydell/node-pty`'s Linux binary is built for glibc; Alpine is musl | the container's, not the code's: GitHub's Ubuntu job runs it. Not a blocker; say so in the report |
| Windows real-engine test: `config/batchWrite: failed to persist config.toml` (-32603), passes on a rerun | Codex's own rewrite of `config.toml` collided with something holding the fresh file (an antivirus scan) | re-run that test alone (5 of 5 passed on 2026-10-11); count it as a flake only after that |
| Local Windows live test stalls at a patch or background-terminal step, passes on CI | machine state (seen October 2026, gone two days later on the same code); not ad's code once the same commit passes on CI | read the process tree in the timeout message; rerun alone with `AD_LIVE_KEEP=1`; CI's per-test result is the proof. Never raise timeouts or skip for it |
| `ad doctor` exits 1 locally | usually only "Session context budget": the project memory file is too big | compact `.agent-daemon/memory/activeContext.md` (keep a `.bak`) |
| Local Git Bash: `--test-name-pattern="/cd"` runs 0 subtests yet reports `pass 1`; or `skill-install.test.mjs` "git URL install from a local repo" fails with exit 1 | MSYS turns an argument starting with `/` into a Windows path; `MSYS_NO_PATHCONV=1` stops that but git honours it too, so an exported value breaks the local-repo install test | prefix only the pattern-filtered command with `MSYS_NO_PATHCONV=1`; never `export` it in the shell that runs the suite |
| Windows test fails after ~3 s or ~15 s | a PowerShell start timing out on a cold runner: the lock-identity lookup gives up at 3 s, DPAPI at 15 s | compare the test's `duration_ms` with the timeouts in src before blaming logic; pass the test its own `timeoutMs` / `identityOf` (the product's fallback is correct) |
| A test hangs until the job is cancelled | it opened a console device (`\\.\CONIN$`, `/dev/tty`): on Windows a console handle opens even under CI, and the read waits forever | guard on `process.stdin.isTTY` and inject a fake terminal (`tty: null`, `isTTY`, `ask`, and `run` for editors). In product code open `\\.\CONIN$` with `"r+"`: a bare `CONIN$` is a file in the cwd |
| A test passes on one OS and flips on another | a synthetic path judged with the host's platform (`NUL` is the null device only on Windows) | items judged with `process.platform` name real files; synthetic paths choose linux or win32 and `path.posix` / `path.win32` explicitly |
| A guard test gets `null` instead of `deny` on Windows only | the guard is told `platform: "linux"` but given a real temp folder: `D:\…` is not a POSIX path, so nothing is found on disk | run each case as linux, darwin and win32: the OS that is here reads the disk, the others get a folder of their own path form and `readScript` (`self-protect-scripts.test.mjs`). Don't skip it on Windows: running it as win32 found a real bypass |
| Windows CI misses a faked Claude Code transcript folder that Linux finds | Windows temp paths contain `~` (`RUNNER~1`) and a hand-written slug kept it | build the folder name with `claudeProjectSlug` (every non-alphanumeric character becomes `-`) |
| macOS job cancelled at exactly 15 min with 0 steps run | no runner was assigned: not a test failure, not `timeout-minutes` | `gh run rerun <id> --failed`; it can take two reruns when runners are short |
| Node 22 cancels a test: "Promise resolution is still pending" | an unref'd worker plus an unref'd wait timer leave nothing holding the event loop | keep the timer ref'd and always clear it |
| A summary grep finds no pass/fail count | Node 22 prints TAP off a TTY (`# pass N`), Node 26 the spec reporter (`ℹ pass N`) | match both forms, or run with `--test-reporter=tap` |
| an outside-a-git-folder test fails in a full run and passes alone | load at `--test-concurrency=2` | rerun the file alone before blaming the change; a failure alone is real |
| Windows cleanup: `EBUSY` on a `.db` in the temp root | a job started detached at session start (the anchor job) still had the store open; the cleanup only waits for jobs that write the recall job marker | every detached job writes the marker when spawned (`onSpawn` → `markJobRunning`) and clears it in `finally`; tests call `waitForRecallJobs` before removing the root |
| Ubuntu cleanup: `ENOTEMPTY` removing a fresh temp root | `session.start` upgrades the store in the background, and it was still writing | wait until the store reports the current schema (20 s at most) before removing the root |
| macOS fixture: a byte-identical check hits `ENOENT` on `objects/maintenance.lock` | newer git runs maintenance detached after a commit | fixture repos set `maintenance.auto=false` and `gc.auto=0` |
| Node 22.16: a side-effect probe finds a file handle still open | the module loader's fs close is still in flight | let the close settle before asserting |
| Windows: a child spawned with an env allowlist can't find commands | Windows env keys are `Path`, `SystemRoot`, `ComSpec`, not upper case | match allowlisted env keys case-insensitively; compare paths with forward slashes |
| `AD_HOOK_LATENCY=strict`, or a latency budget, fails | a slow file system (a worktree on an NTFS mount fails the baseline too) or a runner burst (every case slow, not one) | run HEAD and the change back to back on the same machine; measure again rather than raise the budget |

## Running agents or lanes in parallel

- On the owner's Omarchy machine `/tmp` is tmpfs (RAM). Five or six lanes with clones and `node_modules` filled it (3.5 GB of scratch). Run at most 1–2 lanes, reuse one clone, delete each clone when its work is done.
- Briefs say: tests only through `ci:local`, never `node -e` or direct hook runs. A lane once ran `node -e` outside the sandbox; `AD_ROOT` was refused in the agent shell, so it wrote to the real `~/.agent-daemon` (the lane cleaned up).
- Every lane's work gets a fresh-eyes review or an adversarial verifier before merge. It found a real bug every time (a gate that failed open, shell-detector bypasses, an import cost, a gating gap).
- `CHANGELOG.md` conflicts on almost every merge of parallel branches: keep both sides, then re-run the related tests.

## Anti-patterns

- **Trusting the run's overall status.** The real-engine job can't fail the run: read it per test.
- **"It's a flake" with no cause.** Every flake here had one (a wrapped path, a PID namespace, a timestamp). Find it, fix it, then say so.
- **Raising a timeout instead of fixing a wrong check.** A regex that can't match a wrapped path never passes, however long it waits.
- **`npm ci` in the dev checkout casually.** It replaces the node_modules the global `ad` runs from. Do the clean install in the container instead.
- **Pulling a new Docker image, or pushing, without asking.** Use what's cached; push only on the user's OK.
- **Skipping the Linux leg because Windows passed.** Two of CI's three runners aren't Windows.
