# Results (6 Dec 2026)

Rule as pre-registered in README.md (commit `cf61eba`, before the dev set existed). Code at `lowShare` 0.5. After review the cap was moved to count only after the every-session notes are set aside; with the legacy seeding (no every-session notes) that changes nothing in these runs, and W11 was not re-run.

## Dev set (choice)

```
dev lowCap Infinity lines 19  noise 0.158 (3/19)  relevant recall 0.750 (15/20)  projects >20% 2/4  max 0.286
dev lowCap 0        lines 17  noise 0.059 (1/17)  relevant recall 0.750 (15/20)  projects >20% 1/4  max 0.250
dev lowCap 1        lines 19  noise 0.158 (3/19)  relevant recall 0.750 (15/20)  projects >20% 2/4  max 0.286
dev lowCap 2        lines 19  noise 0.158 (3/19)  relevant recall 0.750 (15/20)  projects >20% 2/4  max 0.286
```

Chosen: `lowCap = 0` (largest noise drop, no recall loss).

## W11 (one run)

```
w11 lowCap Infinity lines 61  noise 0.082 (5/61)  relevant recall 0.818 (54/66)  projects >20% 1/8  max 0.222
w11 lowCap 0        lines 57  noise 0.053 (3/57)  relevant recall 0.818 (54/66)  projects >20% 1/8  max 0.222
```

## Verdict: not shipped

Noise fell 2.9 points (0.082 to 0.053), short of the 5-point bar; recall of `relevant` notes held. The cap removed 4 lines: 2 noise and 2 `acceptable`. The option stays in `BRIEF` off (`lowCap: Infinity`), so the brief is unchanged.

Reading it: on W11 the brief is already quiet (8.2% noise, 1 of 8 projects above 20%), so there is little for a cap to remove; both runs are small (61 and 19 lines) and the dev set is tiny. A guess, not measured here: the noise the old held-out set showed may come mostly from notes that pass the 0.5 bar on shared area words, which this cap does not touch. A rerun needs a brief corpus with real session context (branch, paths, commits), not prompts standing in for it.
