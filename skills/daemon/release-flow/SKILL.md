---
name: release-flow
description: "Use when the user wants to cut a release — \"cut a release\", \"prepare the release\", \"release banao\", \"ship a version\", \"tag and changelog\". Chains changelog generation → full verification → review of the release diff, ending with an explicit go/no-go summary. Never tags or pushes without the user's OK."
license: MIT
metadata:
  author: agent-daemon
  spec: agentskills.io
  version: "1.4"
  kind: flow
---

# Release Flow

Changelog → verify → review → go/no-go. The flow ENDS at a recommendation:
tagging, version-bump commits, and pushes are user-confirmed actions
(constitution rule 6 — never push without explicit OK).

If a step's skill is not installed, say so and offer `ad skill install <name>`
(changelog-generator is optional — fall back to conventional-commit parsing
by hand if absent).

## Steps

### Step 1 — Changelog
- uses: `changelog-generator`
- entry: a release range (last tag → HEAD by default — confirm with the user)
- discipline: conventional-commit parsing; surface anything that looks like an
  undocumented breaking change
- exit checkpoint: `FLOW release-flow 1/3 changelog: <version bump + entry count>`

### Step 2 — Verify
- uses: `verify`
- entry: changelog drafted
- discipline: full test suite + lint + a real run of the app; release
  verification is the strictest bar — no "should be fine"
- exit checkpoint: `FLOW release-flow 2/3 verified: <suites run + results>`

### Step 3 — Review the release diff
- uses: `review-slice`
- entry: verification green
- discipline: review the full tag..HEAD diff for accidental inclusions
  (debug prints, WIP files, secrets) and version-consistency (package.json,
  CHANGELOG, docs)
- exit checkpoint: `FLOW release-flow 3/3 reviewed: <findings>`

### The memory package and host plugins (agent-daemon only)
`agent-daemon-memory` (the npm package, the host plugins, its MCP Registry entry) is built, tested and released from its own repository, pankaj-mahaur/agent-daemon-memory, by that repo's own release workflow and release notes. ad only depends on it, an exact version in `runtime/package.json` (`3.4.0`, no `^` or `~`, so a newer package release can never replace the checks ad pins without an ad change; `runtime/test/memory-dependency.test.mjs` fails on a range): moving ad to a new package release is a normal ad change (change the pin, `npm install` in `runtime/` so `package-lock.json` follows, run the full suite), never a publish from this repo.

### Release checks, every release (agent-daemon only)
- `node --test runtime/test/launch-checks.test.mjs runtime/test/support-matrix.test.mjs`: privacy and security pages, MIT in `runtime/package.json`, no analytics, and no matrix row that overstates its evidence.
- `node runtime/scripts/check-claims.mjs <files>` on public copy the release changed (README, listings): it flags superlatives, numbers without a linked baseline, and hosts not tested live in `docs/support-matrix.md`.
- After an engine upgrade: `AD_REAL_ENGINE=1 node --test runtime/test/engine-network.test.mjs`. A new host it reaches means a new engine setting to turn off in `ENGINE_PRIVACY` (`runtime/src/harness/setup.mjs`), or a line on `docs/privacy.md`.
- When the release changes what ad stores (accounts, memory schema, engine folders): `AD_ROLLBACK_30=1 node --test runtime/test/rollback-30.test.mjs` proves ad 3.0 still starts, shows its sign-in and finds its key on the new state (needs the `v3.0.0` tag, network and Node 22: the old better-sqlite3 it installs won't build on newer Node); users must be able to go back.
- **Read CI per job, not the run's colour.** The real-engine job can't fail the run, and the state export/import job pairs every OS with every other. Stacked branches have been merged with red POSIX jobs: read each job of each PR before calling it green.
- **Upstream watch issue.** If the weekly `upstream-watch.yml` job has an open "Upstream watch: sources changed" issue, read each changed page (MCP spec, host release notes and hook docs, the model lists `tiers.json` maps onto) before releasing; then `node runtime/scripts/upstream-watch.mjs --update`, commit the baseline and close the issue.
- A release made by hand: `gh release create --target <sha>` needs the full 40-character SHA; a short one is "invalid".

## Go / No-Go

End with a one-screen summary: version, changelog highlights, verification
results, review findings, and a clear GO or NO-GO recommendation. Then STOP —
ask the user before tagging, committing the bump, or pushing anything.
