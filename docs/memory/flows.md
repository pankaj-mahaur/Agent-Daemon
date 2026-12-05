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
(agents, wave and rounds; token and time ranges are not measured yet), and
**Run**, **Revise** or **Cancel**. Only the skills you tick run; a repo's own
skills are marked "from this repo" and are never pre-selected.

A preset refuses, with the reason in one line, when the repository has no
first commit, no git, or is mid-merge, mid-rebase, mid-cherry-pick, has
unmerged entries or a sparse checkout. A dirty tree is fine: the run works
from a snapshot of it.

## Roles

Nine subagents, each spawned as `flow:<role>`: `scout`, `planner`,
`implementer` (and `implementer-skills`, the variant that runs implementation
skills you ticked), `tester`, `reviewer`, `validator`, `evaluator` (decides
whether an `iterate` run stops) and `integrator` (applies `parallel`'s parts
into the run's workspace). A role refuses to run outside a preset: its brief
must name a run root.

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
four `Workflow(flow:<preset>-run)` rules, `Bash(flows-pointer-check:*)` (a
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
`flows uninstall` takes back exactly flows' rules: yours stay, and the file goes
only if flows created it and nothing else is in it.

## Codex (full release)

`npx agent-daemon-memory flows setup --host codex`, in your own terminal, puts
the presets into your Codex CLI: one skill folder per preset and block
(`$CODEX_HOME/skills/flow-<name>/`, typed `$flow-build`, `$flow-iterate`,
`$flow-critique`, `$flow-parallel`; presets never start on their own) and one
agent file per role (`$CODEX_HOME/agents/flow-<role>.toml`, with no model or
effort). Differences from Claude Code:

- **No workflow scripts.** The preset runs its steps in the main thread:
  planning and review may run in parallel, writes and tests one part at a
  time. It counts rounds against the caps itself, or `/goal` holds the exit
  check.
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
rest of `$CODEX_HOME` as it was; memory's own uninstall never touches flows'
items (they live in flows' ledger, not memory's).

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
npx agent-daemon-memory flows status --allow # the allow rules to paste (fewer prompts during a run)
npx agent-daemon-memory flows helpers        # up to 3 tools that help the presets; installs nothing
npx agent-daemon-memory flows context        # the facts block the presets read
```

These verbs exist only in the preview's package. `setup`, `uninstall`,
`checks` and `bind` print "not in this preview". With the full `ad` runtime,
`ad doctor` lists where one of ad's own skills overlaps a flows preset.

## Where things live

- `~/.agent-daemon/flows/config.json`: your saved profile and caps.
- `~/.agent-daemon/flows/runs/<repo-id>/<run-id>/`: each run's state, the
  guard's log, the leak check and backups of `.git/config` and `.git/hooks`
  for comparison.
- `~/.agent-daemon/flows/sessions/`: which run is live in which session.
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
