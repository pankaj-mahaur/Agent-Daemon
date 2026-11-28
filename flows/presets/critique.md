---
name: critique
description: "A second opinion on your working diff, a branch or a PR: one lens per reviewer, each finding validated. Reads only. Typed only: /{{f}}:critique [scope]."
argument-hint: "[working | branch <name> | pr <number>] [--fix]"
context: true
script: critique-run
---
# /{{f}}:critique: a second opinion

Scope: $ARGUMENTS (the working diff when empty)

{{> rules}}

{{> context}}

## Steps

Start here if the user has no reviewed learnings yet:

```print
{{pkg}} mistakes --save
{{pkg}} review
```

Then `/{{f}}:critique` on the working diff.

1. **Scope**: the working diff, a branch, or a PR read with `gh`. The tester writes the diff file into the run's meta folder.
2. **Start question and approval** without a plan: the cost line, rules likely to fire, picks; **Run** or **Cancel**. A ticked review skill runs in your thread as an extra lens.
3. **Recall** as below.
4. **Find**: one `reviewer` per lens, at most 4 (your learnings and rules, when any apply; correctness; security; tests), `balanced`, wave at most 3.
5. **Validate**: one `validator` per lens, `deep`. Each finding: severity, file:line, defect, failure scenario, the plan line, rule or learning it breaks, CONFIRMED or REJECTED.
6. **Report**, ranked, then the retro line. Caps: {{caps}}.

`critique` reads only: its agents get a read-only root at the repo and write only in the meta folder. With no learnings yet, say so and suggest the host's own review. `--fix` asks a second question that starts `/{{f}}:iterate` on the confirmed findings, with its own snapshot, baseline, cost line and caps.

{{> recall}}

{{> workflow}}

{{> fallback}}
