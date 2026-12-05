// G1.6 gate: the rule-conflict detector against the labelled set committed before it
// (test/corpora/rule-conflicts, pre-registered in c968ced). Precision ≥ 0.8 over every
// pair it flags; a flag counts only when its type matches the label.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyPair, findConflicts, conflictSummary, fromLockRule } from "../src/rules/conflicts.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const rows = fs.readFileSync(path.join(HERE, "corpora", "rule-conflicts", "labels.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

export function score(rows) {
  let tp = 0, fp = 0, fn = 0;
  const wrong = [];
  for (const r of rows) {
    const got = classifyPair(r.a, r.b)?.type ?? "none";
    if (got !== "none" && got === r.label) tp++;
    else if (got !== "none") { fp++; wrong.push(`${r.id} flagged ${got}, label ${r.label}`); }
    if (r.label !== "none" && got !== r.label) { fn++; if (got === "none") wrong.push(`${r.id} missed ${r.label}`); }
  }
  return { tp, fp, fn, precision: tp / Math.max(1, tp + fp), recall: tp / Math.max(1, tp + fn), wrong };
}

test("the labelled set is the pre-registered one (58 pairs, all three labels)", () => {
  assert.equal(rows.length, 58);
  for (const l of ["contradiction", "shadow", "none"]) assert.ok(rows.filter((r) => r.label === l).length >= 15, l);
});

test("conflict gate: precision ≥ 0.8 on the labelled set", (t) => {
  const s = score(rows);
  t.diagnostic(`tp ${s.tp} fp ${s.fp} fn ${s.fn} precision ${s.precision.toFixed(3)} recall ${s.recall.toFixed(3)}`);
  for (const w of s.wrong) t.diagnostic(w);
  assert.ok(s.precision >= 0.8, `precision ${s.precision}`);
});

test("pair order doesn't change the verdict", () => {
  for (const r of rows) assert.equal(classifyPair(r.a, r.b)?.type ?? "none", classifyPair(r.b, r.a)?.type ?? "none", r.id);
});

test("rules-lock rules convert; starter-policy families are skipped", () => {
  assert.deepEqual(fromLockRule({ id: 3, decision: "deny", rule: { type: "command", program: "git", subcommands: ["push"], flags: null } }), { kind: "command", effect: "deny", origin: "rule 3", program: "git", subcommands: ["push"], flags: [], branches: [] });
  assert.equal(fromLockRule({ id: 1, rule: { type: "policy", family: "env-read" } }), null);
  const es = [fromLockRule({ id: 1, decision: "deny", rule: { type: "command", program: "rm" } }), fromLockRule({ id: 2, decision: "ask", rule: { type: "command", program: "rm", flags: ["-rf"] } })];
  const c = findConflicts(es);
  assert.equal(c.length, 1);
  assert.equal(c[0].type, "shadow");
  assert.deepEqual(conflictSummary(c), { ok: true, note: "1 shadowed: `ad rules policy conflicts`" });
  assert.deepEqual(conflictSummary([]), { ok: true, note: "no conflicting rules" });
});
