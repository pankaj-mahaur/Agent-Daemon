#!/usr/bin/env node
// F1g: check the flows packs' sources (provenance, licences, names, budgets, safety lint, personal
// content). `node runtime/scripts/check-flows-pack.mjs [pack ...]`; exits 1 on any finding.
// Private names to sweep for come from the file named by AD_PACK_PERSONAL_TERMS (one per line).
import { PACK_NAMES, checkPack, loadPack, localPersonalTerms, renderPack } from "../src/flows/packs.mjs";

const names = process.argv.slice(2).length ? process.argv.slice(2) : PACK_NAMES;
const extraTerms = localPersonalTerms(process.env.AD_PACK_PERSONAL_TERMS);
console.log(`name sweep: ${extraTerms.length ? `${extraTerms.length} private terms` : "structural patterns only (set AD_PACK_PERSONAL_TERMS for names)"}`);
const loaded = names.map((n) => loadPack(n));
let bad = 0;
for (const pack of loaded) {
  const findings = checkPack(pack, renderPack(pack), { others: loaded.filter((o) => o !== pack), extraTerms });
  console.log(`${pack.name}: ${pack.items.length} items, ${findings.length ? `${findings.length} findings` : "clean"}`);
  for (const f of findings) console.log(`  ${f.file}${f.line ? `:${f.line}` : ""} [${f.rule}] ${f.message}${f.text ? `: ${f.text}` : ""}`);
  bad += findings.length;
}
process.exit(bad ? 1 : 0);
