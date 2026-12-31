# Flows F0 spikes

The record of the spike. The maintained copy of these scripts, and the nightly job that runs `s-run.sh`, are in [agent-daemon-memory](https://github.com/pankaj-mahaur/agent-daemon-memory/tree/main/tools/spikes/flows), with the flows code. In this copy `s-run.sh` fails two checks on Windows and does not run inside the macOS sandbox.

Re-runnable checks behind the flows layer's F0 spikes. They drive the real `claude` binary against a local, step-scripted mock of the Messages API (`mock-anthropic.mjs`): no account, no network, no usage. Every run gets its own throwaway `HOME` and `CLAUDE_CONFIG_DIR` under `/var/tmp/ad-flows-spikes` (set `SPIKE_ROOT` to move it); the user's own config is never read.

| Script | Spike | What it checks |
|---|---|---|
| `s-mock.mjs` | S-MOCK | a plugin agent runs against the mock; what reaches the hooks from a subagent |
| `s-mock-sdk.mjs` | S-MOCK | the Agent SDK answers `AskUserQuestion` from a script (needs the SDK installed in `SPIKE_SDK`); a `PostToolUse` hook sees the answers |
| `s-capture.mjs` | S-CAPTURE | which flow-generated texts reach `UserPromptSubmit` (briefs, workflow agents, task notifications, `/loop`, cron, `/goal`), each re-classified by the memory product's `prompt-source.mjs` as an attended session |
| `s-subhook.mjs` | S-SUBHOOK | `PreToolUse` fires and bites for foreground, background, worktree and workflow agents; `ask` from three background agents; project keys in a worktree |
| `s-tier.mjs` | S-TIER | the model and effort each agent's request carries: per-call alias, role files, `CLAUDE_CODE_SUBAGENT_MODEL` (+ `_FORCE`), `CLAUDE_CODE_EFFORT_LEVEL`, a hooks module's `agent.spawn` / `turn.step`, the advisor setting |
| `s-plugin.mjs` | S-PLUGIN | what a flows-shaped plugin adds to every request; bare `/build`; clashes with bundled skills and another plugin; workflow listing |
| `s-inject.mjs` | S-INJECT | a typed skill's command injection with scoped `allowed-tools`, under a deny rule, `disableSkillShellExecution`, each mode, a hook deny |
| `s-wf.mjs` | S-WF | where a run's workspace can live without prompts (sibling folder, `.claude/worktrees/`, an excluded folder) in default and acceptEdits modes; anchored git forms; replay; `Skill(...)` deny in workflow agents; plugin `bin/` on PATH |
| `s-run.sh` | S-RUN | the run-mechanics git sequences (snapshot, verify, workspace, rounds, Apply, merge, undo, leak and revert, parts, autocrlf, split index) on fixture repos; plain bash + git, any OS |
| `s-run-sandbox.mjs` | S-RUN | `s-run.sh` through Claude Code's sandboxed Bash tool, main thread and workflow agent |

## Running

```bash
node tools/spikes/flows/run.mjs tools/spikes/flows/s-subhook.mjs all
node tools/spikes/flows/run.mjs tools/spikes/flows/s-tier.mjs tier-sonnet
bash tools/spikes/flows/s-run.sh
```

`run.mjs` runs `claude -p` with `--permission-prompts none` where a scenario counts prompts: anything that would ask is denied, so a denial is a would-be prompt. Add `--owner` to a single scenario to get a `launch.sh` that opens the interactive TUI against the same mock (still no account, sandbox `HOME`), for the checks only a person can see; press Enter in the first terminal afterwards to print the scenario's check.

`project-keys.mjs` opens a memory store: it refuses unless `AD_ROOT` is under the spike root. Spike output stays under the spike root and is never committed.
