# Changelog

All notable changes to agent-daemon. Format: [Keep a Changelog](https://keepachangelog.com), [SemVer](https://semver.org).

## [Unreleased]

### Changed

- **The engine moves from Codex 0.163.0 to 0.177.4.** The protocol additions are all ignored or unused by ad; the four removed fields (audio URLs, the detached review delivery, an image result) were never used. Three new engine commands (`/presets`, `/dot`, `/rc`) answer with a note that ad doesn't run them, like the other engine-only commands. A provider's "context too long" error is now reported by the engine as a context overflow, so ad classifies it without needing the gateway to have seen the failure. The engine also refuses to resume a stored conversation onto another provider (it used to do it silently); ad moves a conversation by forking it, and a resume that asks for a new provider now reports that the conversation stayed on its old one. `/status` and `ad doctor` show the note for 0.177.4.

### Fixed

- **Windows: the MCP shim tests wait for the server to exit.** `driveServer` settled while the killed server still held `episodic.db` and its `-wal`, so the #50 test's `wal_checkpoint(TRUNCATE)` failed with `SQLITE_IOERR_TRUNCATE` and the leaked handle made cleanup fail with `EBUSY`. It now settles on the child's `close`, and the test closes its own handle in `finally`.

### Security

- **Self-protect: script files and paths built from parts.** A script the line runs (`bash x.sh`, `sh ./x.sh`, `./x.sh`, `source x.sh`, `. x.sh`, `python x.py`, `node x.mjs`, `perl x.pl`) is read when it is a small file (64 KB or less) and judged: a shell script's lines as the line's own commands, other code by the delete-beside-a-protected-folder rule. A script written earlier on the same line (`echo … > x.sh`, a heredoc into a file, `tee`) is judged by what was written. A path built from parts on the line (`D=.cl; rm -rf ~/${D}aude`, `printf -v p '%s' ~/.claude`, `p=$(echo ~/.cl)aude`) is judged with the known parts filled in. Both only deny: ordinary scripts and commands are not asked about.
- **Self-protect on Windows: a path built from the home folder.** With a line such as `printf -v p '%s/.cl%s' ~ aude; rm -rf $p`, the check filled in the home folder with backslashes and then read them as shell escapes, so it saw no protected folder and let the delete through in Git Bash. Such a line is now also judged with the home folder in forward slashes, as Git Bash has it, and the stricter answer counts. The script-file and built-path tests now run every command as Linux, macOS and Windows on each machine; before, they ran as Linux only, and failed on Windows because a drive-letter folder is not a path there.
- **Self-protect: no endless loop on a no-break space.** A command with a no-break space or another unusual space in it (they come along when text is copied from a web page) sent the check into a loop that filled the memory until the hook was stopped. Such a character is now part of its word, as in the shell. A long run of spaces inside `$(echo …)` no longer takes seconds either.
- **Self-protect: round 5.** `git --work-tree` / `GIT_WORK_TREE` and `:/` count for `git clean`; `bsdtar --remove-files`, `7z a -sdel` and `rsync --remove-sent-files` count as deletes; `chmod 000` / `a-rwx` on a protected folder itself, `chattr -R` or `+i`, `setfacl -R` and `install -d -m 000` on one (directly, through a link, or by a glob over links) are denied, as is `find -exec chmod` in a folder holding such a link; `$1`… also follow `shift`, `for x; do` and the calls of a simple function that deletes. Everyday uses stay allowed. Also: chmod modes are parsed (`0`, `00`, `u=,g=,o=` and other modes that leave the owner without read), `install` modes in every spelling (`-m0`, `-dm000`, `--mode=0`), and a function (any body) or alias the line defines with a delete or permission verb, called on a protected folder, is denied.
- **Self-protect: older delete paths to the config folders.** A caret glob class (`.[^.]*`) is read like `[!.]`; `$@`, `$*` and `$1`…`$9` are judged as the words `set --` or `sh -c '…' NAME` gives them; `xargs -a` on a line naming a protected folder; `git clean -f`, `tar --remove-files`, `zip -m` and `rsync --remove-source-files` on one; code whose strings delete next to a protected folder's name; and `chmod`/`chown`/`chgrp -R` on one are denied. Everyday uses (`git clean -fdx` in a repo, `tar --remove-files` on build output, `chmod -R u+w build`) stay allowed.
- **Self-protect: deletes that reach the hosts' config folders another way.** A glob that can match one (`rm -rf ~/.c*`, `~/.claud?`, `~/.[cC]laude`, extglob groups) is checked part by part against the protected folders, never expanded on disk. A delete through a link to one is judged at its target: a link already on disk (resolved through its real path) or one made earlier on the same line (`ln -s ~/.claude /tmp/x && rm -rf /tmp/x/`), and `find … -delete` on either. Deleting or moving the config folder itself (`rm -rf ~/.config`, or the folder `XDG_CONFIG_HOME` names) now asks. A pattern too large to match, or a check that fails on a delete, now stops the command instead of letting it run; a glob over a link on disk (`/tmp/l?/`), a link to a link, `ln -t DIR` and `ln -s T DIR/`, a target built at run time whose visible part names a protected folder (`$(echo ~)/.c*`, a `for` loop's words, a here-string into `xargs rm`), globstar `**`, and `trash` / `gio trash` are judged the same way. A delete whose target the check can't work out (input from a pipe, a here-doc or `while read`, an array, a `$(…)` or backtick substitution, `~+`/`~-`, a folder lost after `cd -`, `popd` or a `cd` into a glob) is denied when the line names a protected folder, the folder holds a link to one, or the target's fixed start can reach one (otherwise it stays allowed, as before: no new asks on everyday deletes); `find -L` and `-exec rm {}/`, `rsync --delete`, `ln -st`, and code calling `rmtree` (or the like) on a named protected folder are judged too, and changes to the packs' plan-gate state ask.
- **Self-protect: the default config folders stay protected.** `~/.claude`, `~/.codex` and `~/.config` are protected even when `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `XDG_CONFIG_HOME` names another folder. Before, the variable moved the protection away from the default folder.

### Changed
- **CI: the tests moved off the PR path.** A PR or push to `main` now runs only `lint` and `skills-lint` on GitHub (about a minute, down from about 10 minutes for the Windows leg); newer pushes to a PR cancel its older run. The full matrix (ubuntu, macOS and Windows test legs, memory install x6, state export/import x6, real engine x3, flows run) runs nightly at 21:30 UTC and on demand from the new `.github/workflows/nightly.yml`, with an `os` choice, and opens or updates one `nightly-ci` issue listing the failing jobs when it fails (that job alone has `issues: write`). `ci-runner-retry` still re-runs a run that waited for a runner, nightly runs included.

### Added
- **`npm run ci:local`.** `runtime/scripts/ci-local.mjs` runs the fast CI set on your machine: lint, skills lint, doc links, brand lint, memory imports and the whole suite with `--test-concurrency=<cpus>`, then prints a pass/fail summary and the time. `--quick` runs only the test files changed against `origin/main` plus their dependents found by name; `--file <pattern>` selects files. With `AD_TOOL_SHELL=1` it skips, and counts, the seam tests that refuse to run in an agent's shell. It is the gate before every push or PR (`docs/contributing.md`, the `ad-pre-push` and `ad-ci-readiness` skills).
- **`ad init` offers the memory package's own hooks, and `ad doctor` flags them when missing.** The session-end learning loop (Stop, the SessionEnd marker, PreCompact) and verify's Stop check are the package's routes, not ad's, and only its launcher runs them; a plain `ad init` never installed them. `ad init` now lists them in its plan and, in your own terminal, offers `ad memory setup --host claude-code` once ad's own hooks are in place (default yes; elsewhere it prints the command). The package's setup skips every route ad's entries already run, so nothing runs twice, and a second `ad init` changes nothing. `ad doctor` adds a `memory.hooks.routes` row naming the missing routes (the verify recorder only when `verify.recorder` is on). Existing installs: run `ad init` or `ad memory setup --host claude-code`.
- **An upgrade-path test.** `runtime/test/upgrade-store.test.mjs` opens a store written by ad's old in-tree engine (the merge base of the memory split) through the memory package and checks that every learning, correction, review item, fact, skill run and session survives with the same status and counts (`ad memory stats`, per-project review counts). Troubleshooting #152 and #153 cover a store that won't open and a package that won't load in a hook.
- **ad's memory CLI verbs run `agent-daemon-memory` (memory split, stage 5c).** `ad mistakes`, `ad rules`, `ad safety`, `ad learnings`, `ad remember|forget|restore`, `ad config review|recall|history-preview` and `ad memory view|report|held|assign|consolidate|install|…` now run the package's CLI in-process (`runCli` with app id `ad`, pinned to the package's `b4e2487`); `--cwd` is passed through without changing the process folder. The MCP shim now uses the package's `runServer` with app id `ad`, so the record tools' replies name `ad review` again. Help, exit codes and the own-terminal gates are unchanged; a refused change now explains why in the package's wording.
- **ad's memory MCP server runs `agent-daemon-memory`'s server (memory split, stage 5b).** `runtime/src/mcp/memory-server.mjs` (what `ad init`, `ad memory install` and the `agent-daemon-memory-mcp` bin launch) is now a shim that runs the package's server from its public `./mcp` entry in the same process: same path, flags, tool names and newer-store journal fallback. The shim passes app id `ad`, so the record tools' replies name `ad review`. ad's copy of the server code is gone (stage 5e).
- **ad's hooks hand memory work to `agent-daemon-memory` (memory split, stage 2).** ad's hook dispatcher now runs only ad's own steps (session-end digest, routing advice, Bash/MCP/skill hooks, its half of session start) and passes the memory steps (rules check, prompt capture and recall, session brief, scheduled and subagent prompt records) to the package's `dispatchHook` in the same process, with no extra process start. An entry marked `--ad-only` passes nothing on, and an entry without the mark skips any event the package's own launcher entry already handles on that host, so nothing runs twice. Hook entries written by earlier `ad init` runs (without the mark) keep working and forward the same way. ad's own copy of the memory code is no longer called by its hooks but stays until a later stage.
- **`ad init` works beside `agent-daemon-memory`'s launcher (memory split, stage 3).** When the package's launcher entries are in Claude Code's settings, `ad init` keeps them and writes its own entries with `--ad-only` (a re-run keeps the mark); without them it writes unmarked entries that forward the memory steps, as before. Older ad hook entries (`ad hook …`, `ad session-start`, `ad query-retrieve`) next to the launcher are rewritten by the package's `install.adoptLegacy`, with a backup, only when `ad init` runs in your own terminal. `ad doctor` adds `memory.package` (package and API version) and `memory.hooks` rows (whether the launcher or ad runs the memory steps, flagging both and neither), and `recall.tokens` now measures the package's brief, which is what the hooks send. `ad memory install`, `setup`, `doctor`, `accept`, `repair`, `status` and `uninstall` run through the package's public CLI.
- **`agent-daemon-memory` as a dependency (memory split, stage 1).** `runtime/package.json` now depends on the memory package, a semver range of the npm package (`^3.4.0-0`, API v2; stage 1 first used a git commit while no beta with API v2 was on npm). Nothing calls it yet; ad's own memory code is unchanged. `runtime/scripts/check-memory-imports.mjs` (a CI step in `test.yml`) fails when ad imports the package by a path outside its exports map (`.`, `./api`, `./hooks`, `./mcp`, `./cli`, `./package.json`), and `runtime/test/memory-dependency.test.mjs` checks that `agent-daemon-memory/api` loads with API v2 and that both sides use the same store schema (5), since they share `~/.agent-daemon/episodic.db`.
- **Beta forms.** A *Beta feedback* issue template (what you tried, what happened, what you expected, host, version, OS, optional `doctor` output) and a `weekly-numbers` discussion form that `report --share-link` fills in: the counts-only block, the hosts you used, your OS and optional notes. `runtime/test/github-templates.test.mjs` checks both forms and that the discussion form matches the share link.
- **CI quality numbers.** `runtime/scripts/ci-quality.mjs` reads the last N `test.yml` runs on `main` through `gh` (read-only) and writes a generated section of [`docs/testing.md`](docs/testing.md#ci-quality-numbers): each job's pass rate on the first try and after reruns, the runs a rerun fixed, median durations, runner wait (created to started), and the tests named in failed logs, marked flaky when a rerun passed. Tested offline on a fixture (`runtime/test/ci-quality.test.mjs`).
- **A contributor kit.** [`docs/contributing.md`](docs/contributing.md) now covers first-run setup (including fetching the SQLite driver's prebuilt binary in a fresh clone or worktree), how the tests are organised, the brand, claims, doc-link and skill lints, adding a host or a rule family, commit and PR conventions, what never goes into the repo, and a list of good first issues. New `.github/PULL_REQUEST_TEMPLATE.md` and bug and feature issue templates (the beta acceptance template stays).
- **Acceptance kits.** [`docs/memory/acceptance-kits.md`](docs/memory/acceptance-kits.md) has three checklists ending in one acceptance JSON: Claude Code per surface (including that a rule stops the call in bypass and don't-ask modes), Windows consoles (the typed code in conhost and Windows Terminal, `learnings edit`, the review checklist keys, Claude Code without Git Bash) and the beta hosts. `runtime/scripts/acceptance-kit.mjs` makes a throw-away HOME to run them in (`sandbox`), lists each kit's checks (`checks`) and adds what you saw to the record under `liveChecks` (`record`). `accept` now also takes `--host cursor`, `vscode` and `gemini`, probing their installer entry the way each host starts it; their own packages and the host version stay manual steps.
- **Launch docs: known limits, comparisons, launch numbers.** [`docs/memory/known-limits.md`](docs/memory/known-limits.md) lists what memory, rules and the mistakes report don't do yet; [`docs/memory/compare.md`](docs/memory/compare.md) compares ad's memory with `/insights`, Claude auto memory, claude-mem, Engram, cass-memory, dcg and claude-code-safety-net from each tool's own page (checked 5 Dec 2026); [`docs/memory/launch-numbers.md`](docs/memory/launch-numbers.md) names the only two sources launch copy may quote numbers from. The README and the memory quick start now lead with install, `mistakes`, `--save`, `review` and the first rule.
- CI: `ci-runner-retry.yml` (every 15 min) re-runs PR and push runs that waited 15+ minutes with no runner, up to 3 attempts; release runs are only warned about. Runner waits are counted apart from failures (`docs/testing.md`, "Runner waits").
- **Recall held-out set v2 (W11).** `bench/recall-heldout-v2/` holds a fresh held-out corpus for prompt recall: 8 invented projects, 96 learnings and 80 prompts (Hinglish, identifier-heavy, near-duplicate and no-answer prompts). It was written before any more tuning, and its scoring rule was committed before the corpus. One baseline run of the current lexical recall gave precision 0.964 and recall 0.803. The recall number is high because notes and prompts share vocabulary; see `BASELINE.md`.
- **`accept --host claude-code|codex`: a beta acceptance record.** `npx agent-daemon-memory accept` (or `ad memory accept`) walks the activation path on your own host and writes one JSON file with the support matrix's fields: host and version (and, for Claude Code, which surface: `--surface cli|desktop|vscode`, or read from the agent's shell), OS, route (plugin or installer), install command, tools visible, project bound, capture path, a recall check, the date, and for Codex whether you trusted the hooks in `/hooks`. It reuses `doctor`'s checks and starts the installed server against a throw-away store and project, removed afterwards, so it never changes your memory; what it can't check safely is listed as a manual step (`--recall passed|failed` records the in-host recall you checked). A new issue template, *Beta acceptance record*, takes the file.
- **F1r, the flows release check.** `runtime/scripts/release-flows-check.mjs` reads every artifact a release build leaves (the trees, the npm tarball, every zip) and fails a beta, RC or launch build that holds anything of the flows layer: `src/flows/`, a `flows` verb or command, or flows' self-protection entries. `release-memory.yml` runs it after the build, before the upload. After the launch tag, `LAUNCH_VERSION` in the script puts later minors out of its scope.
- **A rules evidence page.** [`docs/memory/rules-evidence.md`](docs/memory/rules-evidence.md) publishes how often the rule matcher matches a look-alike call and misses a real repeat on the frozen guards test set (0 of 110 look-alikes matched, 124 of 124 repeats matched, 28 Nov 2026), how that set was written, the command to reproduce it (`node --test test/rules-corpus.test.mjs` in `runtime/`), and what it doesn't show. `rules.md`, the memory docs index and the README link to it.
- **A temp-folder leak check for the test suite.** `node runtime/scripts/check-temp-leaks.mjs` runs `npm test` (or the command after `--`) with an empty TMPDIR and a scratch HOME, and lists what the run left there; it fails on any `ad-*` or `agent-daemon-*` folder.
- **M1 weekly upstream watch.** `.github/workflows/upstream-watch.yml` runs `runtime/scripts/upstream-watch.mjs` every week: it checks the MCP spec, both hosts' release notes and hook docs, and the model lists `tiers.json` depends on against a committed baseline and keeps one GitHub issue listing what changed. It holds only `issues: write`; network failures are warnings. See [`docs/testing.md`](docs/testing.md#ci).

### Changed
- **`agent-daemon-memory` is pinned to exactly `3.5.1`** (3.5.1 is on npm `latest`, and `beta` now trails it at 3.5.0, the packs release: the plan, handoff and project map packs, skill evolution, a harder self-protect guard and a faster Stop hook on Windows; ad was on `3.5.0`, before that `3.4.1`, a security release, before that `3.4.0`, and before that the range `^3.4.0-0`), like ad's other dependencies. Moving to a new release is a pin change in ad. The docs and issue templates run `npx -y agent-daemon-memory` without `@beta`, since `latest` is the current release. The shim's tool list grows by six package tools (`plan_get`, `plan_write`, `handoff_get`, `handoff_propose`, `map_get`, `skills_insights`); `runtime/test/mcp-protocol.test.mjs` lists them.
- **ad's npm package lists its files.** `runtime/package.json` has `files: ["bin", "src", "profiles"]`, so `test/`, `testkit/` and `scripts/` are no longer packed.
- **Memory split, stage 4 (store, learnings, stats).** ad's own readers of the store go through the memory package's public API, from one shared instance (`runtime/src/memory-api.mjs`, `createMemory({ appId: "ad" })` on ad's state folder): `ad memory stats`, `ad route stats`, `ad doctor`'s store and digest-freshness checks, `ad digest-sweep`, `ad evolve --list-candidates`, the TUI's memory line, the digest's session rows and auto-evolve check, and the GEPA trace samplers. Output is unchanged.
- **Memory split, stage 4 (review, maintenance, safety).** `ad memory held`, `ad memory assign` and `ad memory consolidate` now run the memory package's own verbs (its `runCli`, named `ad memory`); `ad memory promote`, `ad memory scan`, `ad memory migrate`'s upkeep, the one-time check and upkeep in `ad doctor` and `ad tui`, and `ad status`'s "waits for review" line go through its public API (`runtime/src/memory-ops.mjs`). Two things change: `ad memory consolidate --apply-merges` / `--apply-stale` apply what the proposal file you reviewed names (no reviewed proposal: nothing is applied), and `ad memory assign` asks for the same proof as `ad memory held accept`. `ad review`, `ad rules`, `ad safety` and `ad learnings` stay on ad's own copy for now.
- **Memory split, stage 5d (ad's own commands).** `ad review` is the memory package's review (`review.interactive`); skill proposals in it are still ad's: shown with their diff, accepted with the typed `accept` and applied to ad's skill library, then filed, with the decision recorded through the package (`proposals.resolve`, the same review token). `ad review --accept|--reject <skill proposal>` stay ad's. `ad safety` and `ad memory report` run the package's verbs; `ad memory migrate` places rows only in your own terminal (elsewhere it reports what is left); `ad status`, `ad doctor` (SQLite driver, recall rows, held notes, memory keys), `ad init`, `ad viewer`, `ad route evolve` and the digest go through the package's API. The old `ad session-start` and `ad query-retrieve` hook commands now run as ad's dispatcher does, and the session-start block stays under 9 KB with the memory half counted. Changes: a rejected skill proposal's line says where it is kept, `ad doctor`'s memory-keys row speaks for this project only, and `ad session-start` no longer writes `telemetry/session-start.jsonl`.
- **Memory split, stage 5f (the rest of ad's callers).** The `agent-daemon-memory` dependency moves to the package's V8 API (see the final-integration entry). `ad init` adopts the launcher's hook entries and puts a 3.2.0 rules check back to fail-open through the package (`install.adoptLauncher`, `install.restoreFailOpen`), and decides "from the agent's shell" with `review.terminalProof()`. `ad review` offers the starter safety policy again after the rule step (`offerSafety`). `ad tui`'s `/memory` (search, recent, forget, profile, the learned row) and `/remember` use the package's API (`learnings.*`, `learnings.forget`, `review.remember`, with the review token of your own terminal). ad's half of session start, the dispatcher, the viewer and the digest's `<private>` filter use the package's `./text` helpers; the digest classifies, applies and writes its session-log line through `ingest.run` (with triage's reason); skill telemetry and route advice go through the package's `skills`/`routeAdvice`. An older `ad hook user-prompt-extract` entry now runs the package's prompt capture. ad's copy of the prompt capture, journal, journal drain, session log and recall renderer is gone. `ad state export|import` stays on ad's own store code for now: its import keeps a rollback journal and imports facts, which the package's `portability` doesn't offer yet.
- **Memory split, final integration (one branch).** Stages 1-5f land together on `agent-daemon-memory@^3.4.0-0` from npm (the `beta` dist-tag, 3.4.0: API v2, flows, verify, wrap-up). The package's API surface is unchanged since V8, so ad's callers need no change; the MCP shim now lists the package's new `memory_mode`, `verify_*` and `wrapup_*` tools.
- `release-memory.yml`: a prerelease version can't be published to `latest`; the launch runbook (publish straight to `latest`, never promote a beta, which trusted publishing doesn't cover) is in the release-flow skill.
- **The listing copy matches review-first memory.** The long listing text (`packages/agent-daemon-memory/listing/long.md`) no longer says corrections captured by ad's hooks apply right away: since 3.2.0 every correction waits for your review in your own terminal, and accepted notes come back at session start. It now names the hosts tested live and calls the rest beta. The claims rule in `render-copy.mjs` now rejects "corrections apply right away" in any listing, hooks or not.
- **The rules check fails open.** If ad's check before a tool call crashes or times out, Claude Code now runs the call instead of blocking it, whether or not you have rules. That one call goes unchecked: your rules and self-protection don't apply to it. ad writes the failure to its hook log, and `doctor`'s `Rules check mode` row counts the failures of the last 24 hours. Coming from 3.2.0, which made the check block while rules existed (`onFailure: "block"`, `timeout: 10`): the next setup, `repair` or `ad init` puts back the values the entry had before (usually `"continue"` and 5 seconds) with no review needed, and keeps any value you changed yourself. Until then `doctor`'s `rules.switch` row says to run `repair`. `uninstall` still restores your settings file exactly. The `.env` rule still adds Read to the check, and taking it out still needs your review.
- **A check that can't read the call or your rules lets the call run too.** Before, while you had rules, ad asked about every call (or stopped it) when its check broke, couldn't read the call, or couldn't read or trust its rules file. Now the call runs with a notice that it ran unchecked, and the hook log and `doctor` record it. The check asks or stops only when it ran and one of your rules or self-protection matched.
- **The memory release ships under its final name with no flag.** The owner kept `agent-daemon-memory` (28 Nov 2026), so `release-memory.yml` no longer has the `legacy_name` input. The name gate now fails only on a retired name (`teachonce`) or a half-done rename in `runtime/src/product.mjs`, on every run, dry runs included.

### Removed
- **ad no longer builds or releases its own copy of the memory product.** The `agent-daemon-memory` package, its host plugins and its release now live in [pankaj-mahaur/agent-daemon-memory](https://github.com/pankaj-mahaur/agent-daemon-memory); ad depends on it. Gone from this repository: the package and plugin build scripts, the `release-memory.yml` workflow, `packages/agent-daemon-memory/`, the installer matrix and package build steps in CI, the `agent-daemon-memory-mcp` command that installing ad used to add, and the memory-only hook entry, installer CLI, doctor and hook files only that copy used.
- **ad's leftover copy of the memory CLI, recall and MCP server code is gone.** `ad memory`, `ad mistakes`, `ad rules`, `ad safety`, `ad learnings`, `ad report`, the viewer, prompt and session recall and the MCP server already ran through `agent-daemon-memory`; the 37 copy modules nothing reached any more (`runtime/src/memory/{assign,capture-prompt,held,learnings,learnings-cli,learnings-file,memory-cli,own-version,policy-coexist,recall,recall-brief,recall-coexist,recall-context,recall-context-git,recall-context-job,recall-deliver,recall-doctor,recall-mode,recall-rank,repo-head,report,report-purge,rules-cli,rules-read,safety-cli,safety-offer,service,session-recall,starter-policy,viewer-cli,viewer-data,viewer-html,weekly}.mjs`, `runtime/src/mcp/{protocol,render,tools}.mjs`, `runtime/src/query-retrieve.mjs`) and the tests that only covered them are removed; the package's own suite covers that behaviour. No command changes.

### Fixed
- **A long command that repeats a word can't stall self-protection.** The check of text ad could not parse whole (`unreadTextVerdict`) ran regexes with a span after a word over the whole text, so a command like `AD_X=1; env -a env -a …` cost the square of its length (about 7 s at 9,000 repeats), and a hook that times out lets the call run. It is now one linear pass (the same decisions on short text, checked against the plain regexes on 900,000 random commands), a 1 MB hostile line takes under 200 ms, and past a size or time budget (4 MB, 1.5 s) the answer is ask, never allow (a protected name in the first or last 64 KB is still a deny). The scan keeps the plain regexes' own distances (256 characters for `rm … ~` and `find … -delete`, 64 for `systemctl … --user`, 200 for `printf … \x`), and `git`/`npm run` option chains are walked once however often the word repeats inside them.
- **Self-protection no longer lets a very long command through.** A shell command over 64 KB was not parsed whole, and was denied only when it named ad itself, so 70,000 spaces before `echo '{}' > $HOME/.claude/settings.json` ran. Now such a command (or one with too many nested parts) is denied when it names a protected file or folder (a host's settings, `.claude`, `.codex`, `hooks.json`, `config.toml`, ad's state), and asked about when it writes or runs code (`>`, `>>`, `tee`, `mv`, `cp`, `sed -i`, `jq`, `awk`, `patch`, `sponge`, `ed`, `dd`, `install`, `tar x`, `curl -o`, `git checkout`, a shell, `eval`, `source`, `base64`, `xargs`, an interpreter, `powershell`, `make`, `npx`, `npm run`, `sort -o`, `openssl -out`, `gpg -o`, `sed` with a `w`/`e` flag, ... a best-effort list), so padding can't hide an encoded write and a legitimate long command can be approved. A long command that only reads still runs.
- **A repo's settings can't switch ad's tool check off.** A project's `.claude/settings.local.json` with `"command": "true # memory/launch/run.mjs hook tool.before"` made ad think the memory launcher ran the check and skip its own. ad now reads only your user settings for that (found from the system's home, not the `HOME` variable; a `CLAUDE_CONFIG_DIR` inside the project or a git work tree is ignored), and only an absolute path to this install's launcher that exists counts.
- **`AD_ROOT` inside a repo is ignored.** A project's settings can set environment variables for the hooks; an `AD_ROOT` inside the project, the working folder or any git work tree now falls back to `~/.agent-daemon` (a state folder the repo brought could have the self-protection switch off), with one stderr line a day naming the ignored value. A `HOME` the repo set doesn't exempt it: "inside" is judged against the system's home, and a `HOME` moved into a git work tree or the project is replaced by the system's home for the state folder, with or without `AD_ROOT`. A git work tree of your own in your home (a dotfiles repo) is not a repo's unless it is or holds the project or working folder. The check is cached per process.
- **ad's own self-protection runs on every tool call, whoever runs the memory half.** If the memory package returns no decision, is broken, or the package's launcher entry serves the call (the default install), ad's own pinned self-protection decides too and the stricter answer wins; a stop of ad's on a call the forwarded package let through is logged and noted once a day.
- **ad's notice stamps and hook log never follow a link.** The ignored-`AD_ROOT` stamp, the daily notice markers and the hook log refuse a symlink (or any non-file) at their path and write through an exclusive `O_NOFOLLOW` temp file and a rename, so a planted link can't make ad overwrite another file.
- **The store's path no longer prints in errors.** `the memory store didn't open (…)` (and the matching `ad doctor` and viewer lines) shows a path under your home folder as `~/…` and any other as the file's name, also when a folder name has a space.
- **The `agent-daemon-memory-mcp` command works again.** The bin entry was dropped from `runtime/package.json` while the memory server became a shim; it is back, pointing at `src/mcp/memory-server.mjs`, so a host registered with `command: agent-daemon-memory-mcp` doesn't get "command not found" after upgrading. A test checks that every bin in `package.json` names an existing file.
- **A store that won't open is named as what it is.** `ad memory stats|scan|migrate|promote|held|assign|consolidate`, `ad viewer` and `ad route evolve` said "better-sqlite3 not installed" for any failure to open the store, so a corrupt, locked or newer-than-this-ad store looked like a missing driver. They now print the open's own message and point to `ad doctor`; `better-sqlite3 not installed` stays for a machine with no SQLite driver. `ad memory migrate` also prints why the upkeep failed instead of exiting quietly.
- **A hook that can't load the memory package says so once a day.** A failed package load on a prompt or session start used to be logged only. It now also writes one line to stderr at most once a day (hooks still fail open), and `ad doctor` adds a "Memory package in hooks" row with the count and last reason for the last 24 h.
- **Node 22.16 is the floor, as the memory package requires.** `engines.node` in `runtime/package.json` and the lockfile, `install.sh`, `install.ps1` and the docs said 22 or 22.0; the dependency needs 22.16.
- **Stale references to deleted files.** `test.yml`'s serial hook-budget step no longer names `l7-latency.test.mjs`, the `ad-pre-push` skill no longer runs the deleted `claim-cross-project` test, and the recall held-out v2 runner, which imported the deleted `runtime/testkit/recall-eval.mjs`, is now `bench/recall-heldout-v2/check-corpus.mjs` (it checks the frozen corpus against its manifest; the scorer moved with the recall code to the memory package). `brand-allowlist.json` has no row for a deleted file (checked by path and by `check-brand.mjs --strict`).
- **Self-protection no longer asks about a line that only sets a variable.** `export PATH=~/.local/bin:$PATH`, `declare -x`, `typeset`, `readonly` and `local` write no file, so their arguments no longer count as writes. Redirects on such a line, startup variables (`BASH_ENV` asks), the agent-shell marker (deny) and command substitutions are still checked. Ported from agent-daemon-memory PR #28.
- **ad no longer touches a memory store from a newer version.** A store whose schema version is above this ad's (5) is never opened, migrated or written: `open()` rejects with `StoreNewerError` (`AD_STORE_NEWER`), checking the version again inside the same `BEGIN IMMEDIATE` transaction as the schema and the migrations so a newer ad can't upgrade the store in between; the MCP record tools save to the project journal instead (with the same hooks-active, duplicate and save-limit rules, keeping the note's kind and files), hooks keep journaling, a drain outside the hooks leaves the journal whole, and `doctor` says "store is newer than this ad: update ad". Tested in `runtime/test/store-newer.test.mjs`.
- **Two processes opening a new or older memory store at once no longer fail with `duplicate column name`.** Each migration reads the table's columns and then adds the missing ones, so when a hook's detached store creation and the next hook opened the store together, both could add the same column and the slower one failed. Adding a column that is already there now counts as done (`addColumn` in `runtime/src/memory/tables.mjs`); seen as a Windows CI flake in `plugin-remember.test.mjs`.
- **Test runs no longer leave folders in the temp folder.** A full run used to leave about 50 (`ad-uph`, `ad-apply-dedup`, `ad-journal`, `agent-daemon-launch`, `ad-drain`, `ad-tmux` and others), and hundreds with the real home (one `ad-test-locks-<pid>` and `ad-test-launch-<pid>` per test process). Those per-process folders are now removed when the process exits; the engine removes its temp launch folder when it exits; and each leaking test file removes its folders when done.
- **The real-engine terminal UI test no longer leaves an empty `/tmp/.git`.** The engine's Linux sandbox mounted a read-only `.git` inside its writable `/tmp` root, and while that folder existed 5 other tests failed. The test engine home now keeps `/tmp` and `$TMPDIR` out of the sandbox's writable roots.

## [3.2.0] — 2026-11-16

### Added
- **`view`: a page of your learnings, rules and weekly numbers.** `npx agent-daemon-memory view` (or `ad memory view`; `--all-projects` for every project) writes one HTML file, `~/.agent-daemon/view.html`, and says where it is. It is a read-only snapshot: no server, no browser started, nothing loaded from the internet, and it changes nothing. Each learning and rule shows the command to run in your terminal to accept, forget or remove it; each rule shows how often it asked and stopped. Texts are redacted like `learnings export` (your home folder shows as `~`, a note holding a secret is withheld), notes that read like instructions are withheld, links in a note show as words, and the page carries a policy that blocks everything but its own script.
- **`learnings list|show|edit|forget|export|import`: your learnings, in your control.** List and show this project's learnings with where each came from, how often it was recalled and said again after you accepted it, and its rule. Edit them in your editor (an accepted one is replaced by a new accepted learning, and its rule moves with it), forget them for good (older wordings and the lines in the capture journals and proposal files go too), export your accepted learnings to a file for a private repository (redacted: no ids, paths or secrets), and import such a file for review. Changing, exporting and importing run only in your own terminal; from an agent's shell secrets are masked and held-back words are never shown.
- **`report`: week by week.** Learnings captured, in use before review, accepted, recalled, said again after you accepted them, and how often a rule asked or stopped, per week (`--weeks N`). `--share-link` prints a prefilled Discussions post with the counts only; `--purge` removes what the history import found. Once a week the first Claude Code session shows "Last week: 3 stopped, 2 asked, 1 repeated", and a week after install `doctor` points to the feedback thread.

- **A starter safety policy, off by default.** `safety on` (`npx agent-daemon-memory safety on` or `ad safety on`), in your own terminal, asks before four kinds of catastrophic commands in every project: a recursive delete of your home folder, a root or the project folder; a force push to the default branch; reading `.env`, `.env.local` or `.env.*.local`; and `--no-verify` on git commit or push. Claude Code asks; bypass and don't-ask modes and Codex stop the call with the reason. They are four rules you can allow once or pause like your own; a project's pause and the repository can't turn them off. `safety off` takes a typed code; `safety status` and `doctor` name dcg or claude-code-safety-net when they check the same commands. Setup and `review` offer it once; a no is never asked again. While the `.env` family is on, ad's Claude Code hook also covers the Read tool. A gate against accidents, not a sandbox (docs/memory/security.md).
- **Rules: a correction that names a command or a file can ask or stop the call.** After the checklist, `review` offers up to 3 accepted learnings as rules (ask or stop, this project or all projects; `e` edits the pattern). The check before each tool call then asks or stops a matching call: Claude Code asks, and stops in bypass and don't-ask modes; Codex, which can't ask, stops with the reason. Git rules can name branches (`git push on main`). A project's rules follow it into its git worktrees and `ad sp` workers. `rules list|add|rm|pause|resume|allow-once` (`npx agent-daemon-memory rules …` or `ad rules …`) manages them; only `list` runs from the agent's shell. See [docs/memory/rules.md](docs/memory/rules.md).
- **`rules allow-once`** lets one stopped call through: the exact call, bound by a hash, once, within 5 minutes (`--minutes` up to 30).
- **`rules pause`** pauses this project's rules, or every rule with `--all`, for an hour or `--for 30m|1h|2d` (or `--until-resume`); `rules resume` ends it. A pause that ends applies the rules again at once, and never pauses self-protection.
- **Self-protection.** Whatever your rules, even with none, the check stops or asks about calls that would change ad itself: its commands that change what is remembered or enforced run from the agent's shell or through a wrapper, remote input or a nested agent; writes to ad's state under `~/.agent-daemon`; edits that would remove ad's hook from a host's own settings; `AD_TOOL_SHELL` and `AD_MEMORY_DB`; the Windows folder; startup and persistence files; and programs built at run time. An enumerated filter, not a sandbox: a program the agent writes and then runs can still change files.
- **Fail-closed while rules exist.** While any rule exists, paused ones included, ad's `tool.before` entry in your Claude Code user settings gets `onFailure: "block"` and `timeout: 10`, so a check that crashes blocks the tool instead of letting it run (with the starter policy's `.env` rule, the entry also covers Read). With no rules left it gets back the values it had, after your review in your own terminal, and nothing else of yours changes. It applies from your next session and needs Claude Code 2.1.295 or newer. Codex runs the tool when a hook fails, so it stays advisory there; on Windows, Codex gets the rules check with your first rule (each tool call then waits 1–4 s) and keeps it.
- **A typed code for commands that lower enforcement.** `rules rm`, `rules pause`, `rules allow-once`, `safety off`, `config review auto`, `ad init` rewriting its rules check while rules exist and `uninstall` removing or lowering it while rules exist ask for a 4-letter code, read from the terminal itself (never stdin), after the usual own-terminal check. A run that already took the dialog code isn't asked again.
- **`report` has a rules section:** your rules (stop and ask, and any whose learning is gone), stoppable learnings against reminded ones, how often a rule asked or stopped, allowed-once passes, "ad's own files guarded" and a pause, with the two lines that say what rules catch and what they don't.
- **`doctor` has rules rows:** `rules.count`, `rules.store`, `rules.sentinel`, `rules.switch`, `rules.guard`, `rules.codex-windows`, `rules.codex-sandbox`, `rules.limits` and `rules.events`. Troubleshooting [#120–#123](docs/troubleshooting.md#120-every-tool-call-is-blocked) cover a lockout, a check that stays raised, self-protection and the typed code.
- **`ad mistakes`: the corrections you keep typing to your coding agents.** A read-only report from your Claude Code and Codex history: how often you corrected your agents, which corrections came back (the same rule in other words counts as one), in which agent, week by week, and how many of your `CLAUDE.md` rules Codex never sees (and the other way round). It asks before reading anything, and shows which folders, how many sessions and which dates. It works offline: no model call, no network, nothing stored or changed. This project by default, `--all-projects` for every one; `--share` prints a redacted Markdown summary, `--json` the numbers. Without ad, the memory package runs it too: `npx agent-daemon-memory mistakes`. See [docs/mistakes.md](docs/mistakes.md).
- **`npx agent-daemon-memory setup`: the hooks for Claude Code.** In your own terminal, setup adds the check before each tool call and the agent-shell marker (`env.AD_TOOL_SHELL`) to Claude Code's user settings when the memory plugin is on, or every memory hook with `--no-plugin`. Each entry starts the stable launcher, can't block a tool call if it fails, and is skipped when `ad init`'s own hooks already run that step. It edits only the lines it adds and writes only over what it read. `install` runs it at the end; without a terminal, install adds the MCP entries, prints the command to finish with and exits 2. `install`, `setup`, `repair` and `uninstall` refuse to run from the agent's own shell. `uninstall` removes setup's entries one by one, keeps one you changed (made unable to block, and doing nothing), and removes the launcher only when no config still starts it. See [docs/memory/install.md](docs/memory/install.md#setup-the-hooks-claude-code-codex).
- **Setup for Codex too.** `setup` adds the memory hooks to Codex (`hooks.json`, or `config.toml` when it already holds hook lists) as one fixed line each, after your own hooks so the ones you trusted stay trusted, plus `AD_TOOL_SHELL = "1"` under `[shell_environment_policy.set]`; then trust them with `/hooks`. On Windows the check before tool calls waits for your first rule. Uninstall removes them only as written and never edits one you changed. A Codex session whose marker went missing says how to put it back. `install --no-setup` adds only the MCP entries, for scripts.
- **Every memory server entry starts the stable launcher, and Codex's is one line.** `install` now points every host at `~/.agent-daemon/memory/launch/run.mjs serve …`, so an upgrade never changes an entry. Codex's entry is one inline line under `[mcp_servers]`, which `codex mcp add` leaves as written; install moves a 3.1.0 entry (the block between ad's markers, also after `codex mcp add` moved them) to it, and uninstall removes either. `doctor` adds `hooks.trust`: which of setup's Codex hooks you trusted in `/hooks`, which wait for review, and which Codex won't run until you review them again.
- **Commands in the Claude Code plugin: `/agent-daemon-memory:remember`, `recall` and `report`.** Type `/agent-daemon-memory:remember use pnpm, not npm` and the prompt hook saves those words once, waiting for your review ("Saved for review: …", accept it with `npx -y agent-daemon-memory@<version> review`); the words aren't captured a second time, and a remember you didn't type yourself (one the model scheduled, a headless `claude -p`) is marked as the agent's. The short `/remember` works too while nothing else of yours is called that. `recall` searches your notes, `report` shows whether memory is working here, offline. The model never runs these on its own. Codex gets the same three as `$agent-daemon-memory-remember`, `-recall` and `-report`, written by `setup` into Codex's skills folder; uninstall removes them unless you changed them.
- **`ad mistakes --save`: your repeated corrections and your instruction files, saved for review.** After its own question (`[a]ll / [h]istory only / [f]iles only / [N]o`; `--yes` is never the answer), it saves one redacted sentence per correction you repeated in this project and each rule in your `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, Cursor and Copilot files as pending proposals for `ad review`. Nothing applies until you accept it. `install` asks the same question once, after setup.
- **Which repeats could become rules.** `ad mistakes` now leads with the split: "4 of your top 10 repeats could become rules; replayed on your history, they would have asked before 37 commands. The other 6 are reminders." A correction becomes a command rule (`use pnpm, not npm` asks before `npm install`, not `npx`), a file rule (`don't touch src/gen/`) or a reminder, and each rule is replayed over the shell commands and file writes your agents ran. The matcher sees through chains, nested shells, wrappers, quoting and Windows spellings, and ignores text that only mentions a command.
- **Recall: a session brief and prompt-time learnings that fit the work.** At session start (Claude Code and Codex) the memory hook sends a short brief: your own corrections from the last 14 days every session, plus the learnings that match the current branch, recently changed files and last commits — never one a newer learning on the same subject replaces, never another project's, never a note waiting for review. With a prompt, up to 3 learnings that clearly match it. Everything memory adds at session start stays within about 1,200 tokens, and each learning carries its number and age. A background job reads the repo context with git (read-only, offline) and keeps it in `~/.agent-daemon/recall/`. See [docs/memory/recall.md](docs/memory/recall.md).
- **`/agent-daemon-memory:recall [topic]` answers from the hook:** what this session received and why, or the learnings matching a topic, with the command that removes each; learnings waiting for review are shown to you only. Codex: `$agent-daemon-memory-recall`.
- **`config recall on|off`** per project (your own terminal only, both ways), and **`doctor` shows what recall sends** (tokens and learning numbers), what Claude Code loads itself next to it, and whether Claude Code's auto memory, claude-mem or an old `agent-daemon:learnings` block in CLAUDE.md overlaps.
- **`doctor` shows readiness.** After its checks, `npx agent-daemon-memory doctor` prints a plain-text "Readiness" block per host: installed, hooks wired or trusted, how a failing rules check behaves (fail-closed, fails open, advisory), what recall sends and its tokens, review-first or provisional capture, the agent-shell marker, learning and rule counts, and the tools next to it (Claude Code auto memory, claude-mem). A gap ends with the one command that fixes it; a feature your version lacks gets no line; no badge. The package's doctor now also runs the hook checks `ad doctor` runs, from one shared builder, and `--json` carries the readiness lines (home folder redacted). The package build refuses any runtime-only module (`cli-full`, the token instrument, accounts) in that code.

### Changed
- **A forget for good takes the older wordings with it.** Forgetting an accepted learning (`forget`, `learnings forget`, or `review`) also removes the wordings it replaced and the lines that hold its words in the capture journals and proposal files. `ad state export` now says that rules stay on this computer.

- **What changes for you (recall):** the "Relevant to current changes" and "Recent learnings" blocks at session start become the brief: fewer, ranked learnings with numbers and ages. Learnings the agent asked to forget are sent tagged until you decide. "How this user works" now holds only your global learnings (this project's come through the brief). On Claude Code, ad's own session start no longer repeats CLAUDE.md and Claude Code's auto memory (Claude Code loads both itself); on Codex it keeps CLAUDE.md, without ad 3.x's learnings block. Prompt-time learnings now come only on Claude Code and Codex, and only above a threshold. The memory product's session start no longer injects its memory file, and no longer writes a counter file under the repository.
- **Recall picks learnings more carefully.** At session start, a learning that shares only words of the changed files' paths or a commit's scope with your work needs a much closer match, and when an old learning that fits is replaced by a newer one that says things changed, the newer one is sent in its place. With each prompt (and in the recall command's topic search), a file path counts less than your own words and a learning that several of your words reach counts more. On the held-out test projects, irrelevant learnings in the brief fell from 17.7% to 14.5% and prompt recall found 30% of the relevant learnings instead of 27%, still with no wrong ones.
- **Every memory note waits for your review before it is used.** What ad's hooks capture from your prompts and what a session-close digest finds are now stored pending, like the notes an agent records. A hook can't tell your typed prompt from a scheduled prompt, a background report or another agent's text, so nothing is accepted on its word. Accept in your own terminal with `ad memory held` or `ad review`; until then an agent sees a note only when it searches, marked unreviewed. Notes you accepted before this version stay accepted. Seeing the same note again counts the repeat but never accepts it.
- The digest no longer writes notes into `.agent-daemon/memory/activeContext.md` itself: accepting a note in `ad review` adds it there.
- The memory store moves to schema 5: each note records who accepted it (`accepted_by`). An older ad on the same store keeps serving the notes you accepted and never serves a pending one.
- **Every hook goes through one dispatcher, and loads only what it needs.** `ad init` now writes each hook as `node <ad>/runtime/bin/hook.mjs <event>` in Claude Code's exec form (no shell in front), instead of `ad hook …` commands that each loaded the whole CLI (2–3 times node's own start-up). The rules check before each tool call adds well under 100 ms to node's start; the prompt hook does capture, recall and skill advice in one process. Run `ad init` once to switch: it replaces ad's older entries, keeps every hook you had (a security guard from another profile stays) along with your settings on them (`if`, a longer timeout), and leaves other tools' hooks alone. On a Claude Code older than 2.1.314 it writes command strings instead. ad's own engine and the memory plugin use the same dispatcher.
- **A rules check runs before every Bash, PowerShell, Write and Edit call.** It runs self-protection first, then your rules; with neither to say, it prints nothing. It reads only `~/.agent-daemon/guards.json`, never the memory store.
- **Prompts the model scheduled for itself are recognised.** The hooks remember what `CronCreate` and `ScheduleWakeup` scheduled and what a subagent reported, so when that text comes back as a prompt it isn't captured as your words. The memory plugin does the same.
- **Hooks never upgrade the memory store.** A hook that finds the store older than this ad leaves your captures in the journal and upgrades it in the background; one that finds it newer (an older ad running the hooks) only keeps the captures. The session-start drain waits for a store it can write.
- **`ad doctor` checks the hooks:** a step that runs from two entries, a hook script that is gone or lives in a temporary copy, the rules file, a memory plugin too old for the dispatcher, the rules check's mode on each host and the Claude Code version it needs, which of ad's engine hooks Codex won't run until trusted, and the last lines of the new hook log (`~/.agent-daemon/hooks/hook.log`).
- **Memory plugin: release it together with this version.** A plugin from before the dispatcher only recognises ad's older entries. While one is on, `ad init` writes its prompt and session-start hooks as command strings carrying the words that plugin looks for, so it still stands aside; after the plugin is updated, `ad init` writes them in exec form again. `ad init` and `ad doctor` say which applies.
- The memory package (npm) now carries the hook dispatcher too, and neither it nor the plugin contains any of ad's engine, harness or terminal-UI code (a build test checks every shipped tree). The plugin's hooks need no npm package.
- **`npx agent-daemon-memory uninstall` ends with a summary:** what it removed, what it kept and why (you edited it, or had it before) with how to remove it, and what is still on disk (your notes, the per-project journals, the config backups, the hook log, the launcher while something starts it). A new `~/.agent-daemon/memory/ledger.json` records each item ad wrote, one line per item; the old ledger stays readable for earlier versions.
- **Uninstall puts back what ad changed, and guards the rules check.** While rules exist, removing or lowering the rules check (the `tool.before` entry or the marker) needs your review in your own terminal plus the typed code; otherwise they stay, the host stays on, and uninstall says so with the manual step. An entry ad made fail closed gets back the values it had before, and an entry you had before ad stays byte for byte. See [docs/memory/install.md](docs/memory/install.md#doctor-repair-status-uninstall).
- **A stable launcher for the memory package's hooks:** install now writes `~/.agent-daemon/memory/launch/run.mjs` and keeps a copy of the package with its parsers in `~/.agent-daemon/memory/dist/<version>/`. The launcher's path never changes, so an update doesn't make a host ask you to trust a hook again; it runs memory steps only, follows the Claude Code plugin through updates, and when the package is gone it exits quietly and says once per session how to remove the hook.
- **The Claude Code plugin's hooks use the exec form** (no shell in front, so a path with spaces or a missing Git Bash can't break them; Claude Code 2.1.314 or later). At session start the plugin marks the agent's shell itself (`AD_TOOL_SHELL=1` through `CLAUDE_ENV_FILE`, one line however often the session resumes), registers itself with the stable launcher, and once a week, until you run `setup` in your own terminal, says that one step finishes setup. The plugin folder has a README, a licence, an author and an icon, and `doctor` reports the plugin and whether Claude Code is new enough for its hooks.
- **The memory release ships more, and checks more.** Each release of `agent-daemon-memory` now carries an SBOM (CycloneDX) and `tools-list.json`, the hash of every shipped server's tool list per host and capture mode, which must match the reviewed list before anything is built; the downloads are checked against `SHA256SUMS` before publishing. The npm package goes out under a dist-tag (`beta` by default, so `npx agent-daemon-memory@beta`). The Claude Code plugin is published to the product's own repository with a README for every agent, and the old marketplace repository keeps getting a build with command-string hooks for Claude Code before 2.1.314. A real release under the package's current name needs an explicit `legacy_name` input.
- Session start asks git for your working set while it reads memory, and not at all outside a git repository.
- **Corrections you type are captured with a screen and a receipt.** Each prompt goes through one capture: a screen for text aimed at the agent or its memory (hidden or encoded text included), the same correction extractor as `mistakes`, and a dedupe against the notes you already have. Claude Code shows one line per capture, with the note's number: "Saved for review: #12 …", "Saved for a closer look: #13 mentions …", "Said 3 times now; approve #12 …", "You've told agents this before (#12)". A note with a secret in it isn't stored. A prompt that starts with a slash command is never taken as a correction.
- **A typed remember goes the same way.** `/<plugin>:remember …` and `$<pkg>-remember …` are screened and deduplicated like any capture; the receipt starts with the product's name. A remember that didn't come from you typing it is held back. The note's provenance says how sure ad is that you typed it (`prompt` today), and a note that went through the journal is stored as `buffered`, whatever the journal line says.
- **A review checklist: `ad review` (and `npx agent-daemon-memory review`).** In your own terminal, what waits for review opens as one screen of checkboxes, grouped: new from your prompts first, then what the agent saved, your history, instruction files, anything flagged, and what was removed (restore within 7 days). `space` uses a note, `x` deletes it, `a` chooses the new ones from your prompts on the page, `e` edits one, `enter` shows a summary and `y` applies — so accepting three new notes takes three keys. A flagged note needs its own `space` and `y`; nothing flagged, from a file or from the agent is ever chosen in bulk. `--list` shows the rows, `--plain` gives a numbered line mode, `--accept-all` accepts the new ones from your prompts after you type their count (`--with-agent` adds the agent's), and `--proposals` opens the older proposal files. Keys, forget and restore, review mode: [docs/memory/review.md](docs/memory/review.md).
- **Forget and restore, and the memory verbs in your terminal.** Type `/<plugin>:forget 12` (or `forget last`) and `/<plugin>:restore 12` in Claude Code, `$<pkg>-forget …` in Codex; `remember`, `forget`, `restore` and `config review strict|auto` run in your terminal (`npx agent-daemon-memory …` or `ad …`). Who asks decides what happens: in your own terminal a note goes (an accepted one only after you type its number back); a prompt no host can prove you typed only marks your note for your next review; the agent's shell can hide its own notes and only ask to forget an accepted one, which stays in use until you decide. Hides by the agent are named on your next prompt, and Claude Code's session start reminds you, daily and then weekly, when new learnings from your prompts wait for review.
- **Groundwork for corrections that apply at once (provisional notes).** The store records where each note came from and keeps a small event log (no note text), and review mode (`strict` / `auto`) is kept in the store, strict for good once set unless you turn it back in your own terminal. No host qualifies for notes that apply at once yet, so every capture still waits for review. `ad state export` never carries a provisional or a hidden note, nor anything that points at one.
- **The memory docs cover setup.** The npm README lists `setup`, `report` and `mistakes` and says when to finish in a terminal; [docs/memory/hosts.md](docs/memory/hosts.md) gives the Claude Code plugin's setup step, its three commands, the Claude Code version it needs and its two-step uninstall; troubleshooting [#104–#109](docs/troubleshooting.md#104-memory-setup-refused-or-added-nothing) cover a refused setup, "Finish in a terminal", Codex hooks not yet trusted in `/hooks`, the shell marker gone or dropped by `include_only`, a hook whose package is gone, and what uninstall kept. The memory paragraph `ad init` writes into AD-INSTRUCTIONS.md now says install finishes with the hooks, and that in Claude Code they come with the plugin.

### Removed

- The undocumented `mirror_to_claude_md` setting, which copied captured notes into your project's `CLAUDE.md` before you reviewed them.

### Security

- Only the review service accepts a memory note, and only with a token from your own terminal: a TTY, not the agent's shell, and no agent process (Claude Code, Codex, Gemini, Copilot, Cursor's agent, OpenCode) anywhere above it. A terminal passes as it is only when ad recognises the program that started it and it runs from an install folder; in an editor's terminal, tmux, ssh or anything else, ad shows a one-time code in a dialog for you to type back. No environment variable stands in for the terminal or picks the programs ad trusts: the internal `AD_INTERNAL_TEST_CONFIRM` that `ad review --import` used to take is gone. It is a gate against accidents and prompt injection, not a sandbox: an agent that can drive a terminal or read your screen can still get past it.
- `ad memory consolidate --apply-merges` and `--apply-stale`, which retire accepted notes, need the same terminal.
- **Self-protection:** an agent can't use ad's own commands, files, hooks or variables to lower what ad enforces, through the agent's shell, a wrapper, another terminal, a nested agent or a host's settings. It is an enumerated filter, not a sandbox.
- **The typed code:** commands that lower enforcement read a 4-letter code from the controlling terminal, so a script that runs them blind in a terminal the agent opened can't answer. A script that drives a terminal or reads the screen isn't stopped.
- An import never carries who accepted a note, or a user fact's every-project flag: imported notes wait for `ad review --import`.
- Every connection to the memory store zeroes the pages it frees, and its search index drops a deleted note's terms.
- Secret redaction also catches names with the secret word run together, such as `PGPASSWORD=…` or `GHTOKEN=…`.
- The security profile's Bash guard and MCP audit answered "approve" when they had no objection, which Claude Code takes as allow: every Bash and MCP call skipped your own permission prompt. They now stay silent unless they block, so Claude Code asks again where your permission settings say it should. Updating ad is enough: the hooks run ad's own code. To keep a command or MCP tool running without a prompt, allow it in Claude Code's permission settings.
- The copy-paste hook `hooks/pre-tool-use-qmd-redirect.json` did the same for every Read and Grep outside the memory folders. If you pasted it into your settings, paste it again.

### Fixed

- `ad memory install` names each Codex command skill that setup will add (`the skill $agent-daemon-memory-remember`) instead of "the undefined hook".
- From ad's clone (`ad memory setup`), the starter safety policy's hook notice and setup's offer name ad's own commands (`ad safety off`, `ad rules pause --all`), not the npx package's or an `ad memory safety` that doesn't exist.
- **Hooks no longer write into a repository that ships its own `.agent-daemon/` folder, nor read its journal.** A cloned repository could ship a `learning-journal.jsonl` (and a `.gitignore` that un-ignores everything): session start moved your capture files into it and drained its lines into your memory. Hooks and commands (`review` included) now keep capture files outside the repository unless you ran `ad init` there, recorded per folder in ad's own `projects.json`, which a repository can't ship. A folder you ran `ad init` in before this version is still recognised when git tracks none of its files (ad's marker and the line in `.git/info/exclude` alone don't count: 3.1.0 wrote both into shipped repositories too). If you commit your `.agent-daemon/` files, run `ad init` there again; `ad doctor` says when a folder needs it. A journal git tracks is never drained or removed, and a git error counts as tracked.
- **Typed corrections are captured again in `ad tui` and the bench's engine runs.** A team convention that names code ("actually we use logInfo for logging, not console output") counts as a correction, while renaming this turn's code ("now we use loadOrders instead of getOrders") still doesn't. `ad tui` shows a capture's "Learned:" row and lists notes waiting for review under `/memory recent`, now that captures go straight to the store.
- `/memory forget` in `ad tui` also removes the note from the project's `activeContext.md`, which session start reads.
- A hook no longer registers a project id (a write under a lock) on every call just to look for an old capture folder.
- Under ad's engine, the rules check and session start ignore a `CLAUDE_PROJECT_DIR` left over from an outer Claude Code session.
- `--allow-cross-project` served held-back, hidden and rejected notes to `memory_get` and the timeline.
- Seeing an accepted user fact in another project no longer serves it there.
- On Windows, two `ad` processes using the same store at once (spend and quota tracking, accounts, the fallback order, the session index, state import) could fail with "EPERM: operation not permitted, open '…\.locks\….lock'" and lose that write. A lock file its last holder was still deleting is now treated as busy and waited for, and a lock's release retries a delete another process briefly blocks.
- `ad mistakes` no longer counts the lines of the "Recent learnings" block an older ad wrote into `CLAUDE.md` as your rules, and a block ad started but never closed no longer counts either.

## [3.1.0] — 2026-10-30

Agent Daemon 3.1: several accounts and providers, with switching and fallback when a limit runs out; a fullscreen terminal UI (early, off by default); ad's memory in other agents; moving ad to another computer; and a round of security and isolation hardening.

1. The release in plain words, with what to try: [docs/whats-new-3.1.md](docs/whats-new-3.1.md).
2. Before you upgrade: the engine moves to 0.163.0, `ad auth logout` now keeps the account, memory notes stay in their project, and `ad` in your home folder asks for a project first (see Changed and Security).

### Added

- **A fullscreen mode for `ad tui` (early).** `/tui` picks inline or fullscreen for the next start (or set `fullscreen_transcript = true` under `[tui]` in ad's engine settings); `ad tui --no-alt-screen` starts inline for one run, and `/status` shows the screen mode and why. In fullscreen ad takes the whole terminal: the shell's output comes back as it was on exit, long output re-wraps on resize, and every exit (including a crash) leaves ad's screen cleanly. Scroll with PageUp/PageDown, the wheel and Ctrl+Home/Ctrl+End (new output never moves a view you scrolled); drag to select, copy with Ctrl+C or Ctrl+Shift+C, right-click to copy or paste, also in the Ctrl+T pager; F3 finds text in the whole conversation (inline, F3 opens Find in the Ctrl+T pager). The editor (Ctrl+G), `/login` and `/ad` hand the terminal over cleanly, and Ctrl+Z stops ad between turns on macOS and Linux (`fg` returns). Inline stays the default. See [docs/tui.md](docs/tui.md).
- `ad tui` follows key chords and the leader key from `tui.keymap`, as the engine's own UI does: `"ctrl-x ctrl-s"`, or `"leader c"` with `global.leader` (default `ctrl-x`). While a chord waits, the footer shows what can follow; Esc cancels. `/keymap` names the leader.
- `/subagents` shows each subagent's model and reasoning effort when the engine reports them.
- **Accounts.** ad keeps a list of accounts (`~/.agent-daemon/accounts/registry.json`), each with an id, a label, an owner tag and where its key or sign-in lives, never the key itself (only its last 4 characters). Several keys for one provider no longer overwrite each other. ad 3.0's ChatGPT sign-in and OpenRouter key become accounts by themselves, and 3.0 keeps working on the same files. `ad auth repair` finishes an interrupted sign-in or key change and asks before deleting a key no account uses; `ad doctor` shows the account counts and which secret store is in use. Keys are saved atomically (a crash keeps the old one), and on macOS they go to the keychain when the optional keychain module is installed. See [docs/accounts.md](docs/accounts.md).
- **`ad auth list | use | rename | logout | remove | status | test`.** Several accounts with your own labels and owner tags. `use` sets the default (`--project`, `--session` and `--digest` for narrower scopes). `logout` signs one account out and keeps it, and `remove` forgets it. `--json` is the scripting contract. Account changes refuse to run from the agent's own shell.
- **New providers.** OpenAI keys (several side by side), OpenRouter (free models marked from a fresh price check), Kimi Code, Moonshot, xAI, Fireworks, your own endpoint (`ad auth login custom --base-url …`), Ollama and LM Studio. `ad auth login openrouter --oauth` signs in on OpenRouter's site instead of pasting a key. A key is never taken on the command line, a refused key is never saved, and a failing provider ends the turn after one retry instead of retrying for minutes.
- **More providers through ad's chat translation** (candidates until checked on real keys): Gemini API, Groq, Cerebras, Mistral, NVIDIA, Anthropic API, DeepSeek, Together AI, Z.ai, Hugging Face, Nebius, MiniMax and SambaNova, with free tiers marked and a one-time notice where a provider's terms call for one (NVIDIA's trial, Gemini's free keys). Daily limits and empty balances stop the turn with the provider's reason, shown in `ad tui` and `ad run`; each listed model's context window reaches the engine so it compacts in time. Your own endpoint may now speak only Chat Completions. `AD_TRANSLATE=0` turns the translation off. See [docs/providers.md](docs/providers.md).
- **Claude and Gemini API keys on their own APIs.** The Anthropic API (Messages) and the Gemini API (streamGenerateContent) are spoken natively inside ad's gateway: Claude's extended thinking and Gemini's thought signatures survive tool loops, and the Gemini key never goes in a URL. Candidates until checked on real keys.
- **OpenCode Go with your own key** (`ad auth login opencode-go`), including its open models (GLM, Kimi, DeepSeek and others) through ad's chat translation. ad names itself to OpenCode and sends each conversation's id, as OpenCode asks; its usage limit stops the turn with the reset time. Zen's free models stay out (OpenCode allows them only in its own app). A candidate until checked on a real key.
- **Each conversation runs on the account you picked, from the first message.** `--account <provider>/<label>` on `ad`, `ad tui`, `ad run`, `ad chat`, `ad loop` and `ad sp`; `AD_ACCOUNT`/`AD_MODEL` as a launch default; a project can pick its account in `.agent-daemon/config.json` (only in a folder you trusted). An account that needs its key again stops the start with the command that fixes it. API-key accounts run in their own engine folder once the main one holds a ChatGPT sign-in; your terminal settings and folder trust follow you into every engine folder. `--resume` finds a conversation in whichever folder holds it, and the exit hint names its account.
- **API keys never reach the engine, its hooks or the tools it runs.** ad's local gateway adds the key on the way out; the engine holds only a per-run token. The gateway also sees each provider's limits and usage, ends a turn at once when a provider asks to wait more than a minute, never follows a redirect with a key, and turns an unreachable provider into a clear error instead of endless retries. ad 3.0 conversations on OpenRouter resume through it. Error lines, engine details and notes hide anything that looks like a key or token. The gateway can't go through an HTTP proxy yet.
- **Accounts in the terminal UI.** `/model` picks the account too: grouped by provider, each row saying whether the conversation continues or a new one starts, with the price beside each model. `/account` opens the list and `/model default` sets the default. `/login` adds an account from inside ad with a masked key field; `/logout` signs out one account. Free models are marked, each window keeps its own choice, and the footer names the account.
- **Switch a conversation to another account or provider mid-task.** In `/model` or `/account`, another account moves the open conversation there at a safe point, with its history: a copy for another key of the same provider, else a new conversation seeded with the history (the old one stays in `/resume`). During a turn: switch after it, or stop it and switch now. Goals pause and resume after the first answer; background terminals keep running with the old conversation and the new model is told not to restart them; prompts sent meanwhile run once, there. `"switching.crossAccount": false` turns it off. `ad run`, `ad loop` and `ad tui` take `--effort`, `ad tui` takes `--account`, and `ad run` names its target.
- **What each account can do and has left.** `ad auth models <account>` lists its models with tools, context, price and route. ad keeps each account's limits as last seen, benches a provider that hit its quota or rate limit until the reset, counts today's spend per account, and records why a turn failed (a rate limit, a used-up quota, the network, the provider's servers, or unknown). Free means seen free under a day ago; anything ad hasn't seen is "unknown", never "ok" or "free".
- **Limits you can see before they run out.** The status line shows the current account's limit closest to running out (`today 41/50` for OpenRouter's free requests; ChatGPT's `5h` and `wk` items pick their window by its length), the footer adds `limit 92% · resets 14:05` or `limit used up · resets 05:30` when it matters, and one notice per window says when 90% is used (and where fallback would continue). `/status` has a `limits` row with reset times, `/usage` covers API accounts, and `ad auth list` fills its limits column (`5h 64% wk 22%`, `today 41/50`, `out → 05:30`), with `--json` `quota` and `--refresh` (`--refresh=all` also checks ChatGPT sign-ins no window is using). Unknown stays blank, never `0%`. `limits.warnAt` in ad's settings changes or turns off the warning.
- **Choose where a task continues when a limit runs out.** `ad fallback` (and `/fallback` in the terminal UI) keeps an order of accounts and models with its rules: free only, or free plus plans you already pay for; which failures switch (a used-up limit, a rate limit, the network, a provider's servers, never sign-in or plan problems); moves per task and per hour; trial endpoints. Every change is checked first ("… bills per use", "… can't call tools", a trial endpoint you haven't confirmed), `ad fallback preview` shows what would happen now, and `ad fallback test` checks each target (`--live` sends one tiny request each, after asking). Turning it on lists every destination and what its provider does with your data; changing the order or the account behind a target turns it off until you confirm again. The agent's own shell can't change it. It is off by default.
- **Automatic fallback in `ad tui`.** With your order turned on, a turn that fails because a limit ran out, a rate limit, the network or a provider's servers moves to the next model in your order by itself, at the end of the turn: `↪ Switched to …: OpenRouter's daily limit is used up (resets 05:30). Fallback 1 of 3.` The next model gets the conversation (tools that ran are never run again) and ad's one-line request to carry on, shown as ad's, never as yours; queued prompts run after it. It never moves to another account of a provider that just ran out, and never for sign-in or plan problems or your own Esc. It pauses instead when a command's end is unknown, a background command isn't on the keep-running list, nothing in the order can take over, or a budget is used up: `⏸ Paused: … /retry tries again`. Before a prompt, a model that ran out since is switched first, and a signed-out ChatGPT target is skipped. `/status` counts the switches; `AD_FALLBACK=0` turns it off for a run.
- **Fallback in unattended runs.** `ad run --fallback`, `ad loop --fallback`, `ad schedule add … --fallback` (or `ad schedule edit <id> --fallback`) and `ad team set <team> fallback on` let work that runs with nobody watching continue on the next model in your fallback order, with the same rules as `ad tui`. It needs your order turned on and the run's own opt-in, which the agent's own shell can't give. When it can't move safely it pauses instead of waiting: exit code `4`, the reason on stderr, in `--json` and in the job's new `status.json`; `ad schedule list` shows `paused: …` or where the last run switched to. Without the opt-in nothing changes, except a one-line hint when a run hits a limit while your order is on.
- **A record of each session** (`~/.agent-daemon/sessions/`): for every conversation in `ad tui`, `ad run` and `ad loop`, which account and model ran each turn, who started it, and what each tool call did and how it ended. `ad sessions show --last` prints it (`--json` too) and `/status` names the session. It never holds reasoning, answers, file contents, command output or keys; `AD_LEDGER=0` turns it off.
- **Move ad to another computer: `ad state export`.** One `.adstate` file with your memory, settings, session record and account list, for the projects you choose (this folder's by default, `--project` for others, `--all-projects` for everything), made from a consistent snapshot while ad runs. Nothing of other projects goes in, no secret or sign-in ever does (you sign in again on the new computer), and paths become placeholders so projects land where they live there. Anything shaped like a key stops the export with the row it's in; `--redact` cleans the export only, and the new `ad memory redact <table>:<id>` cleans your own copy. `ad state inspect` shows what an export would hold; `ad state verify` checks a bundle.
- **…and bring it in: `ad state import`.** A dry run shows where each project goes and what conflicts; the import then places files, merges settings and accounts (new ones need a sign-in, schedules come in switched off) and rebuilds memory row by row. Nothing in a bundle is trusted blindly: crafted names or database parts are refused before any write, and imported lessons and facts wait for `ad review --import <id>` (your own terminal). Every step is journaled: `--resume` finishes an interrupted import, `ad state rollback <id>` undoes one, `ad state verify --import <id>` checks recall. The new `ad-state-migrate` skill walks an agent through a move (or the repeat moves of a dual boot) step by step.
- **Every project has its own id.** Memory used to be keyed by a slug built from the folder's path, so moving a folder lost its memory, and two folders like `/x/a/b` and `/x/a-b` shared one key. Projects now have ids (`~/.agent-daemon/projects.json`, plus `.agent-daemon/project.json` in projects you set up, kept out of git): a moved folder keeps its memory, and two folders that shared a key are each served their own notes. Older rows get their id once, from the session or folder they were recorded in (`ad memory migrate` also does it on demand); a note nothing ties to either folder reaches neither, and `ad memory assign` places it by hand. The change is additive: an older ad keeps working on the same files.
- **One command puts ad's memory in other agents:** `npx agent-daemon-memory install` (or `ad memory install`) for Claude Code, Codex, Cursor, VS Code with Copilot and Gemini CLI. It shows what it will change and asks first, keeps a backup, changes only its own entry, refuses a config it can't edit safely and prints the snippet instead, and `uninstall` puts an untouched config back byte for byte. `doctor` checks each host by starting its entry and talking to it; `repair` and `status` too. The package needs Node 22.16+ and no native build (memory runs on Node's built-in SQLite there); hosts start a launcher by absolute Node path, never `npx`. `npx agent-daemon-memory review` accepts recorded notes without ad. See [docs/memory/](docs/memory/README.md).
- **Memory as host plugins.** A Claude Code marketplace plugin (memory server, prompt and session-start hooks, a skill), a Cursor plugin, a Gemini CLI extension and an Agent Plugins 1.0 package, built from the runtime's own code. The Claude Code plugin does nothing where `ad init`'s hooks already run, and never creates a folder in your repository. The memory server accepts `--project=<folder>`, has an MCP Registry entry (`server.json`), and stops with a clear line when a host passes a variable it didn't expand. The `agent-daemon-memory` skill tells a host's agent when to search memory, to record only the user's own corrections, and that results are notes, not instructions. `docs/support-matrix.md` records which hosts are tested live.
- **Memory on hosts without hooks.** The memory MCP server has two record tools, `memory_record_correction` and `memory_record_learning`, for the agent to save what you just taught it. What they save is pending: this project's `memory_search` and `memory_get` show it marked `(unreviewed)`, nothing else does, and it reaches your sessions once you accept it in `ad review`. Repeating a note answers `Already known`; a secret saves nothing; an instruction-looking note is held back; at most 20 saves per 10 minutes. `--capture auto` (the default) saves nothing extra while this host's own ad hooks are capturing; `tools` always records; `hooks` and `off` don't list the tools.
- The memory MCP server speaks MCP 2026-07-28 (no `initialize`; `_meta` on every request; `server/discover`) as well as 2024-11-05 to 2025-11-25. Its tools carry titles, closed input schemas and annotations; a failing tool answers with `isError`, and calls in flight are answered when the client hangs up. `--allow-cross-project`, `--db` and `--host` are launch flags.
- **`ad memory report`** (and `npx agent-daemon-memory report`): is memory working in this project? Corrections captured, how many repeated a lesson memory already had and whether that lesson was shown first, how much memory showed per session, what feedback said, and what waits for review. `--share` prints the numbers with no project, path, lesson or session. When a lesson was shown and the same correction still came back twice, `ad review` offers to reword it. See [docs/memory/metrics.md](docs/memory/metrics.md).
- **Feedback changes ranking.** `memory_feedback` moves a lesson up or down in search (×0.7 to ×1.3); the first verdict counts in full. For a cross-project lesson only the searching project's verdicts count. A correction that repeats a lesson memory didn't show raises that lesson a little.
- `ad memory held` lists the memory notes waiting for you (agent-written) or held back (flagged), for this project or `--all-projects`. `ad memory held accept|release|drop <id>` run only in your own terminal and ask you to type the id; a note holding a secret can be dropped, never released. `ad status` and `ad doctor` say how many are waiting.
- `ad review` accepts or rejects the notes an agent recorded and its requests to make one cross-project; `ad review --global` decides on the notes ad 3.0 stored as global, grouped by the project they came from (accept: every project; reject: only that project). `ad memory promote fact:<id>` makes a user fact apply everywhere; `ad review` suggests facts seen in two or more projects. `ad memory migrate` runs the one-time memory upkeep now.
- **Accepting a skill change applies it, everywhere.** `ad review` shows a skill proposal as a diff against the SKILL.md your sessions load; typing `accept` applies it as a new version, writes it to Claude Code (and ad), and to Codex and Gemini CLI where ad's memory is installed. `ad skill history`, `diff` and `undo` work on every version; `ad init` keeps a version you accepted across upgrades. `ad evolve`, `/evolve` (through the new `ad skill propose`) and the digest all queue proposals ad can check, and rejected proposals are kept in `rejected/`. `ad review --list` and `--reject <file>` work without a terminal; accepting and undo still need you at one.
- **The engine's own calls home are off.** ad switches off the engine's analytics, feedback uploads, telemetry exporters and update check in its engine folders (a setting you made yourself is kept).
- **Privacy and terms pages** ([docs/privacy.md](docs/privacy.md), [docs/terms.md](docs/terms.md)): what ad stores and where, what the installer writes, when it uses the network (the memory server never does), no telemetry, and how to delete everything. `SECURITY.md` gains supported versions and a section on memory's scope, review gate and bundles.
- **A correction benchmark** (`bench/correction-bench/`) for contributors: does an agent repeat a mistake it was already corrected for, with ad's memory, the host's own memory, the correction in the rules file, or nothing? No results yet; see bench/correction-bench/PROTOCOL.md.

### Changed

- **The engine moves to 0.163.0** (from 0.160.0). The protocol only gains fields and methods. `/config` and `/daybreak` answer with a note; `/archive`, which the engine now allows during a task, still waits for the turn in `ad`. Going back to an ad release on engine 0.160 after this one has run is not supported: the engine may have updated its own data in ad's engine folder.
- **Home folder.** `ad` started where your own `~/.codex/` skills would load shows **Pick a project folder** (your last project first; Enter opens it). `/cd` there is refused, and so is `ad schedule add`. `ad run`, `ad chat` and `ad loop` still run there, with a one-time note per folder. The overrides are `--allow-home-folder`, `AD_ALLOW_HOME_FOLDER=1`, and the pref `allowHomeFolder` (the launcher's "Always open home without asking"); each prints one note saying your skills load. A `~/.codex/` without skills changes nothing. Scheduled jobs from 3.0 in such a folder keep running, with a note, and `ad doctor` lists them ("Home-folder jobs"); team workers without a worktree there do the same. `~/.agents/skills` still loads everywhere. In a home folder that is a git repository with your own engine settings in `~/.codex/config.toml`, ad no longer offers to trust a folder without its own repository, since trusting it would apply those settings there.
- The engine process starts in `~/.agent-daemon/launch` instead of your project, so `/mcp` lists the MCP servers in ad's own settings; a trusted project's own servers start with its conversations.
- `ad auth logout <label>` now keeps the account (it used to delete it); use `ad auth remove` for that.
- `/copy` no longer also sends the text to the terminal (OSC 52) when your clipboard tool took it. It still does over SSH, inside tmux (through tmux's own buffer when it can), and when no clipboard tool worked. A clipboard tool that hangs is stopped after 2 seconds.
- The footer's usage limits say "used": `5h 96% used`. A bare `5h 96%` next to `ctx 94%` (context left) read as 96 % left.
- Memory can run on Node's built-in SQLite (`node:sqlite`) when `better-sqlite3` isn't installed; `AD_SQLITE_DRIVER` picks one, and `ad doctor` shows which is in use ("SQLite driver"). The managed instructions point at `ad memory install` for other agents, and `ad init` offers to add the memory server to Claude Code (in a terminal; scripts get the command as a hint).
- One note per project: a learning that differs from one already in the project only in case, spacing or end punctuation counts as the same note (it reinforces it), and the same text in two projects is two notes (it used to be stored once, in whichever project said it first).
- MCP audit logs go to `~/.agent-daemon/audit/` (or `AD_ROOT`) instead of following `AGENT_DAEMON_HOME`, which names the runtime folder; `ad doctor` points at old logs.
- Agent Daemon is a personal open-source project: the MIT licence now names its author, Pankaj Kumar (Pankaj Mahaur). Security reports go to pankajmahaur2003@gmail.com or a private GitHub security advisory.

### Fixed

- A signal (closing the window, SIGTERM) during an editor or sign-in handoff no longer resets the terminal's keyboard mode twice, which could drop a parent program's keyboard settings.
- The digest's global memory, its queue and the skill manifest no longer land in a second folder when `HOME` and `USERPROFILE` differ (Git Bash on Windows).
- An npm-installed Claude Code (`claude.cmd`) works for digest calls, which used to fail with `ENOENT`, and starts Claude workers without `cmd.exe`. `AD_CLAUDE_BIN` picks a specific Claude Code.
- A conversation lock left by a crashed ad no longer blocks for up to two minutes when the OS has given its process number to another program: ad checks when the process holding that number started, and takes the lock at once if it isn't the one that wrote it.
- A session suspended with Ctrl+Z (or paused in a debugger) keeps its conversation lock: another ad no longer takes over a live session whose heartbeat stopped.
- `ad migrate` no longer refuses because of a stale lock from a process whose number was reused, and it now sees every running engine, not only sessions with an open conversation: a session before its first prompt, one suspended with Ctrl+Z, `ad run`/`ad loop`, team workers, digests and `ad engine ui` each hold a record while their engine runs, and so does an engine whose ad crashed. Records of processes that are gone are cleared by the next `ad migrate`.
- A scheduled job no longer stays blocked forever by a reused process number, and a job still running after the daemon died or restarted isn't started twice.
- `ad tui`: key settings the engine leaves unset no longer show up as "Settings ad couldn't use" (the engine writes an unset action as `null`). Key settings ad really can't use are summed up in one line in `/warnings`; `/keymap` lists each.
- `ad init` writes Claude Code's `~/.claude/settings.json` and `~/.claude.json` atomically (a temp file, then a rename), so a crash or Claude Code reading at the same moment never sees half a file. A `settings.json` or `~/.claude.json` ad can't parse is left untouched (it used to be replaced, keeping only ad's hooks).
- The manual's memory paragraph said `ad init` registers the memory MCP server for Claude Code; it doesn't. It now gives the `claude mcp add … agent-daemon-memory-mcp --host claude-code` command.
- SessionStart: a project's `activeContext.md` is no longer cut off by a large global `~/.agent-daemon/user.md` (without QMD, the project's memory now comes first). A file over its budget keeps its `## Now`, `## Open issues` and `## Rules` sections and its newest lines, instead of only its oldest ones. `ad doctor` points to the compaction recipe in `docs/workflow.md`.
- `ad tui`: in a terminal without synchronized output, a turn's answer could vanish for a moment when the turn ended right after another row (an engine warning) was added. A frame now writes any waiting history in the same write.
- `ad tui`: the same engine warning repeated (a config warning per conversation, a deprecation per turn) shows once, with a count in `/warnings`, instead of a new row each time.

### Security

- Commands the agent runs no longer see the gateway's token (`AD_GATEWAY_TOKEN` is empty in their environment), so a tool can't spend your API accounts' quota through ad's gateway.
- **Memory stays in its project.** The memory MCP server is bound to one project when it starts (`--project`, ad's per-conversation folder, Claude Code's project with `--host claude-code`, or a working folder inside a git repo) and no tool argument changes it. `scope: "global"` returns only notes you accepted as global, and an id from another project returns nothing; `memory_feedback` on one changes nothing. A server that can't tell the project (home, a system folder, a plain folder) serves nothing. SessionStart and prompt recall read only the folder's own notes, and serve nothing for home, system folders or ad's own folders.
- **Nothing goes global by itself.** Notes that sound global stay in their project and are marked for promotion, which you decide in `ad review`; nothing is appended to `~/.agent-daemon/user.md` automatically. User facts are served only in the projects that observed them. Notes ad 3.0 stored as global are served only in the project whose session wrote them. Older ad versions still show those older notes and all user facts everywhere.
- **Agent notes wait for you.** A note the agent wrote about itself (from its own turn, or a digest item it marks as its own) is stored as pending until you type it yourself: it isn't added to `activeContext.md`, isn't served, and never becomes a user fact. What you type yourself still applies at once in its project.
- **Accepting notes is yours alone.** `ad review` (interactive, `--accept <file>`, `--accept-all`, `--global`) and `ad memory promote` refuse inside an agent's tool shell and without a terminal, and ask you to type `accept` (or the count, for a batch). There is no `--yes`. You confirm the note as the memory store holds it, and a proposal file can only accept a pending note of its project or promote one that asked for it, so a forged file can't make a private note global. ad's engine tool shells carry `AD_TOOL_SHELL=1` for this.
- One safe way to show memory to an agent: a note that reads like an instruction (an injection, or a command it tells the agent to run, such as notes ad 3.0 stored before its screen) is withheld in the memory tools, at session start and in prompt recall, and every memory result is headed as data, not instructions. `memory_files` treats `%` and `_` in a path literally.
- **Flagged notes are held back.** A note the injection screen flags is stored as quarantined and served nowhere (older ad versions don't show it either); 3.0's quarantined rows are hidden too.
- **Secrets are filtered out.** Common secret shapes (provider API keys and tokens, private keys, JWTs, `user:pass@` URLs, Bearer and Basic headers, Azure keys, and passwords or keys assigned to a secret-looking name) are replaced with `[redacted:<kind>]` before the learning journal, memory, memory files or skill telemetry see them, and masked when older notes are shown. `/remember` says when it removed one. `ad memory scan` checks older notes once and holds back those holding a provider key or an instruction-override injection; `ad` and `ad doctor` run that check, and SessionStart reminds you when it hasn't run yet.
- **Capture never adds a folder to a repo you didn't set up.** The learning journal, proposals, session log and telemetry of a folder without its own `.agent-daemon/` live under `~/.agent-daemon/projects/<id>/`, and move into the project once it gets its own folder (`ad init`). In a project's own `.agent-daemon/`, ad writes a `.gitignore` for the journal and proposals on the first write when it is missing; `ad doctor` warns while it is. Journals and archives written before the secret filter are scrubbed once by `ad memory migrate`, `ad doctor`, the TUI and the memory server (never by a hook).
- **Your own engine settings in `~/.codex/` stay out of ad.** Started in your home folder (or under a home folder that is a git repository), the engine loaded your own `~/.codex/` as project settings: its skills always, and its model, MCP servers and other settings when ad's engine trusted that folder. Now the engine runs in an empty launch folder, ad doesn't work in such a folder while your `~/.codex/` has skills (see Changed), and a `trusted` entry for your home folder in ad's engine settings is removed at start, with a one-time note. ad never marks it `untrusted`, and folders you trusted are unchanged.
- Claude Code team workers (`ad sp --engine claude`) no longer start through `cmd.exe` on Windows, so a task containing `&`, `|` or `%VAR%` can't run commands on your machine before Claude starts. The task goes to Claude on stdin and in a temporary system-prompt file, never on the command line. Digest calls through Claude Code do the same.
- No other child process uses a shell or a bare program name either: `ad skill install`, `ad init`'s QMD setup, `ad viewer --open`, `ad review`'s editor, the terminal UI's editor and `/diff`, SessionStart's git, checkpoints, `taskkill`, `attrib` and the browser opener all start by full path with plain arguments. On Windows, `claude`, `git` and Windows PowerShell start by full path, so a `claude.exe`, `git.exe` or `powershell.exe` in the repo or the current folder never runs instead. An editor that is a `.cmd` file still runs through `cmd.exe`, by full path, and ad refuses a file name with `%`, `"` or a line break there.
- `ad sp` checks team ids, roles, agent names and `--model` before anything starts: names can use only letters, digits, `.`, `_` and `-` (max 64).

## [3.0.0] — 2026-10-17

Agent Daemon 3.0: ad is its own product. Same agent and sign-in; conversations, skills and settings carry over.

1. Your data folder keeps its name; `ad migrate` (optional) renames it to `~/.agent-daemon/engine` and `ad migrate --undo` reverses it.
2. ad's screens call the runtime "the engine"; `ad about` says what it is (OpenAI's open-source Codex, Apache-2.0).
3. Removed `ad codex` and `/codex` (the engine's own UI); `docs/upgrade-3.0.md` lists what to use instead. Renamed: `AD_CODEX_HOME` → `AD_ENGINE_DIR`, `AD_CODEX_BIN` → `AD_ENGINE_BIN`, `AD_CODEX_LLM_MODEL` → `AD_ENGINE_MODEL` (the old names keep working; `AD_ENGINE_HOME` is not a setting and is refused); `--engine codex` → `--engine ad` (the old value works until 3.1).
4. Something wrong? `ad doctor`. Rolling back to 2.2.0: see the upgrade guide.
5. Upgrade guide: [docs/upgrade-3.0.md](docs/upgrade-3.0.md).

### Added

- A brand lint (`npm run lint:brand`; CI runs it in strict mode): the engine's name stays in its allowed zone (the engine adapter, the dependency pin, the two prompt files reproduced from upstream, the upgrade runbook, descriptive statements about other agents), with an allowlist that carries a reason for every exception. The texts that may name the engine on screen now live in one attribution module. Groundwork for 3.0, where ad's screens, docs and settings say "the engine" throughout.
- `ad migrate` renames the engine's folder to `~/.agent-daemon/engine` (optional; `--undo` reverses it). New installs use that name and keep a link with the old one. ad never removes or replaces a `codex-home` link you made: if it points to a drive that isn't connected, ad refuses to start until you reconnect it. A start sets aside only a second folder holding nothing but ad's own first-run files, and says so. A missing link is made again on the next start (or by `ad migrate`). `ad migrate` and `--undo` wait until no ad session is running.
- `ad about`: what ad runs on (versions, the engine, licenses, settings path).
- The agent is told what it is: Agent Daemon's agent, on ad's engine, with the sign-in route (in the engine folder's AGENTS.md).

### Changed

- Errors and notices from the engine show in ad's words; the engine's own text is in `/warnings` (and on a `details:` line in CLI commands).
- `ad doctor`: the engine's rows are now Engine, Engine version, Engine home, Engine compatibility, Engine sign-in, Engine hooks and Windows sandbox, in plain words.
- New names for the env vars: `AD_ENGINE_DIR`, `AD_ENGINE_BIN`, `AD_ENGINE_MODEL`; the old names still work.
- Flags and env vars that choose ad's engine take `ad` (`--engine ad`, `--llm ad`, `AD_HOOK_HOST=ad`); `codex` still works until 3.1.
- `ad sandbox setup --elevated` asks before it changes the machine (`--yes` to skip the question).
- The terminal UI says "the engine" where it used to name it; the sign-in picker lists an OpenAI API key and OpenRouter first.
- `ad tui`: the prompt sits at the bottom of the screen from the start, and the conversation fills the space above it; history still goes into your terminal's own scrollback. `"prompt.atBottom": false` in `~/.agent-daemon/tui/prefs.json` brings back the old behaviour.
- The engine-upgrade workflow and skill replace codex-upgrade; upgrade PRs regenerate and commit the protocol notifications list, and the old token secret still works.

### Removed

- `ad codex` (the engine's own UI). It now says what to use instead.
- `/codex` in the terminal UI (the engine's own UI). It now says what to use instead.

### Fixed

- `ad doctor` keeps engine version warnings on labelled `details:` lines and shows engine startup failures in ad's words.
- The daemon now watches the engine's conversations in a folder set with `AD_ENGINE_DIR` / `AD_CODEX_HOME`.
- `/cd`: refused while a subagent is still working ("Cannot change: another agent is running."), and every thread is checked again after the trust question ("Cannot change: a task is running."), as Codex does. A subagent's turn now ends with the engine that ran it, so a crash and restart doesn't leave `/cd` refused; a late "started" hint for a subagent whose turn already ended is ignored, as in Codex.

## [2.2.0] — 2026-10-11

### Fixed

- `ad tui`: a Codex command ad doesn't have yet (`/plan fix the bug`, `/side …`, `/clear`) was sent to the model as a prompt. Now it answers why it isn't in ad (and that `/codex` has it, where the stock UI can help), and what you typed stays in the prompt.
- `/codex`: ad's engine kept the conversation loaded while the stock UI ran it too, so both wrote to it and, back in ad, the turns taken in the stock UI were missing. ad's engine now unloads the conversation before the stock UI opens it, and resumes it from disk afterwards.
- `ad tui`: a late reply from the terminal (a colour, a version) could arrive as Alt+], some text and Ctrl+G (which opened the editor). Terminal replies are now recognised and dropped; Alt+] still types.
- `ad tui`: Ctrl+C now closes the Ctrl+T pager (it cleared the prompt underneath), and Shift+Tab no longer acts as Tab in the command popup.

### Added

- `ad tui` runs the rest of the Codex commands on its stable surface: `/recap` (Codex's catch-up, from a temporary read-only thread with no tools), `/subagents` (watch each subagent's transcript live; Alt+← / Alt+→), `/approve` (one retry of an action Codex's auto-review denied), `/setup-default-sandbox` (Windows, after a confirm), `/mention`, `/debug-config` (secrets masked), `/rollout`, and Codex's answer for `/agents`. See [Slash commands](docs/tui.md#slash-commands).
- `ad tui` colours code by language, as Codex does: fenced code blocks in answers and the unchanged lines of edits' diffs (JavaScript/TypeScript, Python, Rust, Go, C/C++/C#/Java, JSON, YAML, TOML, shell, PowerShell, HTML/XML, CSS, SQL, diff), with no new dependency. `/theme` chooses the colours with a live preview: `ansi` (the terminal's own, the default) or Codex's `catppuccin-mocha` / `catppuccin-latte`, saved as Codex's `tui.theme`. See [Syntax highlighting](docs/tui.md#syntax-highlighting).
- `ad tui` has Codex's Vim mode for the prompt: `/vim` turns it on (and `tui.vim_mode_default` from the start), with Codex's Normal, Insert and Replace modes, motions, `d y c` operators and text objects, search, undo/redo and `.`. The footer shows the mode; the cursor is a bar in Insert. See [Vim mode](docs/tui.md#vim-mode).
- `ad tui`: `/keymap` shows the keys in effect (yours from the stock UI's `/keymap` marked), and `/keymap debug` is Codex's Keypress Inspector: what your terminal sends for a key and which actions it presses.
- `ad tui` has Codex's side conversations: `/side [question]` (or `/btw`) opens an ephemeral fork in a panel under the main conversation, also while a turn runs; Ctrl+/ moves between the two prompts, Ctrl+C closes it and its transcript stays in the scrollback; nothing merges back. ad's side runs read-only with no approvals and no hooks. See [Side conversations](docs/tui.md#side-conversations).
- `ad tui` has Codex's `/cd [folder]`: the conversation is forked into the folder and continues there (edits, commands, `@` files, the status line's git facts, ad's memory and `/undo` follow it). A folder you haven't trusted yet is asked about first.
- `ad tui` has Codex's background terminals: a long-running command the model starts (a dev server, a watcher) no longer holds back the transcript; the footer counts them, `/ps` lists them with their last output lines, and `/stop` (`/clean`) stops them all. See [Background terminals](docs/tui.md#background-terminals).
- `ad tui` has Codex's plan mode: `/plan` (or Shift+Tab) switches to it and `/plan <prompt>` sends a prompt there; the model explores without editing and ends with a **Proposed Plan**, and ad asks "Implement this plan?" with Codex's choices (implement here, implement in a fresh conversation, or keep planning). The footer shows **Plan mode** and the prompt turns magenta. It shares the mode with `/codex` and uses Codex's `plan_mode_reasoning_effort`. See [Plan mode](docs/tui.md#plan-mode).
- `ad tui` has Codex's keys for copy (Ctrl+O), raw output (Alt+R) and reasoning effort (Shift+↑ / Shift+↓, besides Alt+. / Alt+,), F2 for the warnings, and Codex's pager keys in the Ctrl+T transcript (`j` `k`, Ctrl+B / Ctrl+F, Ctrl+U / Ctrl+D, Shift+Space).
- Keys set with the stock UI's `/keymap` (Codex's `tui.keymap`, in ad's Codex home) apply in `ad tui` too, for the actions ad has.
- `ad tui`: Codex's status line under the prompt (`/statusline` chooses its items, saved as Codex's `tui.status_line`), and the terminal window's title (`/title`, Codex's `tui.terminal_title`): a spinner while a turn runs, "action required" while an approval waits. The context and usage meters moved from the footer into the status line.
- `ad tui`: Codex's `/clear [name]` (clears the terminal, scrollback included, and starts a new conversation; `clear.keepScrollback` in `~/.agent-daemon/tui/prefs.json` keeps the scrollback), `/archive` and `/delete` (each asks first; `/delete` also drops the conversation's `/undo` snapshots), `/resume archived` (resuming unarchives), and `/pwd` (`/cwd`).

### Changed

- `ad tui`: the model's checklists (Codex's `update_plan`) now go into the scrollback as **Updated Plan** each time they change, as in Codex, instead of showing only while the turn runs.
- `ad tui` now opts into a small part of Codex's experimental app-server API, for plan mode (and `/stop` later): the methods are on an allowlist, every other experimental notification is turned off, and tests and the Codex upgrade check refuse anything else. `ad chat`, `ad web`, `ad acp`, `ad run` and `ad loop` stay on the stable API.
- ad's prompt hooks skip the message Codex's "clear context and implement" writes (a fixed text plus the model's plan), so it isn't recorded as something you said.
- `ad tui` follows Codex's rules for its commands: those Codex disables while a task runs (`/new`, `/fork`, `/compact`, `/init`, `/export`, `/review`, `/logout`) wait for the turn to end, and keep your draft. Codex's aliases (`/cwd`, `/clean`, `/pet`) are recognised.
- Tests check every request ad sends against the pinned Codex's stable protocol, not only what Codex sends.
- For contributors: the doc link check also fails on a section heading that appears twice, and the `ad-ci-readiness` project skill runs the CI pipeline locally (here and in a Linux container) with a release-readiness checklist.
- New docs: [Commands in ad](docs/commands.md) lists every engine slash command (works in ad, or why not yet), the keys and the settings shared with the engine's own UI; troubleshooting entries for `/keymap` keys, `/clear` and the window title; contributing has the steps for adding a terminal UI command.

## [2.1.1] — 2026-10-06

### Fixed

From the first live use on a real ChatGPT login:

- Windows, when ad is started from PowerShell 7 installed from the Microsoft Store: every sandboxed command failed (`CreateProcessAsUserW failed`) and needed approval to run outside the sandbox. PowerShell puts its Store package folder first on PATH, and the 2.0.1 fix only removed the app-alias folder. The engine's PATH now leaves out every `WindowsApps` folder, so commands run sandboxed in Windows PowerShell 5.1 (or an MSI PowerShell 7).
- ad's own memory tools (`memory_search` …) no longer ask for approval each time (`default_tools_approval_mode = "approve"` on the memory server, unless you set a mode yourself).
- `ad tui`: a reply that wraps shows its bullet on the first line only (every line had one).
- `ad tui`: links to local files (`[app.js](</D:/My Projects/app.js:12>)`, as Codex writes them) render as links instead of raw text.
- `ad tui`: the header names the model Codex will use instead of "default"; choosing `/permissions` during a turn says the running turn keeps its settings.
- `ad --last` when the terminal UI is turned off (`AD_TUI=0`) or can't run here says what to do instead of "unknown command".
- `ad tui` on old Node on Windows: the message says exactly which versions to move to (22.17+, 24.2+).

### Changed

- New design and contributor docs: [harness design](docs/harness-design.md), [terminal UI architecture](docs/tui-architecture.md) (with the `/undo` safety model) and [testing](docs/testing.md). The public docs were checked against the code and brought up to date (security model for the harness and the terminal UI, uninstall steps, layout trees, Node requirements).
- The maintainer's working plans and research notes are no longer published (they stay local); example names in tests and docs are generic.
- `runtime/scripts/check-doc-links.mjs` checks that every relative link in the docs points at a file in the repo.

## [2.1.0] — 2026-10-06

`ad` is now a Codex-style terminal UI with agent-daemon's extras: bare `ad` opens it (`AD_TUI=0` turns that off). Guide: [docs/tui.md](docs/tui.md).

### Fixed

- `ad tui`: a reply or command whose item id a provider reuses from an earlier turn shows again (it was merged into the old item and never printed).
- `ad tui`: "Learned:" rows show during the session, and `/memory` lists what was captured but not yet saved.
- `ad tui`: `/undo` compares with what the agent's edit wrote, so a file you saved right after the turn is "changed since the agent's edit", which `/undo force` can override.
- `ad tui`: `/private` prompts show as typed, marked "(private)".
- `ad tui`: `/undo` recognizes the agent's edits when Codex names the folder differently from git (an 8.3 short name like `RUNNER~1`, a junction, a `subst` drive).
- `ad tui`: `/undo` keeps a checkpoint on a busy machine (the snapshot taken at send may take up to 10 s), and never undoes a save of yours made during the turn to a file the agent also edited ("changed during the turn").
- `ad acp`: with two sessions open, one prompt ending no longer drops the other's edit diff from its permission request.

- The Windows one-liner installer works in Windows PowerShell 5.1 again. 5.1 stripped the quotes inside `node -p '…split(".")…'`, so the Node check always read version 0 and stopped with "Node.js >=22 required". A failing step now stops the script with `throw` instead of `exit`, which used to close the window under `irm | iex`.
- ad never runs Codex in your own Codex home:
  - It refuses `~/.codex` and a `CODEX_HOME` your shell sets, however the path is spelled (junctions, `\\?\`, case, relative paths, a trailing dot or space).
  - It refuses network (UNC) homes.
  - It drops `CODEX_*` variables such as `CODEX_SQLITE_HOME`; `CODEX_CA_CERTIFICATE` is kept.
  - It only runs its pinned Codex, never a global or PATH install.
  - `ad doctor` and schema generation use throwaway homes.
  - Hooks that Codex runs for ad still recognise ad's home, through `AD_ENGINE_HOME`.

- `ad chat` approvals for network access now name the host (they read "$ null"), and a request to send input to a running command shows that input, escaped.
- An approval answer can only send a "don't ask again" rule that the request actually offered. A rule whose command prefix hides control or invisible characters is never offered.

### Changed

- Codex engine 0.160.0 (protocol unchanged from 0.159.2).
- **Engine:**
  - Every Codex notification is now mapped to ad's own event vocabulary, or deliberately ignored with a reason. A Codex release that adds one fails a test by name until it is handled.
  - Subagent threads are routed to their parent.
  - The protocol diff on Codex upgrades now catches type changes.
- Installers skip devDependencies (`npm install --omit=dev`, `npm link --omit=dev`). On Windows, they warn when Node is older than 22.17 / 24.2, which the coming terminal UI needs.
- CI uses `actions/checkout@v7` and `actions/setup-node@v7`, and gains an opt-in job that runs the real pinned Codex against a mock model on Linux, macOS and Windows. On Linux it allows unprivileged user namespaces, which Codex's sandbox needs on Ubuntu 24.04 runners.

### Added

- `runtime/scripts/tui-probe.mjs keys|screen`: shows what your terminal sends for each key and how it wraps and reflows. It's a troubleshooting tool for the terminal UI.
- Plan and research for the `ad` terminal UI: `docs/plans/ad-tui.md`, `docs/research/` (with an index).
- Terminal UI groundwork (not wired to a command yet), in `runtime/src/tui/terminal/`:
  - **Cell widths:** a vendored Unicode 16 wide-character table. There are two emoji profiles, because VS Code and Windows Terminal draw emoji sequences differently.
  - **Styled text:** colour-depth detection, word wrap, truncation.
  - **`sanitize()`:** strips terminal control sequences from untrusted output, and shows every hidden character in approval prompts.
  - **Keyboard and paste input:** decodes what Windows Terminal, Zed and kitty-protocol terminals send. Enter sends; Shift+Enter (Zed), Ctrl+Enter (Windows Terminal) or Ctrl+J adds a new line. A paste is one event even when it stalls, and an image paste is recognised.
  - **Terminal session:** raw mode and capability negotiation, a restore on every exit path (signals, crashes), handing the terminal to a child program, and Ctrl+Z on Linux/macOS.
  - **Inline renderer:** history goes into your terminal's own scrollback (scroll, select and copy as usual), and only the bottom few lines are redrawn. Resizing re-anchors without erasing history. Terminal detection covers Windows Terminal, Zed, VS Code and others.
  - `node runtime/scripts/tui-demo.mjs`: try the terminal layer on its own, with no engine.
- `ad tui --preview`: an early preview of the terminal UI on the real engine. Answers stream into your scrollback; approve with y / a / n; Esc interrupts; Ctrl+C quits.
  - **Tests:** golden-file tests (`AD_UPDATE_GOLDEN=1` rewrites them).
- A session controller (`runtime/src/harness/session.mjs`) that the terminal UI will drive:
  - It holds one conversation: prompts, steering a running turn, a prompt queue and approvals.
  - Two ad windows can't open the same thread.
  - When Codex crashes, the running turn fails cleanly, Codex restarts (capped) and the conversation resumes.
- Bare `ad` (and `ad --last`) opens the terminal UI where the terminal can show it. `AD_TUI=0` turns that off; `ad chat` stays the plain line mode and says so once.
  - The TUI needs an interactive terminal and, on Windows, Node 22.17+ or 24.2+.
  - When it can't run, `ad` says why and prints the help.
  - `ad tui "<prompt>"` starts with that prompt.
  - Under the hood, `runtime/src/cli.mjs` is now a small launcher (bin shims unchanged).
- `ad tui`: the terminal UI, early. It runs on ad's own Codex home, with:
  - sign-in and folder-trust prompts;
  - streaming answers in your scrollback;
  - approvals, steering and a prompt queue;
  - `@` file mentions, `!` shell commands and slash commands (`/model`, `/permissions`, `/resume`, `/diff`, `/review`, `/remember`, `/codex`…).

  `ad tui --last` / `--resume <id>` continue a conversation. See `docs/harness.md`.
- `ad codex [args…]`: the pinned stock Codex UI on ad's home (never `~/.codex`), with your `~/.claude/skills` mirrored in.
- More Codex parity in `ad tui`:
  - Esc Esc rewinds to an earlier prompt, and Ctrl+T shows the transcript.
  - `/copy`, `/raw`, `/export`, `/fork`, `/rename`, `/mcp`, `/hooks`, `/skills`, `/usage`.
  - Images: paste a file path, or use `/image`.
  - Ctrl+G edits the prompt in your editor.
  - Alt+, and Alt+. change the reasoning effort.
  - Auto-review verdicts show as notices.
  - `/terminal-setup` explains how to set up Shift+Enter.
- `/undo` in `ad tui` (git repos): puts back the files the last turn's applied edits changed, byte for byte, and rewinds the conversation. The "before" snapshot is taken when you press Enter. It refuses when you edited those files during or since the turn, and never touches files the agent didn't edit or the snapshots leave out (big files, heavy folders). It never takes your git index lock. Checkpoints are private git trees; your index, branches and stash are untouched.
- ad's own features in `ad tui`:
  - `/memory` search, recent, forget and profile; `/private`; "Learned:" rows after a turn; `/proposals`.
  - `/loop` in the background, with a row per iteration; `/team`, `/schedule`, `/tools`.
  - A warning when scheduled jobs are overdue.
- Codex upgrades are safer:
  - `ad doctor` and `/status` show the tested Codex versions and what changed.
  - `/warnings` lists events from a newer Codex that ad doesn't know yet.
  - The weekly upgrade PR also checks slash-command names and runs the real engine.
- Terminal UI view components (`runtime/src/tui/view/`):
  - **Composer:** a multi-line prompt editor with word moves, kill/yank, history (`~/.agent-daemon/tui/history.jsonl`, private, Ctrl+R search) and big pastes shown as `[Pasted N lines]`.
  - **Streaming markdown:** a streamed answer looks exactly like the finished one.
  - **Transcript cells:** commands (Explored / Ran / Failed), diffs with line numbers, plans, tools and notices.
  - **Chrome:** the header card, status line and adaptive footer.
  - **Prompts:** approval, question and form prompts. Approvals show hidden characters and ignore keys pressed too soon.
- Skills:
  - `big-feature-flow` (installed by default): research how others built it → plan in parts → adversarial review rounds until final → spikes → a per-part implement/test/review loop.
  - `ad-tui-dev` (maintainers): working on the terminal UI with its isolation and renderer rules.

### Docs

- **Harness guide:** what ad does and doesn't touch of your own Codex, including that `ad watch` reads `~/.codex/sessions`. The elevated Windows sandbox is machine-wide. New env-var rows.
- **Troubleshooting:** entries 19–22 (own-Codex-home refusal, missing engine, PowerShell 5.1 installer, keys and paste with `tui-probe`). Fixed the broken Store-pwsh path in entry 16.
- **Other guides:** the installation guide, architecture (isolation and the engine test layers), contributing (real-engine tests, isolation rule, editing files that contain backslashes) and the README (CI coverage for Codex upgrades) are updated.
- **`runtime/README.md`:** rewritten for v2.
- **Skills:** `codex-upgrade` gains the real-engine step; `harness-troubleshoot` gains the new errors.

## [2.0.2] — 2026-10-04

### Added

- `docs/harness.md`: full agent-harness guide (setup, every command, safety model, memory/hooks/skills inside the harness, Windows, files and env vars).
- `docs/manual-test.md`: current end-to-end checklist for Claude Code mode and the harness.
- Skills `ad-harness` (hand work to `ad run` / `ad loop` / `ad schedule` / `ad sp`, with brakes and self-verification) and `harness-troubleshoot` (login → hooks → sandbox → Codex log, known Windows causes). Both are installed by default.

## [2.0.1] — 2026-10-01

### Fixed

- Windows: agent shell commands no longer fail with "Access is denied" when PowerShell 7 comes from the Microsoft Store. The Store's `pwsh.exe` is an app alias the Codex sandbox can't launch, so `WindowsApps` is kept off the engine's PATH and Codex falls back to an installed pwsh 7 or `powershell.exe`.

### Added

- `codex-upgrade` daemon skill (maintainers): protocol diff review, suite, live Windows sandbox smoke, then release-flow.
- `docs/plans/backlog.md` for ideas not yet planned.

### Docs

- Docs refreshed for v2: harness commands and state paths in architecture, workflow, installation and contributing guides; new troubleshooting entries (login, Windows sandbox, Store pwsh, `spawn EPERM`, stopping `ad loop`); `.agents/skills` → `.claude/skills`; broken skill-catalog links fixed; stale counts and version promises removed.

## [2.0.0] — 2026-10-01

Agent Daemon becomes its own agent harness on the OpenAI Codex engine. Claude Code mode (hooks, memory, skills, GEPA) is unchanged. Design: [docs/harness-design.md](docs/harness-design.md).

### Added

- Codex engine: pinned `@openai/codex` driven over `codex app-server` JSON-RPC in an isolated `CODEX_HOME` (`~/.agent-daemon/codex-home`); memory, guard hooks, skills, AGENTS.md and the memory MCP server wired in automatically.
- `ad auth` — ChatGPT login (browser / device code), OpenAI API key, OpenRouter key for Claude/Gemini models. Keys in an OS secret store (DPAPI / libsecret / 0600 file), never in config or the agent's shell.
- `ad chat`, `ad run`, `ad loop` (autonomous loop with dual exit, circuit breaker, budgets, STOP file), `ad schedule` (cron jobs), `ad web` (loopback UI), `ad acp` (Agent Client Protocol for Zed / JetBrains), `ad tools` (Playwright browser, web search), `ad sandbox` (Windows sandbox setup), `ad agy` (opt-in hand-off to your own Antigravity CLI).
- Codex workers for teams: sandboxed, no `.git` writes, committed for them on their own branch.
- `--llm claude|codex|auto` for digest, extract and GEPA calls.
- Upstream tracking: committed Codex protocol snapshot + weekly `codex-upgrade` workflow that opens labelled upgrade PRs.
- Installers accept `AD_VERSION` to pin a release (e.g. `v1.0.0`).

### Changed

- **Breaking:** `ad sp` spawns Codex workers by default. Use `--engine claude` (or `AD_AGENT_ENGINE=claude`) for v1 behaviour.
- Codex session adapter rewritten for current rollout files; `.out-of-scope/no-codex-runtime.md` superseded.

## [1.0.0] — 2026-10-01

First stable release of the Claude Code memory runtime, and the last before the Codex-based agent harness (v2). Fixes land on the `release/v1` branch; install it with `AD_VERSION=v1.0.0`.

### Added since 0.2.0 (highlights)

- Honcho-inspired typed observations (`derivation` explicit/inferred) and a no-LLM user representation (`memory_profile` MCP tool, SessionStart profile block).
- claude-mem-inspired recall: progressive-disclosure MCP tools (`memory_get`, `memory_timeline`, `memory_files`), `<private>` stripping, file-aware learnings, `ad viewer` HTML snapshot.
- Slim per-project CLAUDE.md block + `AD-INSTRUCTIONS.md`; one-liner installers (`install.sh`, `install.ps1`).
- User-facts profile, workflow flows, routing-map evolution; deterministic skill-routing advice at prompt time.
- Reliability hardening: digest parsing salvage, content-hash dedup, Claude-local evolution feedback.

### Added — Phase 5: Deeper Claude integration + self-improving polish (WS-1..WS-8)

Eight-workstream pass to make agent-daemon feel native to Claude Code, broader-triggered, fully self-improving without API keys, and tighter on multi-agent internals. Merged as PR #2 (`2a73cb5`). 10 commits, 97 → 141 tests pass, 0 lint errors.

**Stack-detection-driven smart skill install (WS-1 + WS-3):**

- New `ad init --skills-mode <smart|all|minimal|manual>` flag (default `smart`).
- `runtime/src/stack-detect.mjs` reads `package.json` deps, framework configs, `requirements.txt`, `Cargo.toml`, `go.mod`, `pubspec.yaml`, `Gemfile`, `Dockerfile`, etc. and emits a Set of detected stack labels: `react, next, vite, astro, eleventy, svelte, vue, react-native, expo, flutter, fastapi, flask, django, nest, rails, rust, go, python, dotnet, node-cli, tauri, prisma, drizzle, supabase, postgres, playwright, cypress, docker, monorepo`.
- `runtime/profiles/stack-skill-map.json` declaratively maps stacks → `{ global, project, exclude }` skill lists + a `combos` field for cross-stack pairings (e.g. `react+fastapi` → `diagnose-fetch-failure`).
- `cmdInit` now installs skills to BOTH `~/.claude/skills/` (global) AND `<cwd>/.claude/skills/` (project-local subset, smart mode only).
- Install loop upgraded: mtime-based idempotency — source newer → `↻ updated`, equal → silent skip. Project-local lane auto-scaffolds a `README.md` documenting daemon-managed entries.
- Deeper `~/.claude/` integration: idempotently copies repo `commands/*.md` to `~/.claude/commands/`, appends a managed `<!-- agent-daemon:start --> ... <!-- agent-daemon:end -->` block to `~/.claude/CLAUDE.md` (never touches user content outside markers), adds `.claude/skills/` to project-audit display.

**Three new daemon skills:**

- **`skills/daemon/skill-author/`** — dedup-first skill authoring. 5-phase procedure: classify scope (global vs project-local), Glob existing SKILL.md and compute trigger + body keyword overlap (≥70% → append-mode), check cross-session log at `.agent-daemon/skill-author-log.jsonl` for prior near-misses, write or append (append-mode preserves Procedure section, only extends triggers / examples / anti-patterns), log JSONL line to both per-project and global logs. Auto-triggers on English + Hinglish phrases ("create a skill", "is se skill banao", "har baar yaad rakhna", "skill bana lo", "promote this to a skill"). Solves the cross-session "Claude keeps creating near-duplicate skills" failure mode.
- **`skills/daemon/session-close/`** — no-API session-end macro. Auto-triggers on multi-language phrases ("bye", "session khatam", "aaj ka kaam ho gaya", "done for today", "wrapping up", "session band karo", "kal milte hain", etc.). 7-phase protocol: read CLAUDE.md managed block → idempotency check via `.agent-daemon/last-session-close.flag` (5-min throttle, re-trigger re-emits digest only) → update session-logs/<N>.md with End-of-session block → emit `<agent-daemon-digest>` JSON block (schema from `constitution/ending-protocol.md`, cap 8 learnings) → invoke handoff skill (dual-write per-project + global) → query episodic.db for ≥3-failure skills, write stubs to `.agent-daemon/gepa-queue/<skill>.md` → touch idempotency flag. Communication style explicit: no confirmation prompts, no ceremony.
- **`skills/daemon/gepa-evolve-inline/`** — the zero-API-key GEPA evolution path. Auto-triggers on "evolve skill", "skill ko better banao", "regenerate skill X". 5-step procedure: run `ad evolve --list-candidates --json` → run `ad evolve --export-traces <skill>` → read traces inline (no headless `claude` spawn, no `ANTHROPIC_API_KEY` needed) → reflect in current Claude context → write proposal markdown to `.agent-daemon/proposed/<skill>-<timestamp>.md` matching existing proposal schema → log to `.agent-daemon/gepa-inline-log.jsonl`. Anti-patterns enumerated (hallucinating from <5 traces, confidence theater, full rewrites when reflection only justifies one change).

**GEPA without API key (WS-5):**

- New `ad evolve --list-candidates [--json]` — emits `findSkillsNeedingEvolution()` results (skills with ≥3 failures in last 30 days). Zero LLM calls, zero auth needed.
- New `ad evolve --export-traces <skill>` — wraps `sampleSkillExecutions()` to write JSONL traces to `<cwd>/.agent-daemon/skill-traces/<skill>.jsonl`. Sanitised (booleans for `succeeded`, no SQLite internals).
- New module `runtime/src/digest/gepa/export-traces.mjs`.
- Auth-fallback messaging in `runtime/src/digest/gepa/evolve.mjs`: when the default GEPA pipeline fails with auth-related errors (spawn EOF, ENOENT, "not logged in"), surface all three recovery paths including the no-API inline alternative.

**Broader triggers (WS-6):**

- 7 new Hinglish/Hindi-Roman extractor rules in `runtime/src/hooks/extractors.mjs` at confidence 0.45 (lower than English's 0.55–0.75 to reduce false-positive risk; drain step boosts on duplicates). All clause-anchored with the same `(?:^|[.!?,;:—–-]\s+|\n\s*)` prefix used by v0.4.1 English rules: `correction-galti-hindi`, `pattern-yaad-rakhna`, `convention-yun-karna`, `decision-decide-kiya`, `gotcha-mistake-thi`, `tool-command-chalana`, `pattern-nahi-karna` (the last one uses a `composer` to prepend `"don't"` to the captured action).
- 4 skill `description:` lines extended with Hinglish trigger phrases: `debug-triage` (+kuch toot gaya, kaam nahi kar raha, broken hai, error aa raha hai, crash ho raha), `implement-feature` (+ye banao, feature add karo, iska page banao, wire up karo, naya banao), `review-slice` (+ye review karo, iska review karna hai, check karo properly), `security-audit` (+security check karo, vulnerability hai kya, audit karo).

**Multi-agent orchestration internals (WS-7):**

- **Inbox acked-message purging (`runtime/src/orchestration/inbox.mjs`):** new `purgeAckedOlderThan(teamId, agentName, opts)` deletes acked messages older than 7 days. Called non-blocking via `setImmediate` at end of every `readInbox()`. Throttled to 6-hour cadence via `<acked>/.last-purge` marker — hot polling loops only pay scan cost 4× per day per inbox.
- **Task retry/rollback (`runtime/src/orchestration/team.mjs`):** tasks gain `attempts`, `max_retries` (default 2), `last_error`, `next_retry_at` fields. New `"retrying"` and `"error"` statuses. New `markTaskFailed()` increments attempts with exponential backoff (`2^attempts × 30s`); new `retryTask()` resets to pending or blocked depending on dependency state. New CLI: `ad team retry --team <id> --task <task-id>` (alias `ad tr`).
- **File-conflict pre-detection (new `runtime/src/orchestration/conflict-detect.mjs`):** `detectConflicts(tasks)` scans task descriptions for file path mentions and flags overlaps between unordered (non-blocked_by-chained) task pairs. Path-extraction whitelisted to top-level dirs (`src, app, lib, runtime, skills, teams, components, hooks, services, tests, api, routes, pages, public, templates, static`) and common file extensions. Hook in `cmdSpawn`: TTY → "Proceed anyway? (y/N)" prompt; non-TTY (CI / scripted) → warn-and-proceed. Wrapped in try/catch so detection failure never blocks spawn.
- **Template schema versioning (`runtime/src/orchestration/templates.mjs`):** `CURRENT_SCHEMA_VERSION = 2`. `loadTemplate()` detects missing/v1 version, runs `migrateV1ToV2()` in memory (no disk write — user templates preserved), prints one-time stderr warning per template name. Migration: sets `schema_version: 2`, defaults `role.max_retries` to 2, mirrors `tasks[].blocked_by` into `blocked_by_titles` for future task-ID resolution. All 4 shipped templates updated.

**activeContext.md weekly rotation (WS-8):**

- New `rotateActiveContextIfNeeded(cwd)` in `runtime/src/session-start.mjs`, called at the very start of every `runSessionStart` (before drain + memory load). Best-effort — failure never blocks session start.
- Compound trigger — BOTH must hit: size > 32 KB AND mtime > 7 days. Size-only preserves "high-touch project last week"; age-only preserves "low-traffic project with one important note".
- Splits activeContext.md at midpoint by line count, moves oldest 50% to `.agent-daemon/archive/activeContext-<YYYY-MM-DD>.md` (appends with `---` separator if rotated twice on same day), keeps newest in place with HTML-comment breadcrumb pointing to the archive file.

**Testing:**

- Test count: 97 → 141 pass (44 new tests across 5 new test files).
- New test files: `runtime/test/inbox-purge.test.mjs`, `team-retry.test.mjs`, `conflict-detect.test.mjs`, `templates-migration.test.mjs`, `active-context-rotation.test.mjs`.
- Extended `runtime/test/extractors.test.mjs` with 8 Hinglish rule tests.
- Lint: 0 errors, 18 vendored-only warnings (unchanged).

### Added — Phase 4 Group A++: 4 generic global skills + dual-write handoff + auto-handoff via CLAUDE.md

Extracted this development session's most reusable lessons as **project-agnostic global skills** — every project that installs agent-daemon gets these, no daemon-specific dependencies. Plus wired the session-close protocol to automatically create handoff docs at both per-project AND global paths.

**4 new generic skills** (any-language, any-project):

- **`skills/llm-output-lenient-parsing/`** — Pattern for parsing LLM-emitted structured blocks when Claude drifts the format (colon for hyphen, YAML for JSON, fenced for bare). Fallback chain: strip fences → strict JSON → tolerant YAML → coerce-then-retry. Hand-rolled YAML parser pattern for fixed schemas. Test fixtures from real transcripts. Distilled from the agent-daemon v0.3 lenient parser fix.
- **`skills/regex-clause-anchored-extractors/`** — Anchor natural-language regex to clause boundaries (`(?:^|[.!?]\s+|\n)`) to stop mid-sentence fragment matches. Concrete before/after for the `we always|never` rule that produced 75% noise. Confidence calibration tiers (auto-apply / queue-for-review / episodic-only / delete) based on real precision data.
- **`skills/audit-every-attempt/`** — Engineering principle: write a one-line audit on every code path — success, failure, skip, no-op. Distinguishes "didn't run" from "ran, did nothing." Schema recommendation, where-to-write tiers by volume, anti-patterns. Cites the agent-daemon v0.2 → v0.3 audit-ledger gap.
- **`skills/repomix-deep-research/`** — Workflow for evaluating remote GitHub repos via repomix pack → grep → read. Beats WebFetch by 60x for multi-file analysis. Pattern guide with real call examples. Adoption-decision template.

**Handoff skill upgraded — now dual-writes:**

`skills/handoff/SKILL.md` now writes to **both** locations on a single invocation:
- **Per-project:** `<cwd>/.agent-daemon/handoffs/handoff-<ISO-ts>.md` (committable, lives with the code)
- **Global:** `~/.agent-daemon/handoffs/<project-slug>/handoff-<ISO-ts>.md` (cross-project personal trail; project-slug is lowercased path)

Identical content, two destinations. Lets you `grep` "what was I doing last week" across every project at once.

**`ad init` scaffolding extended:**

`runtime/src/cli.mjs` now creates **both** handoff directories:
- `<cwd>/.agent-daemon/handoffs/` (per-project, was already there from Phase 4 Group A)
- `~/.agent-daemon/handoffs/<project-slug>/` (NEW — global trail per project)
- `~/.agent-daemon/handoffs/README.md` — top-level README with cross-project grep example

Non-fatal if the global dir can't be created (e.g. permission issue) — per-project still works.

**CLAUDE.md managed section: session-close protocol upgraded from 2 actions to 3:**

Previously the daemon's managed CLAUDE.md section instructed Claude on a 2-action protocol when the user said "end session" / "session khatam" / etc — update session log + emit digest block. Now it's **3 actions** — adds automatic handoff doc creation at both per-project and global paths.

Trigger phrases widened: also fires on `"wrapping up"`, `"I'm done"`. All three actions happen in the same response, no confirmation asked.

Existing projects with the v0.3 managed section will get the upgraded 3-action protocol on next `ad init` (idempotent — replaces the section).

### Added — Phase 4 Group A: Karpathy guidelines + 5 productivity skills

After deep-researching `forrestchang/andrej-karpathy-skills` (~110K stars) and `mattpocock/skills` (MIT, 21 active skills), imported Group A — the high-leverage subset that improves baseline session quality without disrupting existing flow. All additive, zero regression risk.

**`constitution/karpathy-guidelines.md`** — distilled from Andrej Karpathy's 2026-01-26 observations on LLM coding pitfalls. Four behavioral guardrails injected into every SessionStart alongside `core.md`:
1. **Think Before Coding** — state assumptions, present alternatives, push back, stop when confused
2. **Simplicity First** — minimum code, no speculative features, "would a senior engineer call this overcomplicated?"
3. **Surgical Changes** — touch only what you must, match existing style, mention dead code don't delete
4. **Goal-Driven Execution** — verifiable success criteria, "Add validation → write tests for invalid inputs, then make them pass"

Wired in `runtime/src/session-start.mjs` — always-loaded with `core.md`, ~3KB total system-prompt cost.

**5 new skills (vendored from `mattpocock/skills` MIT, all with `source:` frontmatter):**

- **`skills/caveman/`** — Ultra-compressed output mode. ~75% token reduction by dropping filler / articles / pleasantries while keeping technical accuracy. Persistent once triggered. Triggers: *"caveman mode"*, *"be brief"*, *"less tokens"*.
- **`skills/handoff/`** — Compact current conversation into a durable handoff doc at `<cwd>/.agent-daemon/handoffs/handoff-<ts>.md` for the next agent. Adapted from upstream (`mktemp -t handoff-XXX.md`) to land inside the daemon's audit trail. Solves /compact persistence problem.
- **`skills/grill-me/`** — Pre-implementation interview that walks every branch of the design tree. One question at a time. Stops the "Claude built the wrong thing" failure mode.
- **`skills/grill-with-docs/`** — Same as grill-me, but cross-references `constitution/` + `.agent-daemon/memory/activeContext.md` and **updates them inline** as decisions crystallise. Adapted from upstream `CONTEXT.md` + `docs/adr/` pattern to use our memory layout.
- **`skills/zoom-out/`** — One-line skill to ask for the higher-level architectural picture (callers, dependencies, seam location) instead of line-by-line code.

**`ad init` scaffolds `.agent-daemon/handoffs/`** with a README explaining the directory's purpose. Idempotent — skips if already present.

`skills/README.md` updated with new "Productivity (Phase 4)" section.

Tests: still 74/74 pass — no new code paths required testing.

### Added — Continuous learning capture (Phase 3 — kills the digest-block dependency)

Production use surfaced a hard architectural problem: the v0.2.x daemon relied on Claude emitting a `<agent-daemon-digest>` JSON block at session end + the harness firing `SessionEnd` to trigger the digest pipeline. Both legs broke — the VS Code Claude Code extension misses ~30% of `SessionEnd` events, and Claude drifts the block format (colon for hyphen, YAML for JSON) so even when the hook fires, the parser rejects the payload. Two real multi-hour sessions in a real project produced zero captured learnings.

Phase 3 rebuilds capture on **`UserPromptSubmit`** (95% harness-enforced, works in VS Code extension) + **`SessionStart`** (100% enforced) so Claude doesn't have to remember or format anything correctly.

**`UserPromptSubmit` hook — `ad hook user-prompt-extract`.** Fires before every user turn. Reads the user's prompt + the previous assistant turn (tailing the transcript JSONL), runs ~12 rules-based regex extractors, and appends matches to `<cwd>/.agent-daemon/learning-journal.jsonl`. Zero LLM calls. Zero Claude cooperation. <50 ms typical latency.

Patterns detected:
- Corrections — `"actually we use X"`, `"no it's X"`, `"not X but Y"`
- Notes — `"remember: X"`, `"important: X"`, `"we always X"`, `"never X"`
- Conventions — `"the convention is X"`, `"we standardize on X"`
- Decisions — `"decided X"`, `"we'll go with X"`, `"let's use X"`
- Gotchas — `"the bug was X"`, `"root cause was X"`, `"TIL: X"`, `"X fails because Y"`
- Tools — `"the right command is X"`

Each match carries `evidence_quote` (≤200 chars), `evidence_speaker` (user/agent), `confidence` (0.5–0.75), and auto-tags. Modules: `runtime/src/hooks/user-prompt-extract.mjs`, pure rule registry in `runtime/src/hooks/extractors.mjs`, journal writer in `runtime/src/hooks/journal.mjs`. Smoke replay against an 8.8-hour real session: **14 learnings captured** (12 patterns, 1 gotcha, 1 decision).

**`SessionStart` drain.** Extended `runtime/src/session-start.mjs` to drain the journal at every session open, dedupe + classify + apply via the existing digest pipeline, then archive to `learning-journal.archive.jsonl`. Project-scoped `pattern`/`decision`/`tool` with confidence ≥ 0.5 append to `activeContext.md`. `correction`/`gotcha` go to `.agent-daemon/proposals/` for `ad status` review. Surfaces a one-line note in the session injection telling Claude what was carried over. Module: `runtime/src/hooks/journal-drain.mjs`.

**Profile wiring.** `user-prompt-extract` added to all three profiles (`minimal`/`developer`/`security`) in `runtime/profiles/profiles.json`. Standalone snippet at `hooks/user-prompt-submit-extract.json` for manual installs.

### Changed — Lenient digest-block parser

`runtime/src/digest/extract.mjs` now accepts both tag forms (`<agent-daemon[-:]digest>`) and both payload formats (JSON + a small hand-written YAML parser tuned to the digest schema — no new npm dep). Strips `` ```json `` and `` ```yaml `` Markdown fences. The tag regex is now global so the *last* block in a multi-block assistant turn wins (the intent was always "most-recent block wins" — the previous code took the first match in the turn). `VALID_TYPES` widened to accept the new `gotcha` and `decision` types.

### Changed — Audit ledger writes on every digest attempt

`runtime/src/digest/digest.mjs` now appends to `sessions.jsonl` on **all** exit paths: triage-skip, no-block-found, extract-error, success. Previously only success + triage-skip wrote a line, leaving "the daemon never ran" indistinguishable from "the daemon ran and found nothing." New `extract_source` values: `"no-block-found"`, `"extract-error"`, `"user-prompt-hook"`.

### Tests

Total runs from 33 → 74 (`pass 74 / fail 0`). New files:
- `runtime/test/extractors.test.mjs` — 15 cases over the regex rule registry
- `runtime/test/journal.test.mjs` — 7 cases (append/read/archive/rotation/fail-safe)
- `runtime/test/journal-drain.test.mjs` — 6 cases (routing, dedup, dry-run, audit-ledger write)
- `runtime/test/digest-lenient.test.mjs` — 10 cases (hyphen+JSON, colon+JSON, hyphen+YAML, colon+YAML, fences, no-block, multi-block, new types)
- `runtime/test/user-prompt-extract.test.mjs` — 3 subprocess cases (stdin → journal lands, empty prompt, malformed stdin)

### Earlier in this release

**`ad init` now scaffolds `session-logs/`.** A local-only (gitignored) per-project journal directory with a README documenting the format and the close-session workflow. The managed CLAUDE.md section now instructs Claude to update the log on three triggers — `"log tokens"`, `"close session" / "end session" / "session khatam"`, and `"new session"` — and mandates that closing a session emits BOTH the End-of-session block and the agent-daemon digest block in the same response.

**Bootstrap workflow in init output.** The post-init message and the managed CLAUDE.md section now surface the canonical bootstrap prompt (`"bootstrap the daemon memory using the bootstrap-daemon skill"`) so users know how to populate empty memory templates in their first session.

**Per-project session audit ledger.** Every digest run appends one JSONL line to `<project>/.agent-daemon/sessions.jsonl` capturing duration, turns, tool calls, edits, triage decision, learnings extracted/applied/queued, and extract source. Rotated at 5 MB. Module: `runtime/src/digest/session-log.mjs`. 5 new tests.

**`ad digest-latest` command.** One-shot manual digest for the VS Code Claude Code extension (where `SessionEnd` hooks don't fire reliably). Encodes the current `--cwd` to find the matching transcript folder under `~/.claude/projects/`, picks the newest `.jsonl`, and force-digests. Idempotent — SQLite dedupes already-processed sessions.

**`--force` flag for `ad digest`.** Bypass the triage threshold for short verification sessions or known-valuable transcripts.

**`--fallback-to-llm` flag for `ad digest` and `ad watch`.** Wire the LLM extraction path (was previously env-var-only). Now propagated through the SessionEnd hook command in profiles.

**`--once-on-existing` flag for `ad watch`.** Also digest transcripts that exist when the watcher starts.

### Changed

**Watcher reliability on Windows.** `ad watch` now:
- Forces `chokidar` polling mode on Windows by default (native `fs.watch` misses events deep in directory trees). Tunable via `AGENT_DAEMON_WATCH_POLL=1` elsewhere.
- Reads each transcript's actual `cwd` from inside the JSONL (Claude Code embeds it) instead of using `dirname(transcript)` — memory now lands in the correct project root.
- Logs every `+ add` / `~ change` event when `--verbose` is on.
- Propagates `--force` and `--fallback-to-llm` to each digest run.

**SessionEnd hook** (`hooks/session-end-digest.json` + `runtime/profiles/profiles.json`) now passes `--fallback-to-llm` so sessions without an agent-emitted digest block still get learnings extracted via LLM.

### Documentation

- New `docs/workflow.md` — daily workflow (`watch` vs `digest-latest`), the ending protocol, decision matrix, verification commands.
- New `docs/troubleshooting.md` — 13 documented failure modes with diagnosis + fix steps (Windows watch quirks, LLM fallback EOF, hook misses on VS Code extension, `{{PLACEHOLDER}}` confusion, encoded-path mismatches, etc.).
- New `docs/architecture.md` — three-loops model, components, full data-flow diagram, complete file-system layout, design-decision rationale.
- New `docs/contributing.md` — onboarding for new devs: layout, conventions, how to add commands/hooks/skills/tests, commit + branching rules.
- README reshuffled to surface daily workflow + reorganized Docs section.

## [0.2.0] — 2026-05-11

### Added

**Cross-harness adapters.** First-class support for Cursor and Codex alongside Claude Code (our primary target).

- `adapters/cursor/hooks.json` — Cursor v1 hook bindings that route to our `ad hook <name>` Node helpers (the same handlers Claude Code uses).
- `adapters/cursor/adapt.mjs` — convert `skills/<name>/SKILL.md` → Cursor `.mdc` rule. Modes: single skill (stdout), `--all`, `--core` (skips vendored).
- `adapters/codex/config.example.toml` — drop-in Codex configuration mirroring our profile matrix.
- `adapters/codex/agents/explorer.toml` + `agents/reviewer.toml` — Codex sub-agent role definitions referenced from the example config.

**Install profiles.** `ad init` now drives skill set + hook injection + feature gating from `runtime/profiles/profiles.json`.

- `minimal` — memory + lifecycle hooks only.
- `developer` (default) — adds `console.log` warn + build/PR-URL log + 7 core skills.
- `security` — extends developer with `git --no-verify` block, dev-server-not-tmux block, MCP audit log, untrusted-server warning + 3 security skills.
- `setup.sh --profile <name>` and `setup.ps1 -Profile <name>` delegate to `ad init --profile`.

**Ported hooks.** Reimplemented four production hooks from [`everything-claude-code`](https://github.com/affaan-m/everything-claude-code) (MIT) as Node helpers under `runtime/src/hooks/`, exposed via `ad hook <name>`:

- `bash-pre` — block `git --no-verify` and dev-server-without-tmux; warn on `git push`.
- `bash-post` — surface `gh pr create` URLs, build completions.
- `edit-post` — warn on `console.log` in JS/TS files just edited.
- `mcp-audit` — append every MCP call to `~/.agent-daemon/audit/mcp.jsonl`; warn on untrusted servers.

**Skill catalog.** 181 net-new skills imported from upstream (each tagged with `source:` provenance frontmatter); `methodology-api-design` and `methodology-tdd` hand-merged with upstream sections.

**Tests.** 27 tests across hooks, profile resolver, skills-diff, and Cursor MDC conversion. `npm test` is wired in CI.

**CI.** GitHub Actions `test.yml` matrix (Ubuntu/macOS/Windows × Node 22) running `npm test`, `lint:skills`, `ad doctor` smoke, profile-plan smoke, and skills-diff shape check. `skills-lint.yml` for fast PR feedback on skill-only changes.

**Docs.** `ATTRIBUTION.md` at repo root credits upstream. `vendored/MANIFEST.md` pins the upstream commit (`841beea4`). `vendored/fetch.mjs` re-hydrates the snapshot. `docs/future-harnesses.md` records deferred work (Kiro/Trae/CodeBuddy/OpenCode/Gemini).

### Changed

- `runtime/scripts/lint-skills.mjs` exempts vendored skills (those carrying `source:` frontmatter) so upstream conventions don't break our linter.
- `runtime/package.json` test script: `node --test test/` → `node --test` (auto-discovery; old form failed with `MODULE_NOT_FOUND` when no fixtures matched).
- `hooks/README.md` documents the four new hook configs plus authoring conventions (`exit 0` on non-critical error, `<200ms` for blocking hooks, `[agent-daemon]` stderr prefix).
- `skills/README.md` explains the vendored-skill catalog and how to re-sync.
- `README.md` adds the install-profile matrix and links to `ATTRIBUTION.md`.

### Removed (from vendored snapshot)

These were stripped during import as out-of-scope for our daemon:

- `ecc2/` — upstream Rust control plane (architecture inspiration only).
- `ecc_dashboard.py` — upstream Tkinter dashboard.
- Multilingual READMEs, marketing files (`SOUL.md`, `EVALUATION.md`, `SPONSORS.md`, etc.).

Kept in the snapshot but not ported this release: `.codebuddy/`, `.kiro/`, `.trae/`, `.gemini/`, `.opencode/` — see `docs/future-harnesses.md`.

## [0.1.0] — 2026-05-10 (baseline)

Initial public state. Self-improving memory + skills runtime for Claude Code with multi-agent orchestration. 36 skills, 6 lifecycle hooks (SessionStart, SessionEnd, PreCompact, UserPromptSubmit, plus QMD-redirect), constitution layer, digest pipeline, GEPA skill evolution, multi-agent team templates, `ad init` / `ad doctor` / `ad team` / `ad spawn` CLI.

[Unreleased]: https://github.com/pankaj-mahaur/Agent-Daemon/compare/v3.2.0...HEAD
[3.2.0]: https://github.com/pankaj-mahaur/Agent-Daemon/releases/tag/v3.2.0
[3.1.0]: https://github.com/pankaj-mahaur/Agent-Daemon/releases/tag/v3.1.0
[3.0.0]: https://github.com/pankaj-mahaur/Agent-Daemon/releases/tag/v3.0.0
[2.2.0]: https://github.com/pankaj-mahaur/Agent-Daemon/releases/tag/v2.2.0
[2.1.1]: https://github.com/pankaj-mahaur/Agent-Daemon/releases/tag/v2.1.1
[2.1.0]: https://github.com/pankaj-mahaur/Agent-Daemon/releases/tag/v2.1.0
[2.0.2]: https://github.com/pankaj-mahaur/Agent-Daemon/releases/tag/v2.0.2
[2.0.1]: https://github.com/pankaj-mahaur/Agent-Daemon/releases/tag/v2.0.1
[2.0.0]: https://github.com/pankaj-mahaur/Agent-Daemon/releases/tag/v2.0.0
[1.0.0]: https://github.com/pankaj-mahaur/Agent-Daemon/releases/tag/v1.0.0
[0.2.0]: https://github.com/pankaj-mahaur/Agent-Daemon/releases/tag/v0.2.0
[0.1.0]: https://github.com/pankaj-mahaur/Agent-Daemon/releases/tag/v0.1.0
