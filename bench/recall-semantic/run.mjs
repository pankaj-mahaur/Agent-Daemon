// Semantic recall (D5): scores lexical and hybrid on a prompt corpus with the W11 rule.
// Totals and per-tag splits only; never prints an item. Needs the opt-in setup done in
// a state root: node bench/recall-semantic/run.mjs <state root> <corpus dir>
const [root, dir] = process.argv.slice(2);
if (!root || !dir) {
  console.error("usage: node bench/recall-semantic/run.mjs <state root with semantic/ set up> <corpus dir>");
  process.exit(1);
}
const E = await import("../../runtime/testkit/recall-eval.mjs");
const H = await import("../../runtime/testkit/recall-semantic-eval.mjs");
const embed = await H.corpusEmbedder(root);
if (!embed) {
  console.error("semantic recall is not set up in that root (library or model missing)");
  process.exit(2);
}
const now = new Date("2026-12-01T00:00:00Z");
const corpus = E.loadPromptCorpus(dir);
const vecs = await H.embedCorpus(corpus, embed);
const line = (label, s) => `${label.padEnd(11)} prompts ${String(s.prompts).padStart(3)}  returned ${String(s.returned).padStart(3)}  precision ${s.returned ? s.precision.toFixed(3) : "  n/a"} (${s.good}/${s.returned})  recall ${s.relTotal ? s.recall.toFixed(3) : "  n/a"} (${s.relHit}/${s.relTotal})  false-on-empty ${s.falseOnEmpty}`;
for (const [name, results] of [["lexical", E.corePromptIds(corpus, { now })], ["hybrid", H.hybridPromptIds(corpus, vecs, { now })]]) {
  console.log(`-- ${name}`);
  console.log(line("ALL", E.scorePrompts(results)));
  const tags = [...new Set(corpus.prompts.map((p) => p.tag).filter(Boolean))];
  for (const tag of tags) {
    const sub = results.filter((r) => r.prompt.tag === tag);
    console.log(line(tag, E.scorePrompts(sub)) + (tag === "none" ? `  prompts-with-output ${sub.filter((r) => r.ids.length).length}` : ""));
  }
}
