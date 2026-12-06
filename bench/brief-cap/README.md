# Brief low-confidence cap (Phase D, C6)

Question: the session-start brief for some projects carries too many weakly matched learnings (3 of the 8 old held-out brief projects were above 20% irrelevant). Does a cap on the number of low-confidence notes in the brief cut that noise without losing the notes that matter?

## Pre-registration (committed on its own, before the dev set and before any run)

**The cap.** A new option on the brief ranking (`BRIEF` in `runtime/src/memory/recall-rank.mjs`): in the work tier (a brief built from work context, not the no-context fallback), a note whose score is below `lowShare` × the top score is low-confidence; the brief keeps at most `lowCap` low-confidence notes, the best-scored ones. Notes at or above the line, and the every-session (standing) notes, are untouched. `lowShare` is fixed at 0.5 (the existing off-topic bar), not tuned. `lowCap = Infinity` is today's brief.

**Candidates.** `lowCap` in {0, 1, 2}.

**Metric (the closest the W11 corpus supports).** W11 (`bench/recall-heldout-v2/`) has notes and labelled prompts but no session context, so each prompt stands in for one session's work: the brief is built for the prompt's project with context `{branch: null, paths: [], commits: [prompt text]}`, shipped `BRIEF` options plus the cap, `now = 2026-12-01T00:00:00Z`, the "legacy" seeding (no standing notes), through `selectBrief` and `renderBrief` as `coreBriefIds` does.

- **Brief noise** = brief lines whose id is not in that prompt's `relevant` or `acceptable` list / all brief lines, summed over every prompt (micro-averaged). Prompts tagged `none` count: every line they get is noise.
- **Relevant-line recall** = the prompt's `relevant` ids that appear in its brief / all `relevant` ids.
- Also reported: per-project noise, and how many of the 8 projects are above 20%.

**Choosing the cap (dev set only).** On a dev set written for this (`dev/`, same schema as W11, generic names, no personal data), pick the candidate with the largest noise drop whose recall drop is at most 0.05; on a tie, the larger cap. If none qualifies, nothing is scored on W11 as a ship candidate and the code path stays off.

**Bar to ship (W11, one run).** Against `lowCap = Infinity` on the same rule: brief noise down by at least 5 percentage points (absolute) **and** relevant-line recall down by at most 0.05 (absolute). If it clears, the chosen cap ships as the default in `BRIEF` (still behind `recall_mode`: off sends no brief at all). If it does not, the measurement and this README are committed and the option ships off (`lowCap: Infinity`) with a note.

**Run policy.** W11 is not read item by item and is run once with the chosen cap and the baseline. No change to the cap, the metric or the corpus after that run.

## Files

- `dev/notes.jsonl`, `dev/prompts.jsonl`: the dev set (written after this section was committed).
- `run.mjs`: the metric above; `node bench/brief-cap/run.mjs dev` or `... w11`. Totals only.
- `RESULTS.md`: the dev choice and the one W11 run.
