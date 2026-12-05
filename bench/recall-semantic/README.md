# Semantic recall: dev pick and held-out run (decision D5)

Optional local embeddings for prompt-time recall, off by default. This folder records how the method and thresholds were picked and the one held-out run.

## Method

Hybrid with lexical recall (`runtime/src/memory/recall-semantic.mjs`):

- Every lexical pick is kept (lexical score at or above the shipped `PROMPT` threshold, 0.32).
- At most one note lexical left out is added: the note whose cosine to the prompt is highest, when that cosine is at least 0.5 and beats the next-best left-out note by at least 0.1.
- The total cap (3) and the supersession rule are unchanged.
- Model: `Xenova/all-MiniLM-L6-v2` (q8, 384 dimensions), run locally through `@huggingface/transformers` 4.3.2, mean-pooled and normalised.

## Dev pick

Picked on the dev sets only: `runtime/test/fixtures/recall-dev/prompt`, `prompt-2` (the lexical tuning sets) and `prompt-sem` (40 notes, 42 prompts, written for this lane, paraphrase-heavy: prompts describe the symptom, not the fix). A grid over a veto cosine for lexical picks, the add cosine, a lexical floor for added notes, the margin, and the number added. A veto never helped precision enough to keep. Totals over the three sets, `now = 2026-12-01`:

| | precision | recall | false on empty |
|---|---|---|---|
| lexical (shipped) | 0.873 (55/63) | 0.419 (54/129) | 5 |
| hybrid (picked) | 0.860 (74/86) | 0.566 (73/129) | 5 |

Per set, hybrid: `prompt` P 0.853 R 0.609 · `prompt-2` P 0.829 R 0.617 · `prompt-sem` P 0.941 R 0.444 (lexical 0.857 / 0.167). Lower add thresholds raise recall further but drop precision below 0.83 on the dev totals.

## Pre-registered reading of the held-out run (written before the run)

The held-out set is `bench/recall-heldout-v2` (W11), scored once with its own pre-registered rule (`scorePrompts`, `now = 2026-12-01`), with the configuration above, no change after the run. Hybrid **beats lexical** there only if all three hold, against the recorded lexical baseline (precision 0.964, recall 0.803, false on empty 0):

1. recall is higher;
2. precision is at least 0.8 and at most 0.02 below lexical (so at least 0.944);
3. false on empty is not higher.

If it does not beat lexical, semantic recall stays off by default and opt-in only, and the result is reported as is.

## Held-out run (one run, 5 Dec 2026)

`node bench/recall-semantic/run.mjs <state root> bench/recall-heldout-v2`, configuration as above, commit `9ccc763`. The lexical line reproduces `bench/recall-heldout-v2/BASELINE.md` exactly.

```
-- lexical
ALL         prompts  80  returned  55  precision 0.964 (53/55)  recall 0.803 (53/66)  false-on-empty 0
-- hybrid
ALL         prompts  80  returned  60  precision 0.933 (56/60)  recall 0.833 (55/66)  false-on-empty 0
plain       prompts  24  returned  20  precision 0.850 (17/20)  recall 0.708 (17/24)  false-on-empty 0
hinglish    prompts  16  returned  13  precision 1.000 (13/13)  recall 0.813 (13/16)  false-on-empty 0
identifier  prompts  16  returned  17  precision 0.941 (16/17)  recall 1.000 (16/16)  false-on-empty 0
near-dup    prompts   8  returned  10  precision 1.000 (10/10)  recall 0.900 (9/10)  false-on-empty 0
none        prompts  16  returned   0  precision   n/a (0/0)  recall   n/a (0/0)  false-on-empty 0  prompts-with-output 0
```

**Reading: it does not beat lexical.** Recall rose (0.803 → 0.833, two more relevant notes) and false on empty stayed 0, but precision fell 0.031 (0.964 → 0.933), past the 0.02 allowed. Of the five notes the hybrid added, two were wrong. It still clears the plan's 0.8 bar. Semantic recall therefore stays **off by default**, opt-in only. Not tuned after the run.

**After the run (review fixes, not tuning):** a prompt with no words of its own now gets nothing (as in lexical recall), the hook falls back to lexical after 3 s, and a cold cache fills at most 64 notes per prompt. The thresholds are unchanged. The held-out set was not re-run: this change can only remove notes from prompts with no query words, and the `none` tag already returned nothing.
