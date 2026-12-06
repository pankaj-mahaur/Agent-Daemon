# Baseline (one run, 5 Dec 2026)

Current lexical prompt recall on `origin/main` @ `0598af9`, shipped `PROMPT` options, rule as pre-registered in README.md. Corpus commit `f5dcd80`; hashes in MANIFEST.json (notes `517376dce667`, prompts `edb746e61310`). Recorded as-is: no tuning and no relabelling after the run.

```
corpus: 96 notes, 80 prompts; notes.jsonl 517376dce667 prompts.jsonl edb746e61310
ALL         prompts  80  returned  55  precision 0.964 (53/55)  recall 0.803 (53/66)  false-on-empty 0
plain       prompts  24  returned  18  precision 0.889 (16/18)  recall 0.667 (16/24)  false-on-empty 0
hinglish    prompts  16  returned  13  precision 1.000 (13/13)  recall 0.813 (13/16)  false-on-empty 0
identifier  prompts  16  returned  15  precision 1.000 (15/15)  recall 0.938 (15/16)  false-on-empty 0
near-dup    prompts   8  returned   9  precision 1.000 (9/9)  recall 0.900 (9/10)  false-on-empty 0
none        prompts  16  returned   0  precision   n/a (0/0)  recall   n/a (0/0)  false-on-empty 0  prompts-with-output 0
```

## Reading it

- **Precision 0.964** clears the plan's 0.8 bar. No note came back on any of the 16 no-answer prompts.
- **Recall 0.803 is far above the old held-out's 0.268.** Treat this as a property of the set, not as progress in recall. One author wrote each note and its prompts, so they share a lot of vocabulary and a lexical ranker finds them easily. Paraphrase-heavy prompts are rare: `plain` prompts have the lowest recall (0.667) because they describe symptoms rather than naming the fix. A later version should add more prompts written by a second author from the symptom only.
- The two bad returns are both in `plain`.
