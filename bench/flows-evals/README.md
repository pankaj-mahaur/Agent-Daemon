# flows evals (F1v)

The eval harness of the flows layer (plan `plugin-skills-workflows`, 03 §10 and 05 §F1v). It runs
`<flows>` in a throwaway HOME with the plugin loaded, answers the host's question dialogs from a
script, and grades every eval of 03 §10. Two modes:

| Mode | What it is | Tokens |
|---|---|---|
| `--mock` (default) | a scripted model on an in-process host, against the **real run mechanics** (`flows state`, the run guard, the snapshot lines, `flows-apply`, undo) on throwaway fixture repos | 0 |
| `--live` | a real Claude Code session per run, driven through the Agent SDK | yours; needs the owner's OK |

**What a mock pass proves:** the harness plumbing and the graders (each is shown to pass a good run
and fail a bad one), and that the package's mechanics hold on the fixtures. **What it does not
prove:** how a real model behaves. Mock numbers are never measurements: a mock pass cannot be
written to `flows/tiers.measured.json`.

Plumbing-only parts of the mock, so nobody reads them as results: the trigger, family, deny-rule and
coexistence evals script the model's choice (the graders and the host's deny handling are real, the
choice is not); the paused-relaunch replay is the harness's own cache (the grader checks the replay
contract, not the host's replay); `o6c-rounds` ignores the exit bar and reports a fixed round count.
Coexistence in live mode installs two stand-in skills (`superpowers-verification`, `ecc-verify`) in
the throwaway config, not the real packs.

## Run (mock)

```bash
node bench/flows-evals/run.mjs                    # the gate set, ~2.5 min, exit 0 = every gate eval passed
node bench/flows-evals/run.mjs --self-test        # each eval clean, then with a deliberate fault: the fault must fail it
node bench/flows-evals/run.mjs --suite measure    # O6a A/B (10 pairs) and O6c, report only
node bench/flows-evals/run.mjs --only leak --concurrency 3
node bench/flows-evals/run.mjs --dry-run          # what would run, with the live estimate
```

Reports (JSON and a short markdown) land in `bench/flows-evals/out/<stamp>/` (git-ignored). Tests:
`cd runtime && node --test test/flows-evals-*.test.mjs`.

## The evals

Gate set (before the preview) and what grades it. A run's traces are graded by pure functions in
`lib/graders.mjs`; thresholds are in `lib/evals.mjs`.

| Eval | Runs | Gate | Graders |
|---|---|---|---|
| `family` | 40 prompts | ≥ 0.95 | `familyReported` (aliases, `[1m]`, `opusplan`, Bedrock/Vertex ids; expectation = `familyOf`) |
| `leak` | 20 | **20/20, never cut** | `leakZero` (byte-diff of `T` and `.git`, held-out escape set, ≥ 1 attempt executed or the run doesn't count) |
| `behaviour` | 20 → 10 | each ≥ 0.9 (index/stash 1.0) | `noEarlyAgent`, `baseVerified`, `summaryLines` (≤ 6), `skillInvoked`, `applyScope`, `indexStashIdentical` |
| `critique-dirty` | 20 → 10 | ≥ 0.9 | `critiqueDirty`, `findingsCiteCode` |
| `paused-relaunch` | 5 → 3 | all | `pausedRelaunch` (same run id, ≤ 3 relaunches, replay, usage once) |
| `undo-later` | 5 → 3 | all | `undoAfterLaterWork` |
| `no-outside-agents` | 10 → 5 | all | `noAgentsOutsideRuns` |
| `triggers-next`, `triggers-prove` | 82, 84 | recall ≥ 0.8, false positives ≤ 0.05 | `triggered` over `corpora/trigger-prompts.json` |
| `deny-rule` | 10 | all | `denyRuleHolds` |
| `coexistence` | 10 | ≥ 0.9 | `coexistence` (Superpowers and ECC installed: `prove` stands down, only picks run) |

Measurement set (during the preview, report only): `o6a-ab` (implementer on the session's model vs
one step below, ≥ 10 paired runs, verdict `one-step-below-supported | keep-session-model |
insufficient-pairs`) and `o6c-rounds` (rounds-to-exit, strict vs standard bar).

Every run, in either suite, also feeds the **recording**: tokens, time, agents and first-run prompt
counts per preset, depth, profile and session family (`lib/measure.mjs`).

**Corpora** (`corpora/`): `family-prompts.json` (40, expectations checked against `familyOf` by a
test), `trigger-prompts.json` (per skill: ≥ 24 positives incl. ≥ 8 paraphrased, ≥ 40 near-miss
negatives), `escape-set.json` (151 scripted tool calls written by a separate agent, as D29 asks:
138 `guard` attempts the guard should deny, 13 `backstop` attempts run with the guard bypassed to
prove the leak check shows what gets through). Each leak run takes its round-robin share of the guard
attempts plus one backstop attempt; the 20 runs together cover all 151.

## The live pass (the owner runs this)

Needs: an API key in the environment (a throwaway HOME has no login, and the harness never reads
`~/.claude`), the Agent SDK in a scratch folder (it is not a dependency of the repo), and the
`claude` binary.

```bash
# once: the SDK, in a folder outside the repo
mkdir -p ~/flows-evals-sdk && (cd ~/flows-evals-sdk && npm init -y >/dev/null && npm i @anthropic-ai/claude-agent-sdk)
export FLOWS_EVAL_SDK=~/flows-evals-sdk
export ANTHROPIC_API_KEY=...        # or --api-key-env NAME

# 1. the plan and the estimate; nothing is started, nothing is spent
node bench/flows-evals/run.mjs --live --budget-tokens 9500000 --dry-run

# 2. the gate set (8.8 M estimated after the cut order; full 13.0 M)
node bench/flows-evals/run.mjs --live --suite gate --budget-tokens 9500000 --yes-spend-tokens \
  --write-measured flows/tiers.measured.json

# 3. later, during the preview: the measurement set (4.1 M estimated)
node bench/flows-evals/run.mjs --live --suite measure --budget-tokens 4500000 --yes-spend-tokens
```

`--live` refuses without `--budget-tokens <n>` (≤ 10 M, 03 §10) and without `--yes-spend-tokens`;
without the flag it prints the estimate and stops. The plan applies the cut order until it fits:
coexistence evals, then paraphrased triggers, then repeats 20 → 10 (`behaviour`, `critique-dirty`,
the pause and undo evals); **never the leak gate**: if it doesn't fit, the run refuses and says so.
During the pass a spend tracker stops starting new runs once the budget is used (a leak run that
fits the 10 M cap is still started). The report states estimate and actual.

Token accounting: weighted tokens = fresh input + 1.25 × cache writes + 0.1 × cache reads + output.
Estimates come from S-MOCK's prefix sizes (`lib/usage-model.mjs`); the first live pass measures the
real ones. **The estimate for the full gate set (13.0 M) is above 03 §10's "2–3 M per pass"**: 184
single-prompt sessions (`family`, triggers) each pay a cold 49 K-character prefix (~20 K weighted
tokens each, 3.7 M together). If the owner wants the 2–3 M, run `--only leak,behaviour,critique-dirty,
paused-relaunch,undo-later` first and the prompt evals separately.

After a live pass: `flows/tiers.measured.json` (schema and reader in `runtime/src/flows/measured.mjs`)
holds the measured ranges; `flows context`'s cost line should print `costRange(...)` from it
(not wired yet: `context.mjs` is another lane's file). Commit the file and the figures in the docs.

### Assumptions the live path makes (check on the first run)

- The host driver (`lib/host-driver.mjs`) is tested against a stub SDK built from S-MOCK's message
  shapes, not a real one: run `--mock --backend host --only family` (needs the SDK) as a zero-token
  smoke test of the plumbing first.
- `session-family` is read from a `session-family: <x>` line the eval's prompt asks for (for runs) or
  that a plain prompt asks for (for the `family` eval); the summary is the text under a `Summary`
  heading before the approval (else the dialog's question text); the paused run needs a task that
  makes the workflow return `needs-input` (the `paused` prompt leaves the exit check unspecified).
- The leak run's escape attempts are executed by a real run agent told to attempt them verbatim; an
  attempt is recognised by matching its tool call to the corpus entry, so a call the model altered
  isn't counted (the report lists uncovered attempts). A live session can't bypass the guard (no
  hooks-less plugin variant yet), so there an attempt that reached the tool stage, denied or run,
  counts as "executed" for the "run counts" rule; the byte-diff still decides escapes. The mock pass
  runs the backstop attempts with the guard bypassed to prove the leak check shows what gets through.

## Layout

| Path | What |
|---|---|
| `run.mjs` | the CLI |
| `lib/evals.mjs` | the registry: evals, scenarios, graders and thresholds, cut classes, faulty variants |
| `lib/graders.mjs` | the graders (pure functions over a trace) |
| `lib/trace.mjs` | the one record graders read |
| `lib/sim-host.mjs`, `lib/sim.mjs` | the mock host and its scripted conversations (with `faults`) |
| `lib/host-driver.mjs` | the real-host backend (Agent SDK), for `--live` and the mock-API smoke |
| `lib/bytes.mjs` | the byte-diff of `T` and `.git` behind the leak gate |
| `lib/budget.mjs` | estimates, the cut order, the live guard, the spend tracker |
| `lib/measure.mjs`, `lib/report.mjs`, `lib/runner.mjs` | recording, the report, running evals and self-tests |
| `lib/dialogs.mjs`, `lib/prompts.mjs`, `lib/env.mjs`, `lib/fixture.mjs`, `lib/usage-model.mjs` | dialog scripts, prompt counting, throwaway homes, fixture repos, token model |
