// Held-out v2 (W11): checks the frozen corpus. The two corpus files must still match the sha256 in
// MANIFEST.json (LF-normalised), so a label can't change quietly; exits 1 when one does.
// Usage: node bench/recall-heldout-v2/check-corpus.mjs
// With --manifest it rewrites MANIFEST.json (only for a new corpus version, with a line in README.md).
// Prints counts and hashes only, never an item. The scoring run itself (the rule in README.md) lived
// in ad's old in-tree recall code, which moved to the agent-daemon-memory package.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const FILES = ["notes.jsonl", "prompts.jsonl"];
const read = (f) => fs.readFileSync(path.join(DIR, f), "utf8").replace(/\r\n/g, "\n");
const sha = (f) => createHash("sha256").update(read(f)).digest("hex");
const items = (f) => read(f).split("\n").filter(Boolean).length;

const actual = Object.fromEntries(FILES.map((f) => [f, { sha256: sha(f), items: items(f) }]));

if (process.argv.includes("--manifest")) {
  fs.writeFileSync(path.join(DIR, "MANIFEST.json"), JSON.stringify({ version: 1, files: actual }, null, 2) + "\n");
  console.log(JSON.stringify(actual, null, 2));
  process.exit(0);
}

const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "MANIFEST.json"), "utf8"));
let bad = 0;
for (const f of FILES) {
  const want = manifest.files?.[f];
  const ok = want && want.sha256 === actual[f].sha256 && want.items === actual[f].items;
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${f}: ${actual[f].items} items, sha256 ${actual[f].sha256.slice(0, 12)}${ok ? "" : ` (manifest: ${want?.items} items, ${String(want?.sha256).slice(0, 12)})`}`);
}
process.exit(bad ? 1 : 0);
