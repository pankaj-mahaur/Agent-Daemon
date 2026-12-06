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
Released separately, by `.github/workflows/release-memory.yml`, which runs only when the owner dispatches it:
0. Before a version bump lands, regenerate what carries the version or the tool list, and commit them with the bump:
   - `node runtime/scripts/memory-deeplinks.mjs --write` (the pinned quick-try links);
   - `node runtime/scripts/render-tools-doc.mjs --write` (`docs/memory/tools.md`).

   `runtime/test/listings.test.mjs` fails if either is stale. Listing copy comes from `docs/support-matrix.md`: move a host to "tested live" only with an acceptance record.
1. Dispatch it with `dry_run` on (the default). Read the job, download the artifacts (`server.json` and the rendered listing copy included) and check `SHA256SUMS`.
   - Every run checks two gates before the upload: the release name (`agent-daemon-memory` is final since 28 Nov 2026; there is no `legacy_name` input any more, and a retired name such as `teachonce` or a half-done rename in `runtime/src/product.mjs` fails) and F1r, `runtime/scripts/release-flows-check.mjs`, which fails a launch-line build whose artifacts hold anything of flows (`src/flows/`, a `flows` verb, flows' self-protection entries). Run both locally on a build with `node runtime/scripts/release-flows-check.mjs --out <out>`.
   - Right after the launch tag, set `LAUNCH_VERSION` in `release-flows-check.mjs` to the launch version, so the first minor after it may carry flows.
2. Install from the built trees on each host and record the result (host acceptance).
3. Only on the owner's explicit OK, dispatch again with `dry_run` off (the `release-memory` environment has no required reviewer today, so the dispatch is the approval). The npm package publishes first; then the marketplace and Gemini trees are pushed and the GitHub release is made (`memory-vX.Y.Z`, never marked Latest, so ad's own `vX.Y.Z` keeps the badge).
   - The `dry_run` box in the web form starts checked and is easy to miss: a publish job that took 0 s was skipped. `gh workflow run release-memory.yml -f dry_run=false` leaves no doubt. Start one run only; a second that also publishes fails on npm with E409.
   - Before dispatching, read the environment's protection: `gh api repos/<o>/<r>/environments/release-memory -q '.protection_rules'`. With no required reviewer the publish job runs straight after the build, so the dispatch itself is the release: tell the owner.
   - A run can sit "queued" with 0 jobs for 20+ minutes while GitHub reports Actions healthy (`gh run cancel` then calls it completed). After ~15 min dispatch again: a run with 0 jobs published nothing, so the second run is not a duplicate publish. `ci-runner-retry.yml` re-runs stuck PR runs on its own but only warns about release runs (`docs/testing.md`, "Runner waits").
   - npm publishes through the package's trusted publisher (OIDC; no token secret). A 404 or "need auth" on publish means the trusted publisher on npmjs.com doesn't match the repository, workflow file name or environment. It shows "pending validation" on npmjs.com until the first successful publish through it validates it.
   - npm may stage the upload: the registry then shows a `0.0.0-stage` placeholder until the owner approves the version on npmjs.com. It is live once its dist-tag (`beta` or `latest`, whichever the run publishes to) points at it.
   - After the publish npm says "Your package is being processed", and `npm view <pkg>@<ver>` 404s for 3–5 minutes: poll `npm view <pkg> dist-tags` until the tag points at the version, then check provenance with `npm view <pkg>@<ver> dist.attestations.provenance.predicateType` (SLSA v1).
   - The plugin, marketplace and Gemini pushes skip with a `::notice::` when their repo variables or deploy keys are unset, and the run still succeeds: read the notices, not just the colour.
   - **The launch (`latest`), only on the owner's OK:** bump to the launch version (no `-` suffix: the publish step refuses a prerelease on `latest`), dry-run, then `gh workflow run release-memory.yml -f dry_run=false -f dist_tag=latest`. Publish the launch version straight to `latest` in that one run; don't promote a version already on `beta`: the trusted publisher covers `npm publish` only, and `npm dist-tag add` would need a token again. Afterwards `beta` still points at the last beta: the next beta publish moves it, or the owner moves it from their own npm login. Install docs stay on `@beta` until the owner switches them.
4. After npm publishing, and only with the owner's OK, publish to the MCP Registry:
   - run `mcp-publisher login github`, then `mcp-publisher publish` with the artifact's `server.json`;
   - the Registry is in preview and may reset, so re-running is safe;
   - only from a release whose branch is merged: `websiteUrl` points at `docs/memory/README.md` on main.

   Gallery submissions (Claude Code directory, Cursor marketplace) are the owner's, after the privacy and terms pages exist.
5. Never publish from a laptop. The package version must equal the runtime's: the build refuses otherwise.

### Release checks, every release (agent-daemon only)
- `node --test runtime/test/launch-checks.test.mjs runtime/test/support-matrix.test.mjs`: privacy and security pages, MIT everywhere, no analytics, no network in the memory package, and no matrix row that overstates its evidence.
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
