# Recall held-out set v2 (W11)

A fresh held-out corpus for prompt-time recall of learnings, written before any more recall tuning. It replaces the old held-out set as the number we report, because that set has been run about ten times and the v1 dev set overstated recall (0.435 on dev against 0.268 held-out).

## Who wrote it and how

- Written 5 Dec 2026 by a clean-room agent (Claude Opus 5.5) that had not seen the recall tuning.
- It read only the scoring code (`runtime/testkit/recall-eval.mjs`), the gate test, the frozen-corpus test, and the dev-set README for the schema. It did **not** open any file of the old held-out corpora (`runtime/test/corpora/`) or the dev sets (`runtime/test/fixtures/recall-dev/`).
- Everything is invented. Project and person names are generic.
- The scoring code named here (`runtime/testkit/recall-eval.mjs`) and the recall it scored moved to the `agent-daemon-memory` package (B1 stage 5e removed ad's copy), and the package exports no scorer. The rule below is kept as pre-registered; ad no longer runs it, and `BASELINE.md` is the one recorded run, made before the move.

## Pre-registration (written and committed before the corpus and before any run)

This section was committed on its own, before the corpus files existed. The git history shows the order.

**Scoring rule.** Exactly `scorePrompts` in `runtime/testkit/recall-eval.mjs`, unchanged, fed by `corePromptIds` with the shipped `PROMPT` options (no option overrides) and `now = 2026-12-01T00:00:00Z`:

- A returned note is **good** if its id is in the prompt's `relevant` or `acceptable` list; otherwise it is bad.
- **Precision** = good returned / all returned, over the whole corpus (micro-averaged). This is the primary metric: precision matters more than recall.
- **Recall** = relevant ids returned / all relevant ids, over the whole corpus. `acceptable` notes do not count toward recall.
- **False on empty** = bad notes returned on prompts whose `relevant` list is empty.

**Also reported (same rule, split by tag).** Each prompt carries one `tag`: `plain`, `hinglish`, `identifier`, `near-dup`, `none` (no right answer). Precision and recall are reported per tag, plus the count of prompts that returned anything for the `none` tag.

**Run policy.**

- The baseline is one run of the current lexical recall on `origin/main` at the commit this branch starts from. The number is recorded as-is in `BASELINE.md`.
- No tuning, no code change to recall, no relabelling after seeing the output. A label found wrong later is fixed only in a new corpus version with a line explaining it, and the baseline is then re-run once and both numbers kept.
- Future tuning must not read this corpus item by item. Report totals only.

**No gate.** This set reports numbers; it does not pass or fail a build. The precision bar the plan holds (≥ 0.8) is the reading to compare against.

## Files

- `notes.jsonl`: one learning per line: `id`, `project`, `text`, `created`.
- `prompts.jsonl`: one prompt per line: `id`, `project`, `prompt`, `relevant` (ids), `acceptable` (ids), `tag`.
- `check-corpus.mjs`: checks the two files against `MANIFEST.json` (exit 1 on a change); `--manifest` rewrites it, for a new corpus version only. Prints counts and hashes, no items.
- `MANIFEST.json`: sha256 of each corpus file (LF-normalised, same as the frozen-corpus test).
- `BASELINE.md`: the one recorded run.
