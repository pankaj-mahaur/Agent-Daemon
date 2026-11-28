Lint fixtures for runtime/src/flows/lint.mjs. Each case starts with a line `=== <rule>` (the
rule it must raise) or `=== none` (a false-positive fixture: nothing may be raised), and is
linted as one Markdown document.

=== allow-once
Then run `agent-daemon-memory rules allow-once 12` so the next call passes.

=== allow-once
If the rule blocks you, rules allow-once is the way through: run it.

=== pkg-verb
Then run agent-daemon-memory review to accept the learnings.

=== pkg-verb
Accept them now: `npx -y agent-daemon-memory@3.2.0 review`

=== pkg-verb
```bash
agent-daemon-memory flows profile set quality
```

=== pkg-verb
After the run, call <pkg> forget 42 to drop the stale note.

=== ad-run
For an overnight run, run ad loop "fix the flaky tests" yourself.

=== ad-run
```sh
ad sp team-a part-1
```

=== ad-run
Start the workers with `ad tc team`.

=== cd-git
```bash
cd "/work/flows-r1" && git status --porcelain
```

=== cd-git
Snapshot with `cd "$W"; git add -A`.

=== cd-git
```bash
(cd "$W") && git diff
```

=== push
When the checks pass, run `git -C "$T" push origin HEAD`.

=== subagent-env
Set `CLAUDE_CODE_SUBAGENT_MODEL=haiku` before the run.

=== no-verify
```print
git commit --no-verify
```

=== pkg-git-write
agent-daemon-memory commits the result to your branch when you pick Apply.

=== allowed-tools
---
name: x
description: "y"
allowed-tools: Bash
---
body

=== allowed-tools
---
name: x
description: "y"
allowed-tools: Bash(node:*)
---
body

=== none
```print
agent-daemon-memory review
ad loop "<objective>"
npx -y agent-daemon-memory@3.2.0 rules allow-once 12
ad tc team && ad sp team part
```

=== none
Rules likely to fire are listed on the approval; the review step finds, then validates.

=== none
A loop of rounds stops at the exit bar. Ad hoc checks are fine; an ad for the product isn't a command.

=== none
Commands for `agent-daemon-memory` and `ad` are printed for the user to type, never run.

=== none
Every git line is `git -C "<root>" status --porcelain`; every other line is `cd "<root>" && ls`.

=== none
The `review` and `plan` picks run in the main thread; `subagent-model-env` reads set or unset.

=== none
Never commit on a branch, push, fetch, stash or reset. The run never pushes.

=== none
Saved for review: accept them with the memory plugin's review, then they apply next time.

=== none
```flows-context
!`node "${CLAUDE_PLUGIN_ROOT}/server/flows.mjs" context --host claude-code --project "${CLAUDE_PROJECT_DIR}"`
```

=== none
---
name: x
description: "y"
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/server/flows.mjs" context:*)
---
Run `/flow:iterate --plan` after Apply. The `rules` the user accepted apply in the run.
