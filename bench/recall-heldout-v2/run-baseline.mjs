// Held-out v2 (W11): runs the pre-registered rule in README.md. Totals and per-tag
// splits only; never prints an item. Usage: node bench/recall-heldout-v2/run-baseline.mjs
// With --manifest it rewrites MANIFEST.json (sha256 of LF-normalised corpus files).
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const FILES = ["notes.jsonl", "prompts.jsonl"];
const sha = (f) => createHash("sha256").update(fs.readFileSync(path.join(DIR, f), "utf8").replace(/\r\n/g, "\n")).digest("hex");

if (process.argv.includes("--manifest")) {
  const files = Object.fromEntries(FILES.map((f) => [f, { sha256: sha(f), items: fs.readFileSync(path.join(DIR, f), "utf8").split(/\r?\n/).filter(Boolean).length }]));
  fs.writeFileSync(path.join(DIR, "MANIFEST.json"), JSON.stringify({ version: 1, files }, null, 2) + "\n");
  console.log(JSON.stringify(files, null, 2));
  process.exit(0);
}

const E = await import("../../runtime/testkit/recall-eval.mjs");
const corpus = E.loadPromptCorpus(DIR);
const results = E.corePromptIds(corpus, { now: new Date("2026-12-01T00:00:00Z") });
const line = (label, s) => `${label.padEnd(11)} prompts ${String(s.prompts).padStart(3)}  returned ${String(s.returned).padStart(3)}  precision ${s.returned ? s.precision.toFixed(3) : "  n/a"} (${s.good}/${s.returned})  recall ${s.relTotal ? s.recall.toFixed(3) : "  n/a"} (${s.relHit}/${s.relTotal})  false-on-empty ${s.falseOnEmpty}`;
console.log(`corpus: ${corpus.notes.length} notes, ${corpus.prompts.length} prompts; notes.jsonl ${sha("notes.jsonl").slice(0, 12)} prompts.jsonl ${sha("prompts.jsonl").slice(0, 12)}`);
console.log(line("ALL", E.scorePrompts(results)));
for (const tag of ["plain", "hinglish", "identifier", "near-dup", "none"]) {
  const sub = results.filter((r) => r.prompt.tag === tag);
  const s = E.scorePrompts(sub);
  console.log(line(tag, s) + (tag === "none" ? `  prompts-with-output ${sub.filter((r) => r.ids.length).length}` : ""));
}
