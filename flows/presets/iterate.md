---
name: iterate
description: "Build in rounds until the checks pass the bar you pick, in its own workspace, then apply it when you say so. Typed only: /{{f}}:iterate <task>."
argument-hint: "<task> [--plan]"
context: true
script: iterate-run
---
# /{{f}}:iterate: build until it's right

Task: $ARGUMENTS

{{> rules}}

{{> context}}

## Steps

{{> size-up}}

`iterate` needs at least one exit check: a command whose result says whether the task is done. Without one, ask for it.

{{> start-question}}

This preset's own question, the exit bar: **strict** (the default: no medium-or-worse finding) or **standard** (no critical or high), each with **no new failures** (the default) or **fix everything**. With `--plan`, take the plan from `/{{f}}:plan` instead of planning.

{{> approval}}

There is no plan step: the approval has the same summary, cost line and picks, then **Run** or **Cancel**.

{{> workspace}}

{{> recall}}

### Rounds

Each round: implement or fix (`implementer`; one escalation one tier up when there is no progress twice in a row, then stop and ask) → verify and diff (`tester`) → review when the run's diff changed (`reviewer`, `validator`) → when the checks pass the bar, the `evaluator` decides whether to stop. Caps: {{caps}}. When the baseline already fails and the user picked "fix everything", pause and show the failing count first. A plateau ends as a result: "as good as it got: N medium findings left", listed.

{{> workflow}}

For a long run overnight, print the bridge instead of running it (it needs the `ad` runtime):

```print
ad loop "<objective>"
```

{{> finish}}

{{> fallback}}
