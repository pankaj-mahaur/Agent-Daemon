// Scoring the optional semantic recall (decision D5) the same way recall-eval.mjs
// scores lexical recall: same corpus shape, same renderer, totals only.

import { selectPromptHybrid, SEMANTIC, loadEmbedder } from "../src/memory/recall-semantic.mjs";
import { renderPrompt } from "../src/memory/recall-render.mjs";
import { ownWords } from "../src/mistakes/classify.mjs";
import { asNote } from "./recall-eval.mjs";

/** Embeds every note and prompt of a corpus once: {note: id → vec, prompt: id → vec}. */
export async function embedCorpus(corpus, embed) {
  const nv = await embed(corpus.notes.map((n) => n.text));
  const pv = await embed(corpus.prompts.map((p) => p.prompt));
  return { note: new Map(corpus.notes.map((n, i) => [n.id, nv[i]])), prompt: new Map(corpus.prompts.map((p, i) => [p.id, pv[i]])) };
}

/** The ids hybrid recall would deliver for each prompt (project-scoped). */
export function hybridPromptIds(corpus, vecs, { opts = SEMANTIC, now } = {}) {
  const byProject = new Map();
  for (const n of corpus.notes) {
    if (!byProject.has(n.project)) byProject.set(n.project, []);
    byProject.get(n.project).push(asNote(n));
  }
  return corpus.prompts.map((p) => {
    const rows = selectPromptHybrid(byProject.get(p.project) ?? [], p.prompt, { own: ownWords(p.prompt), opts, promptVec: vecs.prompt.get(p.id), noteVec: (n) => vecs.note.get(n.id) });
    const block = renderPrompt({ notes: rows.map((r) => r.note), product: "p", now });
    return { ids: block ? block.ids : [], prompt: p };
  });
}

/** The embedder from an opted-in state root (null when not set up). */
export const corpusEmbedder = (root) => loadEmbedder(root);
