// C6 brief low-confidence cap: the pre-registered metric in README.md. Totals only;
// never prints an item. Usage: node bench/brief-cap/run.mjs dev|w11 [cap ...]
import path from "node:path";
import { fileURLToPath } from "node:url";
import { selectBrief, BRIEF } from "../../runtime/src/memory/recall-rank.mjs";
import { renderBrief } from "../../runtime/src/memory/recall-render.mjs";
import { loadPromptCorpus, asNote } from "../../runtime/testkit/recall-eval.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const which = process.argv[2];
const dir = which === "dev" ? path.join(DIR, "dev") : which === "w11" ? path.join(DIR, "..", "recall-heldout-v2") : null;
if (!dir) throw new Error("usage: run.mjs dev|w11 [cap ...]");
const caps = process.argv.slice(3).length ? process.argv.slice(3).map(Number) : [Infinity, 0, 1, 2];
const now = Date.parse("2026-12-01T00:00:00Z");
const corpus = loadPromptCorpus(dir);
const byProject = new Map();
for (const n of corpus.notes) {
  if (!byProject.has(n.project)) byProject.set(n.project, []);
  byProject.get(n.project).push(asNote(n));
}

export function briefIds(notes, prompt, lowCap) {
  const ctx = { branch: null, paths: [], commits: [prompt] };
  const sel = selectBrief(notes, ctx, { now, opts: { ...BRIEF, lowCap } });
  const b = renderBrief({ standing: sel.standing.map((r) => r.note), work: sel.work.map((r) => r.note), branch: null, fallback: sel.fallback, product: "p", now });
  return b ? b.ids : [];
}

for (const cap of caps) {
  let lines = 0, noise = 0, relTotal = 0, relHit = 0;
  const proj = new Map();
  for (const p of corpus.prompts) {
    const ids = briefIds(byProject.get(p.project) ?? [], p.prompt, cap);
    const ok = new Set([...p.relevant, ...(p.acceptable ?? [])]);
    const bad = ids.filter((id) => !ok.has(id)).length;
    lines += ids.length;
    noise += bad;
    relTotal += p.relevant.length;
    relHit += p.relevant.filter((id) => ids.includes(id)).length;
    const s = proj.get(p.project) ?? { lines: 0, bad: 0 };
    s.lines += ids.length;
    s.bad += bad;
    proj.set(p.project, s);
  }
  const over20 = [...proj.values()].filter((s) => s.lines && s.bad / s.lines > 0.2).length;
  const maxShare = Math.max(...[...proj.values()].map((s) => (s.lines ? s.bad / s.lines : 0)));
  console.log(`${which} lowCap ${String(cap).padEnd(8)} lines ${lines}  noise ${(lines ? noise / lines : 0).toFixed(3)} (${noise}/${lines})  relevant recall ${(relHit / relTotal).toFixed(3)} (${relHit}/${relTotal})  projects >20% ${over20}/${proj.size}  max ${maxShare.toFixed(3)}`);
}
