// Decision D5: optional semantic recall. The embedding library is not a dependency, so
// these tests use a deterministic double for vectors; the real model's numbers are in
// bench/recall-semantic (an opt-in run).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ad-d5-sem-"));
const AD = path.join(ROOT, "ad-root");
process.env.HOME = ROOT;
process.env.USERPROFILE = ROOT;
process.env.AD_ROOT = AD;
for (const k of ["AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) delete process.env[k];
after(async () => {
  (await import("../src/memory/episodic.mjs")).closeDb();
  fs.rmSync(ROOT, { recursive: true, force: true });
});

const S = await import("../src/memory/recall-semantic.mjs");
const { semanticRows } = await import("../src/memory/recall-semantic-hook.mjs");
const { memoryVerbMain } = await import("../src/memory/memory-cli.mjs");
const { testReviewToken } = await import("../testkit/memory-trust.mjs");
const { getSetting } = await import("../src/memory/l5-tables.mjs");
const ep = await import("../src/memory/episodic.mjs");

// A unit vector along axis i of 4, mixed with axis j by w: a cosine we control.
const vec = (i, j = i, w = 0) => {
  const v = new Float32Array(4);
  v[i] += Math.sqrt(1 - w * w);
  v[j] += w;
  return v;
};
const note = (id, text) => ({ id, text, created: "2026-10-01", status: "active" });
const NOTES = [
  note("a", "Raise client_max_body_size in the nginx config for big uploads; the 413 comes from nginx."),
  note("b", "Run database migrations with npm run db:migrate and never edit a shipped migration."),
  note("c", "Restart the worker queue when thumbnails stay grey."),
];

test("a note lexical misses comes in when its meaning is close and clearly ahead", () => {
  const vecs = { a: vec(0), b: vec(1), c: vec(2) };
  const rows = S.selectPromptHybrid(NOTES, "users say large photos fail with an odd error page", { promptVec: vec(0, 3, 0.3), noteVec: (n) => vecs[n.id] });
  assert.deepEqual(rows.map((r) => r.note.id), ["a"]);
});

test("nothing comes in below the add cosine or without the margin", () => {
  const prompt = "users say large photos fail with an odd error page";
  const weak = S.selectPromptHybrid(NOTES, prompt, { promptVec: vec(0, 3, 0.9), noteVec: (n) => ({ a: vec(0), b: vec(1), c: vec(2) })[n.id] });
  assert.deepEqual(weak, [], "cosine about 0.44 is under 0.5");
  const close = { a: vec(0), b: vec(0, 1, 0.3), c: vec(2) };
  assert.deepEqual(S.selectPromptHybrid(NOTES, prompt, { promptVec: vec(0), noteVec: (n) => close[n.id] }), [], "two near-equal candidates: no pick");
});

test("lexical picks stay and at most one note is added", () => {
  const vecs = { a: vec(0), b: vec(1), c: vec(2) };
  const rows = S.selectPromptHybrid(NOTES, "how do I run database migrations", { promptVec: vec(0), noteVec: (n) => vecs[n.id] });
  assert.equal(rows[0].note.id, "b", "the lexical pick first");
  assert.equal(rows.length, 2);
  assert.ok(rows.length <= S.SEMANTIC.max);
});

test("a prompt with no words of its own gets nothing", () => {
  assert.deepEqual(S.selectPromptHybrid(NOTES, "ok thanks", { promptVec: vec(0), noteVec: (n) => ({ a: vec(0), b: vec(1), c: vec(2) })[n.id] }), []);
});

test("a slow embedder falls back to lexical after the time limit", async () => {
  const slow = async () => async () => new Promise(() => {});
  assert.equal(await S.semanticPick(path.join(ROOT, "slow"), NOTES, "big uploads fail", { embedder: slow, timeoutMs: 50 }), null);
});

test("no prompt vector, no notes: nothing", () => {
  assert.deepEqual(S.selectPromptHybrid(NOTES, "anything at all", { promptVec: null, noteVec: () => null }), []);
  assert.deepEqual(S.selectPromptHybrid([], "anything at all", { promptVec: vec(0), noteVec: () => null }), []);
});

test("note vectors are computed once and cached by text", async () => {
  let calls = 0;
  const embed = async (texts) => {
    calls += texts.length;
    return texts.map((_, i) => vec(i % 4));
  };
  const root = path.join(ROOT, "cache-root");
  const a = await S.noteVectors(root, embed, NOTES);
  assert.equal(calls, 3);
  const b = await S.noteVectors(root, embed, NOTES);
  assert.equal(calls, 3, "second call reads the cache");
  assert.deepEqual([...b(NOTES[1])], [...a(NOTES[1])]);
});

test("without setup there is no embedder, and the hook falls back to lexical", async () => {
  const root = path.join(ROOT, "empty-root");
  assert.equal(S.modelPresent(root), false);
  assert.equal(await S.loadEmbedder(root), null);
  assert.equal(await S.semanticPick(root, NOTES, "big uploads fail"), null);
});

test("the hook uses semantic rows only when the user turned it on", async () => {
  const handle = await ep.db();
  let picked = 0;
  const pick = async () => {
    picked++;
    return [{ note: NOTES[0], score: 0, cos: 0.9 }];
  };
  assert.equal(await semanticRows(handle, NOTES, "big uploads fail", { root: AD, pick }), null, "off by default");
  assert.equal(picked, 0);
  const lines = [];
  const run = (args, token) => memoryVerbMain("config", args, { out: (l) => lines.push(l), cwd: ROOT, handle, token: async () => (token ? { token } : { refused: "not your own terminal" }) });
  assert.equal(await run(["semantic", "on"], null), 2, "on needs the token");
  assert.equal(getSetting(handle, "recall_semantic"), null);
  assert.equal(await run(["semantic", "on"], testReviewToken()), 0);
  assert.match(lines.at(-1), /Semantic recall is on \(not set up/);
  const rows = await semanticRows(handle, NOTES, "big uploads fail", { root: AD, pick });
  assert.equal(rows[0].note.id, "a");
  assert.equal(await run(["semantic", "off"], null), 0, "off needs no token");
  assert.equal(await semanticRows(handle, NOTES, "big uploads fail", { root: AD, pick }), null);
  assert.equal(await run(["semantic", "bogus"], null), 1);
  assert.equal(await run(["semantic", "setup"], null), 2, "setup needs the token");
});

test("the embedding library is not a dependency of the package", () => {
  const pkg = JSON.parse(fs.readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"));
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"]) assert.equal(pkg[field]?.[S.SEMANTIC_LIBRARY], undefined, field);
});
