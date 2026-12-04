---
name: project
description: "Research, plan in parts, review the plan in rounds until it holds, then build it part by part. Typed only: /{{f}}:project <goal> [--continue]."
argument-hint: "<goal> [--continue]"
context: true
script: project-run
---
# /{{f}}:project: research → plan in parts → review rounds → build per part

Goal: $ARGUMENTS

{{> rules}}

{{> context}}

## Steps

This preset is for work with several parts and real unknowns: a new subsystem, a front end, a rewrite, a migration. If one `/{{f}}:build` would finish it, say so and stop.

Refuse, with the reason in one line, when the data block shows `git: none`, `git: unborn`, or a `state` other than `ok`. If `worktrees-ignored: no`, ask before adding the line `.claude/worktrees/` to `.git/info/exclude`; without a yes there is no run.

### Clarify (you, no agent)

Ask until you can write down: the goal and how the user will know it is met (measurable); what is out of scope; the constraints; and the decisions that are matters of taste, which are the user's and never made silently. Then list the research questions, each one answerable ("which session store survives a restart on one server", not "research auth"), in at most three sets: the upstream or reference source you build on; the engineering domain (libraries, platform quirks, testing); how others built the same thing and what went wrong for them. Where the code fits in is your own read, not a research set.

{{> start-question}}

For this preset the depth question is not asked. Ask instead where the plan and the research notes may be written: a folder the user names, or nowhere (they stay in this conversation). Nothing is written outside that folder, and run agents write no documents: you write them from their reports, in your own words.

{{> approval}}

The approval shows the clarified goal and the research questions, not a plan. Its cost line covers the planning stage (at most 24 agents); each part then costs what `/{{f}}:iterate` costs.

If `$ARGUMENTS` names a plan file the user's folder already holds, skip to the first part that file does not mark done.

The planning stage reads and never edits: it runs read-only, like `/{{f}}:critique`, on a snapshot of the user's tree. Nothing changes in the repo until a part is applied.

{{> recall}}

### Research, plan, review rounds (the workflow)

1. **Research** (`researcher`, at most 3 in parallel): one question set each, a word cap, concrete names and links, and `VERIFIED` or `UNVERIFIED` on every claim. A summary is a lead, not a fact: open every claim the plan will rest on (a price, a limit, a licence, "X supports Y") at its source yourself. Write each topic's note in your own words, never pasted source text. One round, plus a second only for questions the first raised; two rounds that do not settle a question mean a spike, not more reading.
2. **Plan v1** (`planner`, `deep`): a goal with success criteria; a decisions table where every row says why and cites the research; the parts, each small enough for one `/{{f}}:iterate` loop, with owned files, dependencies, a tier, skills and a **Done-when** of checkable statements, each ending with the command that checks it where one exists; risks; what stays for later; a revision log.
3. **Review rounds** (`reviewer`, `deep`): fresh reviewers who have not seen the conversation, in two lenses at once, **technical** (every claim checked against the code and the docs, not against the plan's word) and **product** (the ask, the first-use path, the order of delivery, what the user must decide), then one `validator` that tries to disprove their findings. Severities: critical (cannot work, loses data, leaks a secret, breaks production), high (works only in the demo case or forces a rewrite of a later part), medium, low; a risk that a spike or a gate with a fallback already covers is medium, or rounds never converge. The `planner` then applies every confirmed finding or declines it with a written reason, and bumps the version. The plan is **final** at the first round with no confirmed critical or high finding; lows are fixed or logged and never reopen it. Caps: {{caps}}. A critical still open in the last round means the plan has a structural problem: stop and show it, because more rounds will not fix it.

{{> workflow}}

This workflow's `args` carry `goal`, `questions` (the sets, at most 3) and `scope` (the clarified scope, constraints and taste decisions) instead of a plan and check commands; a relaunch adds `plan` and `notes`. Its result `state` is `final` or `needs-input` with a `reason` (`plan-not-final`, `validator-silent`, `cap-reached`); show the reason, and never treat a stop as a final plan.

### Approve the final plan (host dialog)

Show the final plan and a three-line summary: rounds run, findings by severity per round, what was declined and why. The user's choices: **Approve and build**, **Revise** (the user's changes go into a relaunch of the same run with `plan` and `notes`: research and plan v1 are skipped, the notes are applied, and review rounds continue within the caps), **Cancel**. Offer a spike for every unknown the plan still names: a small `/{{f}}:build` run with a time box, on one yes-or-no or numeric question, whose result goes into the plan and whose code is never applied. Write the plan file (with a per-part status column) only into the folder the user named.

### Build, one part at a time

For each part in order, run `/{{f}}:iterate` with the part's Done-when commands as its exit checks, the part and the final plan as its task, and the profile and exit bar the user approved. A part with no command to check it needs one from the user, or runs as `/{{f}}:build` instead. Each part is its own run with its own workspace and end dialog: it starts from the tree as it is, so apply a part before the next one begins. Mark the part done in the plan file once it is applied.

Without `--continue`, stop after each part and say what comes next. With `--continue`, move on to the next part by yourself when a part ends clean (its checks pass the bar and it is applied), and report "part N of M" between parts. Stop at once for anything else: a part that ends as "as good as it got", a real decision (a data migration, a new dependency, anything destructive), a usage limit, or the end of the plan.

{{> finish}}

{{> fallback-full}}
