// Optional semantic recall (Phase D, decision D5): local sentence embeddings added to
// prompt-time recall, off by default. Lexical recall stays the base; embeddings may
// veto a weak lexical pick and add at most a few notes lexical missed. Precision is the
// gate: the thresholds below were picked on the dev sets (test/fixtures/recall-dev),
// never on a held-out set.
//
// Nothing here is a dependency of the package. `<pkg> config semantic setup` installs
// the embedding library and downloads the model into <state root>/semantic, on the
// user's explicit request. At query time remote models are switched off: no network.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { resolveCommand, resolvedArgv } from "../safe-spawn.mjs";
import { indexNotes, scoreNotes, promptQuery, promptScore, supersededNotes, PROMPT } from "./recall-rank.mjs";

export const SEMANTIC_LIBRARY = "@huggingface/transformers";
export const SEMANTIC_LIBRARY_VERSION = "4.3.2";
export const SEMANTIC_MODEL = "Xenova/all-MiniLM-L6-v2";

/**
 * The hybrid rule (dev-picked, see docs/memory/recall.md "Semantic recall"):
 *   veto   a lexical pick whose cosine to the prompt is below this is dropped;
 *   add    a note lexical left out comes in when its cosine is at least this ...
 *   floor  ... and its lexical score is at least this (0: no shared word needed) ...
 *   margin ... and it beats the next-best note's cosine by this much;
 *   extra  at most this many notes come in that way; max caps the total as before.
 */
export const SEMANTIC = Object.freeze({ veto: -1, add: 0.5, floor: 0, margin: 0.1, extra: 1, max: PROMPT.max });

export const cosine = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

/**
 * Prompt-time recall with embeddings. Pure: the caller passes the vectors
 * (normalised, so the dot product is the cosine).
 * @param {object[]} notes
 * @param {string} prompt
 * @param {{ own?: Set<string>|null, opts?: object, lex?: object, promptVec: ArrayLike<number>, noteVec: (note) => ArrayLike<number>|null }} o
 * @returns {{note, score, shared, cos}[]}
 */
export function selectPromptHybrid(notes, prompt, { own = null, opts = SEMANTIC, lex = PROMPT, promptVec, noteVec } = {}) {
  if (!notes.length || !promptVec) return [];
  const q = promptQuery(prompt, { own });
  // A prompt with no words of its own ("ok thanks") gets nothing, as in lexical recall.
  if (!q.size) return [];
  const ix = indexNotes(notes);
  const lexScore = new Map(q.size ? scoreNotes(ix, q).map((r) => [r.note.id, r]) : []);
  const rows = notes.map((note) => {
    const v = noteVec(note);
    const r = lexScore.get(note.id);
    return { note, score: r ? promptScore(r, lex) : 0, shared: r?.shared ?? [], cos: v ? cosine(promptVec, v) : -1 };
  });
  const kept = rows.filter((r) => r.score >= lex.threshold && r.cos >= opts.veto).sort((a, b) => b.score - a.score);
  const byCos = rows.filter((r) => r.score < lex.threshold).sort((a, b) => b.cos - a.cos);
  const added = [];
  for (let i = 0; i < byCos.length && added.length < opts.extra; i++) {
    const r = byCos[i];
    const next = byCos[i + 1]?.cos ?? -1;
    if (r.cos < opts.add || r.score < opts.floor || r.cos - next < opts.margin) break;
    added.push(r);
  }
  const top = [...kept, ...added].slice(0, opts.max);
  const ids = new Set(top.map((r) => r.note.id));
  const gone = supersededNotes(ix, { only: ids, by: ids });
  return top.filter((r) => !gone.has(r.note.id));
}

// ---- the optional embedder -------------------------------------------------------

/** Where setup puts the library, the model and the vector cache. */
export const semanticDir = (root) => path.join(root, "semantic");

/** The opt-in, kept in the store: "on" only when the user turned it on. */
export function semanticEnabled(handle, getSetting) {
  try {
    return getSetting(handle, "recall_semantic") === "on";
  } catch {
    return false;
  }
}

/** Is the library installed where setup puts it (or anywhere Node resolves it from here)? */
export function resolveLibrary(root) {
  for (const base of [path.join(semanticDir(root), "package.json"), import.meta.url]) {
    try {
      return createRequire(base).resolve(SEMANTIC_LIBRARY);
    } catch {
      // next
    }
  }
  return null;
}

const modelDir = (root) => path.join(semanticDir(root), "models");
export const modelPresent = (root) => fs.existsSync(path.join(modelDir(root), ...SEMANTIC_MODEL.split("/")));

/**
 * An embed(texts) → Float32Array[] function, or null when the library or the model is
 * missing. allowRemote is true only inside setup: queries never touch the network.
 */
export async function loadEmbedder(root, { allowRemote = false } = {}) {
  const lib = resolveLibrary(root);
  if (!lib || (!allowRemote && !modelPresent(root))) return null;
  try {
    const T = await import(pathToFileURL(lib).href);
    T.env.allowRemoteModels = allowRemote;
    T.env.allowLocalModels = true;
    T.env.localModelPath = modelDir(root);
    T.env.cacheDir = modelDir(root);
    const extract = await T.pipeline("feature-extraction", SEMANTIC_MODEL, { dtype: "q8" });
    return async (texts) => {
      if (!texts.length) return [];
      const out = await extract(texts, { pooling: "mean", normalize: true });
      const [n, d] = out.dims;
      return Array.from({ length: n }, (_, i) => Float32Array.from(out.data.subarray(i * d, (i + 1) * d)));
    };
  } catch {
    return null;
  }
}

const key = (text) => createHash("sha256").update(`${SEMANTIC_MODEL}\n${text}`).digest("hex").slice(0, 32);

/**
 * Vectors for notes, from a file cache keyed by text hash (a note's vector is computed
 * once). Best-effort: a damaged cache is rebuilt.
 */
export async function noteVectors(root, embed, notes, { batch = 64 } = {}) {
  const file = path.join(semanticDir(root), "vectors.json");
  let cache = {};
  try {
    cache = JSON.parse(fs.readFileSync(file, "utf8")) ?? {};
  } catch {
    cache = {};
  }
  // At most `batch` new vectors per call: a cold cache fills over a few prompts.
  const missing = [...new Set(notes.map((n) => n.text).filter((t) => !cache[key(t)]))].slice(0, batch);
  if (missing.length) {
    const vecs = await embed(missing);
    missing.forEach((t, i) => (cache[key(t)] = Buffer.from(vecs[i].buffer, vecs[i].byteOffset, vecs[i].byteLength).toString("base64")));
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cache));
      fs.renameSync(tmp, file);
    } catch {
      // cache only
    }
  }
  const decode = (b64) => {
    const buf = Buffer.from(b64, "base64");
    return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  };
  const byId = new Map(notes.map((n) => [n.id, cache[key(n.text)] ? decode(cache[key(n.text)]) : null]));
  return (note) => byId.get(note.id) ?? null;
}

/**
 * Prompt recall with embeddings when they are on and ready, else null (the caller
 * falls back to lexical). Never throws.
 */
export async function semanticPick(root, notes, prompt, { own = null, max = SEMANTIC.max, embedder = loadEmbedder, timeoutMs = 3000 } = {}) {
  let timer;
  const work = (async () => {
    const embed = await embedder(root);
    if (!embed) return null;
    const [promptVec] = await embed([prompt]);
    const noteVec = await noteVectors(root, embed, notes);
    return selectPromptHybrid(notes, prompt, { own, opts: { ...SEMANTIC, max }, promptVec, noteVec });
  })();
  try {
    // Past the time limit the prompt gets lexical recall (the work may still fill the cache).
    return await Promise.race([work, new Promise((r) => (timer = setTimeout(() => r(null), timeoutMs)))]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    work.catch(() => {});
  }
}

/**
 * Setup (the user's explicit opt-in): install the pinned library into
 * <root>/semantic and download the model once. → {ok, step, detail}
 */
export async function setupSemantic(root, { spawn, npm = resolveCommand("npm") } = {}) {
  const dir = semanticDir(root);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, "package.json"))) fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "semantic-recall", private: true }) + "\n");
  if (!resolveLibrary(root)) {
    // No shell: on Windows npm.cmd resolves to its npm-cli.js and runs under node (safe-spawn.mjs).
    if (!npm?.cmd) return { ok: false, step: "install", detail: "npm isn't on PATH" };
    const r = spawn(...resolvedArgv(npm, ["install", "--prefix", dir, "--no-audit", "--no-fund", `${SEMANTIC_LIBRARY}@${SEMANTIC_LIBRARY_VERSION}`]), { stdio: "inherit", shell: false, windowsHide: true });
    if (r.status !== 0) return { ok: false, step: "install", detail: `npm exited ${r.status}` };
  }
  const embed = await loadEmbedder(root, { allowRemote: true });
  if (!embed) return { ok: false, step: "model", detail: "the model could not be downloaded or loaded" };
  try {
    await embed(["warm up"]);
  } catch (e) {
    return { ok: false, step: "model", detail: String(e?.message ?? e) };
  }
  return { ok: modelPresent(root), step: "done", detail: modelDir(root) };
}
