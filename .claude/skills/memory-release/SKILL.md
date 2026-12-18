---
name: memory-release
description: Use when releasing or publishing agent-daemon-memory (the memory package and its Claude Code plugins) — "release memory", "publish agent-daemon-memory", "3.x beta", "3.x latest", "npm release", "bump memory version", "release karo", "npm par daalo", "memory ko beta/latest par daalo". The runbook as done for 3.5.0 (beta) and 3.5.1 (latest): bump PR, dry run, real run, tree PR, plugin tags, git-sources PR, Agent-Daemon pin. Publishing to `latest` needs the owner's explicit OK. Not for Agent-Daemon's own release (see ad-pre-push and ad-ci-readiness).
license: MIT
metadata:
  author: agent-daemon
  spec: agentskills.io
  version: "1.0"
allowed-tools: Bash, Read, Edit, Write, Grep, Glob
disable-model-invocation: false
---

# Releasing agent-daemon-memory

The package is released from `pankaj-mahaur/agent-daemon-memory`, not from this repo. Its own `docs/releasing.md` is the long form; this is the order that worked for 3.5.0 (`beta`, #124) and 3.5.1 (`latest`, #131).

**`latest` needs the owner's explicit OK, each time.** `beta` after a green dry run does not. Never push to `main` there; every change goes by pull request.

## When to use

- The owner asks to release, publish or bump the memory package, or to move a version to `beta` or `latest`.
- After a release, to pin it in Agent-Daemon (step 7).

## Procedure

Work in one clone of agent-daemon-memory. In an agent's shell use `npm run ci:local` only; never `node -e` or direct hook runs, and never unset `AD_TOOL_SHELL`.

### 1. Bump PR

Change, in one branch:
- `package.json`, `package/package.json` and the lockfile to `X.Y.Z` (the plugin trees and `marketplace.json` are rewritten by the build: don't hand-edit them);
- `CHANGELOG.md`: a `## X.Y.Z` section with Highlights and Details (the release test checks the heading);
- `docs/install.md` pins, including the re-encoded base64 Cursor deeplink;
- the dispatch goldens. Re-record them, and only the version string should change:

```bash
AD_UPDATE_GOLDEN=1 npm run ci:local -- --file dispatch-table-golden
git diff --stat test/   # read it: version strings only
```

Push the branch and run CI on it (seam tests are skipped in an agent's shell):

```bash
gh workflow run test -R pankaj-mahaur/agent-daemon-memory --ref <branch> -f os=ubuntu-latest   # also windows-latest, macos-latest
```

Merge when it is green.

### 2. Dry run

```bash
gh workflow run release-memory.yml -R pankaj-mahaur/agent-daemon-memory --ref main -f dry_run=true -f dist_tag=beta   # or latest
```

Download the `agent-daemon-memory-<version>` artifact into a new empty folder. Check `sha256sum --check --strict SHA256SUMS`, the tarball name, and that `server.json` and the plugin manifests carry `X.Y.Z`. Every version string must match.

### 3. Real run

Only after the OK for the tag:

```bash
gh workflow run release-memory.yml -R pankaj-mahaur/agent-daemon-memory --ref main -f dry_run=false -f dist_tag=beta   # or latest
```

npm needs a few minutes before `npm view agent-daemon-memory dist-tags` shows the version. The job log line `+ agent-daemon-memory@X.Y.Z` is the proof of the publish. A failed run is re-run with "Re-run failed jobs", never a new dispatch.

### 4. Tree PR

The release job cannot push to `main` (ruleset) and cannot open the pull request (Actions may not create PRs). It pushes `release/memory-vX.Y.Z`. Open the PR by hand, dispatch CI on that branch, then squash-merge:

```bash
gh pr create -R pankaj-mahaur/agent-daemon-memory --base main --head release/memory-vX.Y.Z --title "chore(marketplace): the Claude Code plugin tree of X.Y.Z" --body "..."
gh workflow run test.yml -R pankaj-mahaur/agent-daemon-memory --ref release/memory-vX.Y.Z
gh workflow run validate-plugin.yml -R pankaj-mahaur/agent-daemon-memory --ref release/memory-vX.Y.Z
```

### 5. Plugin tags

On the merged tree commit (the squash commit on `main`), create annotated tags and push them. The "release tags" ruleset locks them after, so check the commit first:

```bash
git fetch origin main && git checkout origin/main
git tag -a agent-daemon-memory--vX.Y.Z -m "agent-daemon-memory X.Y.Z"
git tag -a flow--vX.Y.Z -m "flow X.Y.Z"
git push origin agent-daemon-memory--vX.Y.Z flow--vX.Y.Z
```

### 6. Git sources

Only a git source makes Claude Code enforce flow's dependency range. Build the marketplace file from the tags, copy it in, validate under a temp HOME, then PR and merge:

```bash
node scripts/build-host-packages.mjs --target claude-code \
  --git-sources https://github.com/pankaj-mahaur/agent-daemon-memory.git --out <dir>
cp <dir>/.claude-plugin/marketplace.json .claude-plugin/marketplace.json
T=$(mktemp -d); HOME=$T CLAUDE_CONFIG_DIR=$T/.claude claude plugin validate --strict .
```

Run `test.yml` and `validate-plugin.yml` on that branch too.

### 7. Agent-Daemon pin PR

Template: Agent-Daemon #78 and #80. See "Pinning a new agent-daemon-memory version" in `ad-pre-push`: `npm install agent-daemon-memory@X.Y.Z --save-exact` in `runtime/`, update the docs and the dependency test, update the mcp-protocol tool list if tools changed, run the nightly on the branch (`-f os=all`), then merge.

## Facts to keep

- Docs use the plain `npx agent-daemon-memory …` since 3.5.1; `test/docs-npx-pinned` forbids `@beta`. `beta` stays at 3.5.0 until a later beta.
- A beta soak tests `npx agent-daemon-memory@beta …` by hand only.
- `AD_UPDATE_GOLDEN=1` changing more than the version string means a real behaviour change: stop and read it.

## Anti-patterns

- **Dispatching `latest` without the owner's OK.**
- **A new dispatch after a failed real run.** It builds again from `main`'s new tip; re-run the failed jobs.
- **Reading a 404 from `npm view` right after the publish as a failure.** Wait a few minutes and read the job log.
- **Tagging before the tree PR is merged.** The tags belong on the merged commit.
- **Hand-editing plugin manifests or `marketplace.json`** instead of the build's output.
