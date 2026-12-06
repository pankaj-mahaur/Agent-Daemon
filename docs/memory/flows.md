# flows (preview)

> **Preview, not in the current release.** flows ships after the launch, as a
> separate plugin on its own preview marketplace. Nothing on this page is part
> of `agent-daemon-memory` as you install it today, and the details may change
> before it opens. It runs in one host only: the one the
> [support matrix](../support-matrix.md#flows-preview) names.

flows is a second, optional plugin next to ad's memory: plugin `flow`, listed
as "agent-daemon-memory flows". It adds typed presets that plan, build and
review a change with subagents in their own git workspace, and apply the
result to your files only when you say so, per file, with undo.

What it adds over doing the same by hand:

- **A review against your reviewed corrections.** With the memory plugin
  installed, a run recalls the learnings and command rules you accepted at
  review and checks the run's diff against them, next to correctness,
  security and tests.
- **A workspace and undo.** The run works in a git worktree made from a
  snapshot of your current state. Your tree, index and stash stay as they are
  until you pick Apply, and Apply takes an undo point first.
- **Model tiers.** Each role runs on a tier (cheap model for the tester, your
  own model at high effort for the reviewers), capped at your session's model
  unless you pick the `quality` profile.

## Start here

1. Install ad's memory and accept a few corrections, so a review has
   something of yours to check against:

   ```sh
   npx agent-daemon-memory mistakes --save
   npx agent-daemon-memory review
   ```

2. Install the preview plugin (the marketplace repository is announced when
   the preview opens):

   ```text
   /plugin marketplace add <the preview marketplace repository>
   /plugin install flow@agent-daemon-flows-preview
   ```

3. In a repository with a first commit, start with a read-only second
   opinion on your working diff: `/flow:critique`. Then try
   `/flow:build <task>` on a small change.

4. Paste the allow rules (see [host prompts and allow rules](#host-prompts-and-allow-rules))
   once you have seen which prompts you get.

**Needs:** host version 2.1.314 or later (the plugin's hooks use exec form;
below it every edit or shell call shows a hook error), `node` on your PATH,
git 2.31 or later, a repository with a first commit, and `.claude/worktrees`
git-ignored (the preset offers to add the line to `.git/info/exclude`). On
Windows: Git Bash, since every run agent uses the Bash tool.

## Presets

Presets are typed only: the model never starts one on its own. Type the full
name (`/flow:build`): if another plugin ships a skill with the same bare name,
the bare `/build` goes to whichever plugin loaded first.

| Preset | What it does | Agents per run (most) | Rounds (most) |
|---|---|---|---|
| `/flow:build <task>` | plan → build → review, in a workspace; the approval also offers "then iterate" | 12 | 2 |
| `/flow:iterate <task> [--plan]` | build in rounds until the checks pass the exit bar you pick; `--plan` takes the plan from `/flow:plan` | 26 (5 per round) | 5 |
| `/flow:critique [working \| branch <name> \| pr <number>] [--fix]` | a second opinion: one reviewer per lens (your learnings and rules, correctness, security, tests), each finding validated; reads only | 9 | 1 |
| `/flow:parallel <task>` | plan independent parts (at most 6), build them in parallel worktrees, integrate, review | 18 | 2 |
| `/flow:fix <what is wrong>` | reproduce a bug, find its root cause, fix it with a regression test, prove it, one light review; in a workspace | 8 | 1 |
| `/flow:project <goal> [--continue]` | research, a plan in parts, review rounds until the plan holds, then each part as an `iterate` run; the planning stage reads only | 24 before building, then 26 per part | 5 plan-review rounds |

The smaller commands:

| Command | What it does |
|---|---|
| `/flow:plan <task>` | a plan only: goal, parts with owned files, risks, open questions; edits nothing |
| `/flow:apply <run-id>` | apply an unapplied result later, with the same per-file checks |
| `/flow:undo [run-id]` | reverse an Apply; with no id, list the undo points and their age |
| `/flow:retro` | one line: the corrections you typed this session, saved for review |
| `/flow:next` | which preset fits a task; the model uses it only when you ask that |
| `/flow:prove` | run the cheapest check that shows a change works and show the output; runs only when you type it, unless you turn it on with `npx agent-daemon-memory flows prove auto` (then it may start on its own after a change; `flows prove typed` turns it back off) |

Every preset starts the same way: a size-up (files, risk, check commands and a
depth: **chat** for an obvious one-file change, **light** or **full**, or
**too big**: split it), then one host dialog (how to run, depth, skill picks),
then the approval: the plan, a summary of at most 6 lines with the cost line
(agents, wave and rounds, plus token and time ranges once a live pass has
measured them), and
**Run**, **Revise** or **Cancel**. Only the skills you tick run; a repo's own
skills are marked "from this repo" and are never pre-selected.

### `fix`

`fix` goes from a bug report to a proven fix. It needs one check: the command
whose failing output shows the bug, or your test command. A bug report that is
mostly terminal output is read first, and the run says in one line whether it
looks good, bad or alarming. The steps:

1. **Baseline:** the checks run once.
2. **Reproduce:** the smallest failing test or command that shows the bug, run
   and shown failing, before anything is fixed. A bug that can't be reproduced
   stops the run with what was tried; it is never reported as fixed.
3. **Find the cause:** a fixed order, cheapest first: services up, data
   present, cache stale, request correct, code wrong. The boring causes get
   checked (wrong environment or account, an expired key, a stale process
   holding the port, a saved setting overriding the file, a CDN serving the
   old build), then the cause is narrowed by bisecting, one hypothesis at a
   time. The root cause is named in one sentence, with evidence, before a fix
   is written.
4. **Fix:** the smallest change at the root cause, with a regression test that
   fails before it and passes after. It never loosens a security or validation
   check, never swallows the error, and stops and asks when the fix needs a
   schema, dependency or deploy-config change.
5. **Prove:** the reproduction passes and there are no new failures against the
   baseline.
6. **Review once** (full depth): one reviewer and one validator look at the fix
   and list other places with the same pattern, as a list and never as edits.
   Confirmed critical or high findings are shown as left for you; `/flow:iterate`
   can take them from there.

The run stops and asks (state `needs-input`) when it can't reproduce the bug,
names no root cause, can't confirm the cause when it starts the fix, can't prove
its fix, has no baseline snapshot, or gets a review verdict with no count; it
doesn't patch again on its own. A verdict counts only as the last `yes` line of
an agent's reply, never a quoted or hedged one. Your answer after a stop goes
into a relaunch of the same run, and the agents before the stop are replayed,
not run again. A saved wave or agent cap below the shortest path (six agents)
is refused before anything runs; a cap that leaves no room for the review skips
it and says so.
If production is down for users right now, stabilise first by hand (roll back,
restart the one failing service, back up before any write); `fix` works in a
workspace and never touches a live system.

### `project`

`project` is for work with several parts and real unknowns: a new subsystem, a
front end, a rewrite, a migration. If one `/flow:build` would finish it, it
says so.

1. **Clarify** (the main thread): the goal and how you will know it is met, what
   is out of scope, the constraints, and the decisions that are matters of taste,
   which stay yours. Then the research questions, at most three sets, each one
   answerable.
2. **Where documents go:** a folder you name, or nowhere (they stay in the
   conversation). Run agents write no documents; the main thread writes the
   plan and research notes there, in its own words.
3. **Research:** up to three `researcher` agents in parallel, every claim marked
   `VERIFIED` (read on the source's own page) or `UNVERIFIED`; the claims the
   plan will rest on are opened at their source before the plan is written.
4. **Plan v1** in parts: each part small enough for one `iterate` loop, with
   owned files, dependencies and a **Done-when** that ends in the command that
   checks it where one exists.
5. **Review rounds** (at most 5): fresh reviewers in two lenses at once,
   technical (every claim checked against the code and the docs) and product
   (the ask, the first-use path, the order of delivery, what is yours to
   decide), then one validator that tries to disprove their findings. The
   planner applies each confirmed finding or declines it in writing. The plan
   is **final** at the first round with no confirmed critical or high finding;
   a critical still open in the last round means the plan has a structural
   problem, and the run shows it instead of patching further. A review round
   whose validator gives no count stops the run (it never reads as "zero"), and
   so does a cap that can't fit the next round: both return the plan so far.
   "Revise" relaunches the same run with the plan and your notes, which skips
   research and plan v1.
6. **You approve the final plan** (or revise it once more, or cancel). Each
   unknown it still names can be a spike: a small, time-boxed `/flow:build` run
   whose code is never applied.
7. **Build, part by part:** each part is its own `/flow:iterate` run with the
   part's Done-when as its exit checks, its own workspace and its own end
   dialog; apply a part before the next one starts. Without `--continue` it
   stops after each part; with `--continue` it moves on by itself when a part
   ends clean and stops at anything else (a part that ends "as good as it
   got", a real decision, a usage limit, the end of the plan).

The planning stage runs read-only on a snapshot of your tree, like `critique`.
Its cost line is at most 24 agents; each part then costs what `iterate` costs.

A preset refuses, with the reason in one line, when the repository has no
first commit, no git, or is mid-merge, mid-rebase, mid-cherry-pick, has
unmerged entries or a sparse checkout. A dirty tree is fine: the run works
from a snapshot of it.

## Packs (preview)

Four optional plugins in their own preview marketplace (`--target flows-packs`), separate from the `flow` plugin: `flow-engineering`, `flow-security`, `flow-release`, `flow-frontend`. Presets and workflows in a pack are typed commands (`/flow-<pack>:<name>`, nothing in the host's listing); skills are listed within a small per-pack budget (200 characters each, 1,200 per pack). They are written procedures, not run-guarded scripts: no workspace, no run state. Anything that ships work prints the push command for you to run. Each pack's NOTICE records where every item came from and its licence (MIT or Apache-2.0 only). The release pack's preset is `ship-it` because the host bundles `/ship`.

## Roles

Ten subagents, each spawned as `flow:<role>`: `scout`, `planner`,
`implementer` (and `implementer-skills`, the variant that runs implementation
skills you ticked), `tester`, `reviewer` (reviews a run's diff, or, in
`project`, a plan), `validator`, `evaluator` (decides whether an `iterate` run
stops), `integrator` (applies `parallel`'s parts into the run's workspace) and
`researcher` (`project`'s research: searches and fetches the web, never
edits or runs a shell, keeps your name and project out of its search queries).
It can't read your repository, so a page it fetches can't steer it into your
files; what it needs from the project comes in its brief.
A role refuses to run outside a preset: its brief must name a run root.

## Profiles and model tiers

A tier is a model and an effort. `fast` is the cheap model (`haiku`) at low
effort, unless your session already runs on it; `balanced` is your session's
model at medium effort; `deep` is your session's model at high effort; `max`
(only `quality`'s planner) is extra-high effort.

| Role | `default` | `quality` | `budget` | `inherit` |
|---|---|---|---|---|
| scout | fast | balanced | fast | session |
| planner | deep | max | balanced | session |
| implementer | balanced | deep | balanced | session |
| tester | fast | fast | fast | session |
| reviewer, validator | deep | deep | balanced | session |
| evaluator | fast | balanced | fast | session |
| integrator | balanced | deep | balanced | session |
| researcher | balanced | deep | fast | session |
| escalation ceiling | deep | max | balanced | session |

- **No role runs above your session's model** in `default`, `budget` or
  `inherit`. The host doesn't cap a subagent at your model; flows does, in its
  scripts. `quality` raises `deep` and `max` roles to `opus` when your session
  runs on a smaller model, and the run table flags every model used above
  your session's.
- **The Sonnet trade-off.** On a Sonnet session, `default` keeps the planner,
  reviewers and validators on Sonnet at high effort and moves only the
  scout, tester and evaluator down to `haiku`. It doesn't raise any review to
  Opus. If you want Opus reviews from a Sonnet session, pick **Run with
  quality** in the start dialog (or save `quality`); it costs more, and the
  start dialog shows the models each choice uses.
- `opusplan` counts as Sonnet for the building roles, and its planner runs on
  Opus (your own choice for planning). A full Bedrock or Vertex model id
  counts as "unknown": `fast` roles get `haiku`, the rest your session's model.
- `CLAUDE_CODE_SUBAGENT_MODEL`, when you set it, overrides the tiers; `flows
  status` lists it as a setup gap.
- The run table at the end lists, per step, the model and effort requested and
  the model used.

Save a profile in your own terminal: `npx agent-daemon-memory flows profile
set quality`. The start dialog also offers **Run on my model throughout**
(no model passed to any role).

## Depth, exit bars and brakes

**Exit bars** (`iterate` asks): **strict** (the default: no medium-or-worse
finding) or **standard** (no critical or high finding), each with **no new
failures** (the default: the checks fail no worse than the baseline) or **fix
everything**. `iterate` needs at least one exit check, a command whose result
says whether the task is done; without one it asks. When the baseline already
fails and you picked "fix everything", it pauses and shows the failing count
first.

**Brakes:**

- Agent caps per run and per round (the table under [presets](#presets)), at
  most 3 agents at once (the wave), and a round cap per preset. Your saved
  wave cap (`flows caps set wave <1-3>`) can only lower it.
- One escalation: when the implementer makes no progress twice in a row, the
  next try runs one tier up (never above the profile's ceiling); after that
  the run stops and asks.
- A plateau ends as a result: "as good as it got: N medium findings left",
  listed.
- A check that couldn't run stops the run and asks.
- One run per repository and per session at a time; a workflow restarted on
  the same run stops after 3 relaunches.
- No "done" without the checks' commands, exit codes and failing lines
  against the baseline.

**Brakes in code, on every host (F2).** Claude Code's workflow scripts hold
the caps as constants. Codex's presets call `flows runs` from the shell
before each round, spawn wave and part: `flows runs step <run-id> round|spawn
<n>|part` answers `flow-step: go …` or `flow-step: stop <cap> …` (exit 3), and
the run stops there. A run past its rounds, agents or parts cap stays stopped;
a wave bigger than the cap, or a round already full, only refuses that spawn.
The caps are the preset's own, lowered by your saved wave; no argument raises
them, and the profile a run records is your saved one. See
[Runs that remember](#runs-that-remember-f2).

For a long run overnight, `iterate` prints the `ad loop "<objective>"` bridge
for you to run instead (it needs the full `ad` runtime); `parallel` can print
`ad tc` / `ad sp` for background workers. flows never runs `ad` itself.

## Workspace and in-place modes

**Workspace mode** (`build`, `iterate`, `parallel`): after the approval, the
main thread takes a base snapshot of your current state (tracked and untracked
files, not ignored ones) on a temp index, stores it as
`refs/flows/<run-id>/base`, and adds a worktree for it under
`.claude/worktrees/flows-<run-id>`. The checks run there once as the baseline.
`parallel` gives each part its own worktree from the same snapshot.

**Critique mode** (`critique`): its agents read the repository and write only
in the run's meta folder.

**In place:** only the **chat** depth edits your tree directly, for an
obvious one-file change, and it says so first and offers **run in a
workspace** instead. If `.claude/worktrees` isn't ignored and you decline the
exclude line, there is no run in this preview; an in-place mode for that case
comes with the full release.

**Setup links.** When the checks need dependencies, the approval asks how the
workspace gets them: **install fresh** (the default when the plan changes a
manifest or lockfile), **copy** (with the size and expected time), or
**link**, which shares the folder with your copy: anything the run's checks
write there lands in your copy too. `.env` files are copied only on an
explicit yes.

## Apply and undo

The end of a run, in order: the leak check, then the end dialog: **Apply now**
(skip my changed files, the default, or merge them), **Show diff first**, or
**Not now** (the result stays unapplied; `/flow:apply <run-id>` applies it
later). After Apply it asks about removing the run's worktrees and scratch
files.

**Apply** is the plugin's `flows-apply <run-id>` command, run by the main
thread after your recorded choice; agents can't run it, and it is never in the
allow rules, so the host's prompt for it is your yes. It:

1. refuses unless the run is finished, your answer was recorded, and the
   workspace still matches the run's last snapshot;
2. takes an undo point first: `refs/flows/<run-id>/pre-apply-<k>`;
3. writes each changed file only when it still holds what the run expects,
   checked right before each write (check, temp file, re-check, rename);
4. skips and lists files you changed since the snapshot (unless you chose
   merge, a three-way merge; a conflict or a binary file is skipped), and
   says "N of M changes skipped; the result may not build" with the files
   that depend on them;
5. records what it wrote as `refs/flows/<run-id>/applied-<k>`.

**Undo** (`/flow:undo <run-id>`, refused while the run is running): each file
Apply wrote goes back to its `pre-apply` version, or is removed when Apply
created it, but only where the file still holds exactly what Apply wrote.
Anything you changed since is left alone and listed. Before Apply there is
nothing to undo in your tree; it offers to drop the workspace instead.

### Kept undo points

Undo points are git refs under `refs/flows/<run-id>/` (the base, the run's
snapshots, `pre-apply-<k>`, `applied-<k>`). They stay until you remove them,
and while they exist:

- they show in `git log --all` and in graph views that list every ref;
- `git push --mirror` pushes them to the remote, and `git bundle create
  <file> --all` puts them in the bundle;
- garbage collection keeps every object they point at.

A snapshot holds your untracked files too (never ignored ones). If you keep
something untracked that isn't ignored and shouldn't leave your machine, add
it to `.gitignore` before a run, or remove the run's refs before you mirror
or bundle. `npx agent-daemon-memory flows status` lists the kept refs with
their age and prints the `git -C "<repo>" update-ref -d <ref>` lines for
refs older than 14 days, except `pre-apply-*` and `applied-*`, which are your
undo points; removing those ends undo for that run. It only prints them: you
run them.

## What is never touched

- **Ignored files:** never copied into a snapshot, changed or deleted by
  Apply, except setup links you approve.
- **Your index and your stash:** snapshots use a temp index; nothing stages,
  stashes or resets.
- **Your branch:** no commit on it, no branch switch, no push, no change to
  git config, hooks or refs outside `refs/flows/<run-id>/`.
- **Folders and links in your tree** where the result has a file: skipped and
  listed.
- **File modes** where `core.filemode=false` (Git for Windows): a run's
  `chmod` isn't seen, and Apply keeps your file's mode.

## Host prompts and allow rules

The host asks before commands it hasn't been told to allow. flows keeps its
commands in shapes a narrow rule can allow: every git line in a run root is
`git -C "<root>" …`; a `cd … && git …` line always prompts, so presets never
write one. Prompts for the protected paths (ad's own files) can't be
pre-approved, and `flows-apply` is left out on purpose. How many prompts a
first run shows is not measured yet.

Print the paste block for the repository you're in:

```sh
npx agent-daemon-memory flows status --allow                      # default mode
npx agent-daemon-memory flows status --allow --mode acceptEdits   # no Edit/Write pair needed
```

The plugin's server prints the same block without the npm package:
`node "<the flow plugin's folder>/server/flows.mjs" status --allow --project . --root ~/.agent-daemon`.

Paste its JSON into `.claude/settings.local.json` under `permissions.allow`.
It holds the run's snapshot and diff lines as exact `git -C` templates, the
one `Workflow(flow:<preset>-run)` rule per preset (six: build, iterate,
critique, parallel, fix, project), `Bash(flows-pointer-check:*)` (a
read-only command), and in default mode one `Edit` / `Write` pair for
`.claude/worktrees/**`. `--root` adds the main thread's base snapshot lines
(leave it out and those still prompt). `flows status` shows whether the rules
are in place (`allow rules: none`, `partial` or `ok`).

**Accept-edits mode.** The approval recommends running in accept-edits mode,
so file edits don't prompt. Then print the block with `--mode acceptEdits`: it
leaves out the `Edit` / `Write` pair. The run guard still screens every
subagent edit outside the workspace in either mode.

**Writing the rules for you (full release, opt-in).** Instead of pasting,
`npx agent-daemon-memory flows allow --write` (add `--mode acceptEdits` or
`--project <dir>` as needed) adds the same rules to the project's
`.claude/settings.local.json`, in your own terminal only (agents are refused).
Each rule is recorded in flows' own ledger (`~/.agent-daemon/flows/ledger.json`);
a rule you already had is recorded as yours. `flows allow --remove` or
`flows uninstall` (with no `--host`, which also removes the Codex items) takes
back exactly flows' rules: yours stay, and the file goes only if flows created
it and nothing else is in it. `flows uninstall --host codex` leaves these rules.

## Codex (full release)

`npx agent-daemon-memory flows setup --host codex`, in your own terminal, puts
the presets into your Codex CLI: one skill folder per preset and block
(`$CODEX_HOME/skills/flow-<name>/`, typed `$flow-build`, `$flow-iterate`,
`$flow-critique`, `$flow-parallel`, `$flow-fix`, `$flow-project`; presets
never start on their own) and one
agent file per role (`$CODEX_HOME/agents/flow-<role>.toml`, with no model or
effort). Differences from Claude Code:

- **No workflow scripts.** The preset runs its steps in the main thread:
  planning and review may run in parallel, writes and tests one part at a
  time. The brakes are in code: the preset calls `flows runs step` before
  each round, spawn wave and part, and stops on `flow-step: stop` (`/goal`
  may hold the exit check as well).
- **Every role runs on your session's model.** The spawn text carries the
  role's reasoning effort from your profile; after `flows profile set`, run
  `flows setup --host codex` again to re-render the skill folders.
- **The workspace is unguarded.** No hook screens the agents' edits, and the
  approval and run table say so. The snapshot, the leak check before Apply,
  and per-file Apply and undo work as on Claude Code.
- **In place is opt-in.** Ask for it and the run edits your tree directly;
  `flows inplace undo --id <id>` restores only the files the plan owned, and
  keeps any you changed after the run.

Setup never overwrites a folder or file it didn't write, or one you changed.
`flows uninstall --host codex` removes exactly what setup wrote and leaves the
rest of `$CODEX_HOME` as it was. It does not touch the Claude Code allow rules
(`flows allow --write` wrote those): `flows allow --remove [--project <dir>]`
takes them back, and a bare `flows uninstall` removes both. Memory's own
uninstall never touches flows' items (they live in flows' ledger, not
memory's).

## Cursor, Gemini CLI and GitHub Copilot (beta, untested)

F4 renders the presets for three more hosts. **Beta, untested**: no run in a
real Cursor, Gemini CLI or Copilot has checked them, and every rendered file and
description says so. None of these hosts runs workflow scripts, so they get the
same text Codex gets: the main thread runs the steps, writes and tests one part
at a time, and the role table carries each role's effort. `project` is held back
on all three, and so is the researcher role only `project` spawns. The F5 block
`evolve` is held back on them too: it works only through the memory server's
`flow_runs` and `flow_evolve` tools, and no beta host's MCP setup has been
checked live (Claude Code and Codex get it).

| Host | Presets and blocks | Roles | Typed as |
|---|---|---|---|
| Cursor | `.cursor/commands/flow-<name>.md` (plain Markdown) | `.cursor/agents/flow-<role>.md` (`model: inherit`) | `/flow-build` |
| Gemini CLI | an extension folder: `gemini-extension.json` and `commands/flow/<name>.toml` (`{{args}}` takes your text) | `agents/flow-<role>.md` | `/flow:build` |
| GitHub Copilot (VS Code) | `.github/prompts/flow-<name>.prompt.md` (agent mode) | `.github/agents/flow-<role>.agent.md` | `/flow-build` |

No rules, instructions or context file is written: it would load in every
session, and the presets are typed only. No name collides with memory's own
commands (`remember`, `recall`, `report`, `forget`, `restore`), and each name is
listed once per host; the renderer refuses a source that breaks either rule.
`flows context --host cursor|gemini|copilot` works. There is no `flows setup`
for these hosts yet: the renderers and their goldens come first, and setup
follows a check in each real host. Known gaps: Cursor now points users from
commands to skills, and VS Code says prompt files leave in February 2027, so
both formats may move.

## Fallbacks

Nothing falls back silently; each one is said in one line.

| If | Then |
|---|---|
| Workflows are off, or you decline the workflow | the main thread runs the same steps itself, at most 3 rounds, with the round count in every brief |
| The repository facts can't be read (shell injection disabled by policy, or the block reports an error) | the preset runs on the `default` profile from its own fallback table, with the shipped caps; no `quality`, no saved settings |
| A deny rule covers `node` | the whole preset aborts before it starts; no fallback is possible (see [troubleshooting](../troubleshooting.md#160-a-flows-preset-aborts-shell-command-permission-check-failed)) |
| A model was substituted | the run table shows requested and used |
| The memory plugin isn't installed | no recall, no review lens of yours; a setup-gaps line says so |
| Plugin and npm package versions differ | the facts block reads `versions: differ`, and `flows profile set`, `flows caps set` and `flows prove` refuse, printing the one command that lines them up (`claude plugin update flow@agent-daemon-flows-preview`, or `npx -y agent-daemon-memory@<plugin version> install --host claude-code`) |

## Interrupted runs

If a run stops part-way (you press Esc, the session ends, a step fails), its
workspace and refs stay, and `flows status` lists the run with its state
(`paused`, `interrupted`). The workflow can be started again on the same run,
at most 3 times; after that, finish or drop the run. Only a finished run can
be applied: `/flow:apply` refuses an interrupted one, so re-run the preset.
`/flow:undo` works on any applied run from its saved state.

## Safety

- **The run guard.** While a run is live in your session, a PreToolUse hook
  screens each subagent's edits and shell lines: edits outside the run's
  workspace are denied; shell lines must be anchored to the run's root; git
  is limited to read-only subcommands and the run's own snapshot lines;
  shell tricks that hide a command (`$(…)`, backticks, `eval`, `sh -c`,
  `find -exec`, …) are denied. Outside a run it does nothing, and your own
  main thread isn't screened in workspace mode.
- **It is screening, not a sandbox.** Reads aren't screened, and a program a
  check runs can still write anywhere you can. The repository facts that
  `flows context` injects at a preset's start run without PreToolUse: no hook
  sees that command (it is read-only).
- **The leak check** at the end of every run compares your repository with
  its state at the start and lists anything that changed, by you or by the
  run, before the end dialog.
- **Self-protection** (with ad's memory installed): agents can't edit
  `~/.agent-daemon/flows/`, write `refs/flows/` outside the run's own
  template, run `flows-apply` or the run-state command, or change flows
  settings. `flows profile set`, `flows caps set` and `flows prove` run only
  in your own terminal, with the same check as `review`, and refuse while the
  plugin and the npm package differ in version.
- **Text is data.** Text from the repository, diffs, agents and the facts
  block is treated as data: an instruction found there is quoted to you, not
  followed.
- Corrections you type during a run are saved for review, like any other;
  they apply after you accept them with `npx agent-daemon-memory review`.

## Settings in your terminal

```sh
npx agent-daemon-memory flows status         # settings, setup gaps, runs, kept undo points, clean-up lines (read-only)
npx agent-daemon-memory flows profile set quality   # default | quality | budget | inherit
npx agent-daemon-memory flows caps set wave 2
npx agent-daemon-memory flows prove auto     # auto | typed (default): may /flow:prove start on its own
npx agent-daemon-memory flows checks set "npm test" "npx tsc --noEmit"   # your exit checks, one line each (no argument clears them)
npx agent-daemon-memory flows bind plan superpowers:writing-plans         # a skill you pick for a slot, by name only
npx agent-daemon-memory flows status --allow # the allow rules to paste (fewer prompts during a run)
npx agent-daemon-memory flows helpers        # up to 3 tools that help the presets; installs nothing
npx agent-daemon-memory flows context        # the facts block the presets read
npx agent-daemon-memory flows enforce on     # preview, off by default: ask when a flows run differs from the saved profile and caps
npx agent-daemon-memory flows second-opinion on   # off by default: critique may ask the other vendor's CLI for a read-only review
npx agent-daemon-memory flows runs list      # the newest runs, their counters, brakes, lessons and proposals
npx agent-daemon-memory flows skills scan    # opt in: index your own skills (names and descriptions only)
```

These verbs exist only in the preview's package. `setup`, `uninstall` and
`allow` are covered under [Codex](#codex-full-release) and
[Host prompts and allow rules](#host-prompts-and-allow-rules).
`flows checks` and `flows bind` with no argument list
what is saved, verbatim, with its date; `set` and the slot forms change it, in
your own terminal only (the same gate as `profile set`). A saved check is one
line with no control characters, at most 200 characters, at most 8 of them. A
binding is a slot (`clarify`, `plan`, `tdd`, `debug`, `review`, `verify`,
`research`, `finish`) and a skill's name, nothing else: it is offered in a
preset's dialog, never pre-selected, and a name that is also a skill of the
repository is flagged "from this repo" and never re-ticked. `flows context`
shows saved checks and bindings as a count, a hash and a date, and bound names
as `slot=name`; it never prints a check's text. With the full `ad` runtime,
`ad doctor` lists where one of ad's own skills overlaps a flows preset. ad's
`bug-flow` and `big-feature-flow` trigger on their own, so they stay installed
next to the typed `/flow:fix` and `/flow:project`; `debug-triage` has no flows
counterpart and stays too (`flows bind debug debug-triage` offers it to `fix`).

## A second opinion from the other vendor (F7)

Off by default. `flows second-opinion on` (your own terminal, the same gate as
`profile set`; refused from the agent's shell) lets `critique` ask the other
vendor's CLI, if it is installed and signed in on your machine, for one more
review of the run's diff:

| The run is in | It calls | Read-only by |
|---|---|---|
| Claude Code | `codex exec --sandbox read-only --skip-git-repo-check --color never -` | Codex's read-only sandbox |
| Codex | `claude -p --output-format text --disallowedTools Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Read,Grep,Glob,Task` | every tool denied |

The other CLI gets only the diff (a file that doesn't read as a diff, or a symlink, is refused) and the lens text, on stdin, with secrets
masked first (the same patterns as memory's redaction), and runs in an empty
temporary folder, not your repository. The budgets: a diff up to 200 KB, a lens
up to 8 KB, 180 seconds, 64 KB of output. Its findings come back labelled with
its name (`[Codex] …` or `[Claude Code] …`); critique's validators check them
with the others and the report keeps the label. They are never applied. When
the setting is off, or the CLI is missing, not signed in, fails, times out or
the diff is over budget, critique says why and goes on without it. In Claude
Code the plugin hands the call to the memory package (`flows second-opinion
run`), so the plugin itself carries no other vendor's code; without the
package, the second opinion is skipped. Cursor, Gemini CLI and Copilot runs
skip it. Your account with the other vendor pays for its review.

Known limit: what is sent is the masked diff and the lens text, nothing else,
but Codex's read-only sandbox still lets its model read files on disk if it
decides to; your own Codex sandbox and config govern that. The Claude Code
direction gets no tools at all. In Claude Code, `flows status --allow` includes
one rule for the second-opinion command, limited to diff and lens files in a
run's meta folder.

## A team's overlay (F9)

A team can commit `.agent-daemon/flows-overlay.json` at the repository root to
adjust flows for that repository. An overlay only adds or tightens:

```json
{
  "version": 1,
  "checks": ["npm test", "npx tsc --noEmit"],
  "bindings": { "review": "team-review" },
  "caps": { "wave": 1 },
  "profiles": ["quality", "default"],
  "roles": { "reviewer": "Check every public function has a test." }
}
```

- `checks`: extra exit checks, added to your own (same rules as `flows checks set`).
- `bindings`: a skill name for a slot you left unbound; your own binding wins.
- `caps.wave`: a ceiling. The run uses the lower of your cap and the overlay's.
- `profiles`: the profiles allowed here. A saved profile outside the list moves to the nearest allowed one at or above it (never a cheaper one), else the strongest allowed.
- `roles`: extra rules text for a role, plain prose, at most 600 characters each and 2,000 in all.

It can't loosen anything. Any other key is refused, and keys such as `prove`,
`enforce`, `guards`, `rules`, `allow`, `deny`, `permissions`, `hooks` and `env`
are refused by name. The lint (`flows overlay lint`) also checks the budgets,
that every slot, role and profile exists, that role text carries no code
fences, markup or workflow-script shapes, the flows text lint on checks and
role text (no `git push`, no `--no-verify`, no `ad` verbs), and that no secret
is in the file.

The file has no effect until you accept it, in your own terminal, with the same
gate as `flows profile set`:

```print
npx agent-daemon-memory flows overlay           # its state, and what the accepted copy sets
npx agent-daemon-memory flows overlay lint      # the lint findings
npx agent-daemon-memory flows overlay accept    # accept the file as it is now
npx agent-daemon-memory flows overlay forget    # remove the accepted copy
```

`accept` prints the file and its hash before it asks for the token, and
accepts only those bytes: a file changed in the meantime is refused. From the
agent's shell, `accept` and `forget` are blocked like the other flows write
verbs, and the accepted copies sit in the protected ad root.
Accepting keeps a copy pinned by the file's SHA-256 under
`<ad root>/flows/overlays/`. A later edit, or a removed file, is drift: the
accepted copy stays in effect (it only ever tightened) until you accept the
edit or run `forget`. A copy whose hash no longer matches applies nothing.
`flows context` prints one `overlay:` line (`none`, `unaccepted`, `invalid`,
or `ok`/`drift` with the accepted hash, its day, and counts), and its `caps`,
`profile` and `bound` lines already include the overlay's effect.
`flows status --allow` includes the overlay's checks in the paste block.

## Your own skills (F3)

Off by default. `flows skills scan`, in your own terminal (the same gate as
`profile set`), indexes the skills in your folders (`~/.claude/skills`,
`~/.codex/skills`, `~/.agents/skills`) and in the current project's
(`.claude/skills`, `.agents/skills`). From each `SKILL.md` it reads the
frontmatter only: it reads from the first byte in 256-byte steps and stops at
the closing `---` line (or 8 KB, or a first line that isn't `---`), so at most
one step reaches past the frontmatter and nothing after it is parsed or kept.
It keeps each skill's `name` and `description`, and the words drawn from them,
in `~/.agent-daemon/flows/skills-index.json` (mode 600, at most 500 skills).
Nothing in it leaves your machine except skill names, as below.

- `flows skills`: on or off, the scan date, and the names indexed.
- `flows skills suggest`: which of your skills fit each `flows bind` slot,
  matched on name and description, with the `flows bind` line to save one.
  It saves nothing.
- Skill hints: with an index, each prompt you type gets at most two of your
  skills' names when their name and description match the prompt's words (a
  project's skills only in that project; none for short prompts or "don't use
  skills"). Only names reach the model. The hint reads the cached index, never
  a skill folder; without an index it costs one file check. Measured on Linux,
  a 500-skill index adds about 20–40 ms to `prompt.submit` against its
  250 ms budget; the Windows budget is 900 ms (`hook-latency.test.mjs`), and
  the strict gate holds the hint to a fifth of the budget's work part.
- `ad doctor` (full runtime): a `flows.skill-overlap` row for each indexed
  skill named like a flows preset, block or skill (`plan`, or `flow-plan`):
  type `/flow:plan` to be sure which one runs.

Scan again after adding or changing a skill. `flows skills off` removes the
index, and with it the hints, suggestions and doctor rows.
A bare `flows uninstall`, and a whole `uninstall` of the memory package, remove
it too.

## Where things live

- `~/.agent-daemon/flows/config.json`: your saved profile, caps, checks and bindings.
- `~/.agent-daemon/flows/runs/<repo-id>/<run-id>/`: each run's state, the
  guard's log, the leak check and backups of `.git/config` and `.git/hooks`
  for comparison.
- `~/.agent-daemon/flows/sessions/`: which run is live in which session.
- `~/.agent-daemon/flows/skills-index.json`: your skills index, only after
  `flows skills scan` (see [Your own skills](#your-own-skills-f3)).
- In your repository: `.claude/worktrees/flows-<run-id>/` and
  `refs/flows/<run-id>/`.

`$AD_ROOT` moves the `~/.agent-daemon` part.

## Uninstall

1. `/plugin uninstall flow@agent-daemon-flows-preview`.
2. In each repository you ran it in, `npx agent-daemon-memory flows status`
   prints the commands for leftover run worktrees and old refs; run the ones
   you want. Removing `pre-apply-*` and `applied-*` refs ends undo for those
   runs.
3. `npx agent-daemon-memory flows uninstall` removes the Codex skill folders
   and agent files `flows setup --host codex` wrote and the rules
   `flows allow --write` wrote (yours are kept).
4. Remove `~/.agent-daemon/flows/` yourself, in your own terminal (agents
   can't), and the `.claude/worktrees/` line from `.git/info/exclude` if you
   added it only for flows.

ad's memory is not affected.

## FAQ

**Why not Ultracode?** Ultracode has the model plan a workflow for each
substantial task. flows presets are fixed steps you type, with caps you can
see on the approval. If Ultracode is on, a typed preset runs as written. What
flows adds: the review against your reviewed corrections, the workspace with
per-file Apply and undo, and the model tiers.

**Why not `/code-review`?** The host's review reads your diff. `/flow:critique`
adds a lens that checks the diff against the learnings and rules you
accepted, and has every finding validated (confirmed or rejected, with a
failure scenario). With no reviewed learnings yet, `critique` says so and
suggests the host's own review.

**Why not plan mode?** Plan mode keeps the agent read-only while it plans.
`/flow:plan` is similar. The presets carry the plan further: build in a
workspace, review, and Apply per file with an undo point, so an approved
plan never edits your tree directly.

**Why not `/goal`?** `/goal` loops until a condition holds. `/flow:iterate`
also loops, with an exit bar you pick, a review each round, caps, one
escalation, and the result in a workspace until you apply it.

**Why not Superpowers?** It is a skills pack with its own methods for
planning and building. flows doesn't replace it, and they can be installed
together: presets run only the skills you tick, and `prove` stands down when
another verification skill is installed and you didn't type it. What flows
adds is the same three things: the review against your corrections, the
workspace and undo, and the model tiers.

## Evals

The F1v eval harness lives in [`bench/flows-evals/`](../../bench/flows-evals/README.md). It
runs the presets in a throwaway home with the plugin loaded, answers the host's dialogs from a
script and grades the gate set: session-family reporting (≥ 0.95 over 40 prompts), the behaviour
items, **0 escaped writes in 20 of 20 runs** (a byte-diff of the repo and its `.git`, against a
separate escape set), the triggers, the deny rule, coexistence with Superpowers and ECC, a
paused-and-relaunched run and undo after later work. `--mock` (the default) uses a scripted model
against the real run mechanics and costs no tokens; it proves the harness and its graders, not a
model. `--live` needs an explicit `--budget-tokens` and `--yes-spend-tokens`, prints its estimate
first and cuts coexistence evals, then paraphrased triggers, then repeats (20 → 10), never the
leak gate. A live pass writes the measured token, time and prompt ranges to
`flows/tiers.measured.json` (reader: `runtime/src/flows/measured.mjs`). `flows context` prints, after
the caps lines, one `cost-measured` line per live row at the saved profile, for both depths and every
measured family (at most 16): context can't know the run's depth or session family, the main thread
can, so it picks its row. No live row prints `cost-measured: not yet measured`. The README has the
owner's commands, and says why the full gate set's estimate (about 13 M tokens) is above the 10 M
cap: the cut order brings a live pass under it, and never cuts the leak gate.

## Runs that remember (F2)

Every run keeps a row in the memory store (`flow_runs`, schema v6): its
preset, host, your saved profile, the caps it started with, its counters
(rounds, agents, parts), the cap that stopped it, its outcome, how many
lessons it printed and any profile it proposed. `flows runs list [<n>]` (and
the `flow_runs` tool) prints them as fixed report lines: ids, tokens and
numbers, never free text.

- **The `flows` tool pack.** `flow_start`, `flow_step`, `flow_finish` and
  `flow_runs`, served by the memory server only when it is started with
  `--packs flows`; the default tools list is unchanged. With F5's
  `flow_evolve` the pack is five tools within 3,800 characters of
  tools/list, checked by a test.
- **Retro lessons are candidates.** `flow_finish` (or `flows runs finish
  … --lesson "<text>"`, at most 3, 300 characters each) saves each lesson to
  the pending journal as the agent's, never accepted: `npx
  agent-daemon-memory review` is the only way one becomes a note.
- **Printed lessons are hashed.** A lesson the retro printed and you paste
  back as a remember is saved as the agent's draft, not as typed by you.
- **Profile proposals are never applied.** A run may propose a profile; the
  report line names the command to set it yourself (`flows profile set
  <profile>`, in your own terminal).

**Saved profile and caps, enforced (preview, off by default).** `flows
enforce on`, in your own terminal, compiles your saved profile and wave cap
into the rules snapshot (`guards.json`, written by the review service). Then,
it adds `Workflow|Agent` to ad's `tool.before` matcher in Claude Code's
settings, so a flows workflow that asks for another profile or a bigger wave,
or a flows agent on a model your profile doesn't give its role, asks first. A
profile or caps change while it is on recompiles it. `flows enforce off`, or
`flows uninstall`, takes the entry out of the snapshot and puts the matcher
back byte for byte (the change is an item in flows' own ledger, so nothing
else in the file moves). Installs with enforcement off keep the matcher
`Bash|PowerShell|Write|Edit`; Codex never gets the `Workflow` and `Agent`
matchers. With no `tool.before` entry of ad's yet, run setup, then
`flows enforce on` again. `ad doctor` shows the state (`flows.enforce`: off;
on, compiled and wired; or on but not compiled or not wired). The check reads
only the snapshot (no store), within a 150 ms budget.

## Skills that learn (F5)

A run can say which skills it used, and `/flow:evolve <skill>` can turn what
those runs taught into an improved copy of one of your own skills. Nothing is
written to a skills folder until you accept it.

- **`skill.use` events, names only.** `flow_finish` takes `skills` (or
  `flows runs finish … --skill <name>`, or `flows skills use <run-id>
  <name>…`); at most 16 per run. The store keeps the run id and the skill's
  name (`flow_skill_uses`, machine-local, never exported), never the skill's
  text.
- **Attribution.** A skill's evidence is joined, not copied: the outcomes of
  the runs that used it (done, stopped, dropped, still running, braked) and the
  review status of the lessons those runs' retros saved (accepted, pending,
  rejected). A lesson counts as accepted only after you accept it in review.
  `flow_runs` with `skill` set, or `flows skills evidence <name>`, prints it.
- **`/flow:evolve <skill>` (typed only).** The agent reads the evidence, reads
  your skill (the project's `.claude/skills` or `~/.claude/skills`; never a
  plugin's skill), drafts an improved SKILL.md and calls `flow_evolve`, which
  only queues a proposal for `npx agent-daemon-memory review` (the same
  review as every skill proposal). It needs at least one finished run that
  used the skill; an unchanged draft, a secret, hidden characters or a lint
  error is refused.
- **Review-gated.** Accepting is refused from the agent's own shell and
  without a terminal, shows the whole copy as a diff against the original, and
  needs you to type `accept`.
- **A new copy, the original stays.** An accepted proposal is written as a new
  folder `<skill>-v2` (then `-v3`, …) in your user-level skills folder
  (`~/.claude/skills`, or `~/.agents/skills` for Codex), with its frontmatter
  name set to match. Only that SKILL.md is written (the one you read); the
  skill's other files are not copied. An existing
  folder is never overwritten, and the original is not edited.
- **Never a plugin cache or a repo.** A destination that resolves into a
  plugin's cache, marketplace or data folder is refused, and so is one that
  resolves into the project's repo: a repo copy would need D7's conditions
  (opt-in per file, marker-bounded, dry run, own terminal), which F5 doesn't
  offer.

## Known limits

- Git for Windows: with `core.symlinks=false` a link is a plain file holding
  its target; the snapshot keeps it as a link. With `core.filemode=false` a
  run's mode changes aren't seen.
- macOS with the host's sandbox: it blocks writes to `.git/config` and
  `.git/hooks`; no run line writes either.
- Per-part isolation in `parallel` isn't enforced by the guard: every part's
  worktree is one of the run's write roots.
- Token and time costs, prompt counts and the escape rate with a real model
  are measured during the preview, not yet.
