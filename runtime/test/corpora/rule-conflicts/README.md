# Rule-conflict labelled set (G1.6)

Pre-registered before the detector (`src/rules/conflicts.mjs`) was written: the labels in
`labels.jsonl` were committed first and are not edited to fit the detector's output.
`gen.mjs` is the one-off script that wrote them.

Each row is a pair of entries in the detector's neutral shape (`kind` command / write /
target, `effect` deny / ask / allow, `origin` rules or policy) and one label:

- **contradiction**: one entry allows and the other asks or denies, and some call matches
  both (match sets are taken literally: a command may carry every flag either names).
- **shadow**: both entries block (or both allow) and one covers the other, with the
  covering one at least as severe (deny over ask), so the covered one never decides a call.
- **none**: anything else, including a narrower entry that escalates (a deny inside an ask).

Native program names are case-exact; `*` does not cross a folder, `**` does.
The gate (`test/rule-conflicts-gate.test.mjs`) requires precision ≥ 0.8 on this set.
