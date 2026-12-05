#!/usr/bin/env node
// Spike S-ANCHOR (docs/plans/mcp-platform 06, FINAL-PLAN G2.2): how a learning
// is anchored to code, and what re-validating 1,000 anchored notes costs when
// HEAD changes. Builds a throwaway git repo, anchors one note per symbol,
// commits a change set (renames, moves, edits, deletes, line shifts), then
// re-validates every note and checks the verdicts against ground truth.
//
//   node tools/spikes/anchor/s-anchor.mjs [--notes 1000] [--runs 7] [--json out.json]
//
// Only node built-ins and the git CLI. Nothing outside the temp dir is touched.

import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const NOTES = Number(arg("notes", 1000));
const RUNS = Number(arg("runs", 7));
const JSON_OUT = arg("json", null);
const PER_FILE = 5;
const FILES = Math.ceil(NOTES / PER_FILE);

const root = fs.mkdtempSync(path.join(os.tmpdir(), "s-anchor-"));
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|AD_|CLAUDE_|CODEX_)/.test(k))),
  HOME: root, USERPROFILE: root, GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "spike", GIT_AUTHOR_EMAIL: "spike@example.invalid",
  GIT_COMMITTER_NAME: "spike", GIT_COMMITTER_EMAIL: "spike@example.invalid",
};
const repo = path.join(root, "repo");
fs.mkdirSync(repo);
const git = (args, input) =>
  execFileSync("git", args, { cwd: repo, env, input, maxBuffer: 256 << 20 }).toString();

// ---------- anchor format: path + symbol + normalised body hash ----------

const SYMBOL_RE =
  /^[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\s*\*?\s*([A-Za-z_$][\w$]*)|class\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>))/;

/** Tree-sitter-free symbol index: declaration regex + brace balance. */
export function indexSymbols(text) {
  const lines = text.split("\n");
  const out = new Map();
  for (let i = 0; i < lines.length; i++) {
    const m = SYMBOL_RE.exec(lines[i]);
    if (!m) continue;
    const name = m[1] || m[2] || m[3];
    let depth = 0, seen = false, end = i;
    for (let j = i; j < lines.length; j++) {
      for (const ch of lines[j]) {
        if (ch === "{") { depth++; seen = true; } else if (ch === "}") depth--;
      }
      end = j;
      if (seen && depth <= 0) break;
      if (!seen && j > i + 2) break; // one-line arrow without braces
    }
    // Hash without the name, so a pure symbol rename still matches by body.
    const body = lines.slice(i, end + 1).join("\n").split(name).join("_");
    out.set(name, { name, lineStart: i + 1, lineEnd: end + 1, bodyHash: hashBody(body) });
    i = end;
  }
  return out;
}

export const hashBody = (s) =>
  crypto.createHash("sha256").update(s.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 16);

// ---------- synthetic repo ----------

const fileName = (f) => `src/mod${Math.floor(f / 20)}/file${f}.mjs`;
const fnSrc = (name, salt) =>
  `export function ${name}(a, b) {\n  const x = a * ${salt} + b;\n  if (x > ${salt}) {\n    return x - 1;\n  }\n  return x;\n}\n`;

const files = new Map(); // path -> [{name, salt}]
let salt = 1;
for (let f = 0; f < FILES; f++) {
  const syms = [];
  for (let k = 0; k < PER_FILE && f * PER_FILE + k < NOTES; k++) syms.push({ name: `fn_${f}_${k}`, salt: salt++ });
  files.set(fileName(f), syms);
}
const render = (syms, header = "") => header + syms.map((s) => fnSrc(s.name, s.salt)).join("\n");
const writeAll = (map, headers = new Map()) => {
  for (const [p, syms] of map) {
    fs.mkdirSync(path.join(repo, path.dirname(p)), { recursive: true });
    fs.writeFileSync(path.join(repo, p), render(syms, headers.get(p) || ""));
  }
};

git(["init", "-q", "-b", "main"]);
writeAll(files);
git(["add", "-A"]);
git(["commit", "-q", "-m", "base"]);
const oldHead = git(["rev-parse", "HEAD"]).trim();

// Anchor one note per symbol at oldHead.
const notes = [];
for (const [p, syms] of files) {
  const idx = indexSymbols(fs.readFileSync(path.join(repo, p), "utf8"));
  const blob = git(["rev-parse", `${oldHead}:${p}`]).trim();
  for (const s of syms) {
    const a = idx.get(s.name);
    notes.push({ id: notes.length + 1, path: p, symbol: s.name, bodyHash: a.bodyHash,
      lineStart: a.lineStart, lineEnd: a.lineEnd, blob, commit: oldHead });
  }
}

// ---------- change set with ground truth ----------
// truth[symbol] = expected status after re-validation.
const truth = new Map(notes.map((n) => [n.symbol, "valid"]));
const paths = [...files.keys()];
// Deterministic shuffle (seeded LCG) so every run sees the same change set.
const order = (() => {
  const a = [...paths]; let seed = 42;
  for (let i = a.length - 1; i > 0; i--) { seed = (seed * 1103515245 + 12345) % 2 ** 31; const j = seed % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
})();
const touched = new Set();
const take = () => { const p = order.shift(); touched.add(p); return p; };
const next = new Map([...files].map(([p, s]) => [p, s.map((x) => ({ ...x }))]));
const headers = new Map();
const counts = { rename: 0, renameEdit: 0, move: 0, edit: 0, deleteSym: 0, deleteFile: 0, shift: 0 };

for (let i = 0; i < 20; i++) { // pure file renames (dir move)
  const p = take(); const np = p.replace("src/", "lib/");
  next.set(np, next.get(p)); next.delete(p); touched.add(np);
  for (const s of next.get(np)) truth.set(s.name, "relocated");
  counts.rename++;
}
for (let i = 0; i < 10; i++) { // rename + edit one body in it
  const p = take(); const np = p.replace(".mjs", "_v2.mjs");
  const syms = next.get(p); next.set(np, syms); next.delete(p); touched.add(np);
  for (const s of syms) truth.set(s.name, "relocated");
  syms[0].salt += 100000; truth.set(syms[0].name, "changed");
  counts.renameEdit++;
}
for (let i = 0; i < 15; i++) { // move one symbol to another file
  const from = take(), to = take();
  const s = next.get(from).shift(); next.get(to).push(s);
  truth.set(s.name, "relocated"); counts.move++;
}
for (let i = 0; i < 30; i++) { // edit one body
  const p = take(); const s = next.get(p)[1]; s.salt += 100000;
  truth.set(s.name, "changed"); counts.edit++;
}
for (let i = 0; i < 10; i++) { // delete one symbol
  const p = take(); const s = next.get(p).pop();
  truth.set(s.name, "detached"); counts.deleteSym++;
}
for (let i = 0; i < 5; i++) { // delete whole file
  const p = take(); for (const s of next.get(p)) truth.set(s.name, "detached");
  next.delete(p); counts.deleteFile++;
}
for (let i = 0; i < 5; i++) { // rename a symbol, body unchanged
  const p = take(); const s = next.get(p)[2]; truth.set(s.name, "relocated");
  s.name = `${s.name}_renamed`; counts.symbolRename = (counts.symbolRename || 0) + 1;
}
for (let i = 0; i < 40; i++) { // insert a header: lines shift, bodies same
  const p = take(); headers.set(p, "// header added\n// second line\n\n");
  for (const s of next.get(p)) truth.set(s.name, "valid"); counts.shift++;
}

for (const p of files.keys()) if (!next.has(p)) fs.rmSync(path.join(repo, p));
writeAll(next, headers);
git(["add", "-A"]);
git(["commit", "-q", "-m", "change set"]);
const newHead = git(["rev-parse", "HEAD"]).trim();

// ---------- re-validation ----------

/** Read many blobs in one `git cat-file --batch` process. */
function catBatch(specs) {
  if (!specs.length) return new Map();
  const r = spawnSync("git", ["cat-file", "--batch"], { cwd: repo, env, input: specs.join("\n") + "\n", maxBuffer: 256 << 20 });
  const buf = r.stdout; const out = new Map(); let off = 0;
  for (const spec of specs) {
    const nl = buf.indexOf(10, off); const head = buf.slice(off, nl).toString(); off = nl + 1;
    if (head.endsWith(" missing")) continue;
    const size = Number(head.split(" ")[2]);
    out.set(spec, buf.slice(off, off + size).toString()); off += size + 1;
  }
  return out;
}

/**
 * Incremental re-validation: one rename-aware diff, then only the changed
 * files are read and re-indexed. Unchanged paths are valid without a read.
 * Statuses: valid (same path and body; lines may shift) | relocated (new path or name, same body) |
 *           changed (symbol found, body differs) | detached (gone).
 */
function revalidate(notes, from, to) {
  const diff = git(["diff", "--name-status", "-M", "-z", "-l0", from, to])
    .split("\0").filter(Boolean);
  const renamed = new Map(), modified = new Set(), deleted = new Set(), added = new Set();
  for (let i = 0; i < diff.length;) {
    const st = diff[i++];
    if (st[0] === "R") { const a = diff[i++], b = diff[i++]; renamed.set(a, b); added.add(b); }
    else { const p = diff[i++]; if (st === "M") modified.add(p); else if (st === "D") deleted.add(p); else if (st === "A") added.add(p); }
  }
  const changedNew = [...new Set([...modified, ...added])];
  const blobs = catBatch(changedNew.map((p) => `${to}:${p}`));
  const idx = new Map(); const byName = new Map(); const byHash = new Map();
  for (const p of changedNew) {
    const ix = indexSymbols(blobs.get(`${to}:${p}`) || ""); idx.set(p, ix);
    for (const s of ix.values()) { byName.set(s.name, { p, s }); byHash.set(s.bodyHash, { p, s }); }
  }
  const res = [];
  for (const n of notes) {
    if (!modified.has(n.path) && !renamed.has(n.path) && !deleted.has(n.path)) { res.push({ n, status: "valid" }); continue; }
    const p = renamed.get(n.path) || n.path;
    const hit = idx.get(p)?.get(n.symbol);
    if (hit) {
      const status = hit.bodyHash !== n.bodyHash ? "changed" : p !== n.path ? "relocated" : "valid";
      res.push({ n, status, at: { path: p, lineStart: hit.lineStart, lineEnd: hit.lineEnd } }); continue;
    }
    const moved = byName.get(n.symbol) || byHash.get(n.bodyHash);
    if (moved) {
      const status = moved.s.bodyHash === n.bodyHash ? "relocated" : "changed";
      res.push({ n, status, at: { path: moved.p, lineStart: moved.s.lineStart } }); continue;
    }
    res.push({ n, status: "detached" });
  }
  return res;
}

/** Fallback when the old HEAD is unknown: read and re-index every anchored file. */
function revalidateFull(notes, to) {
  const tree = git(["ls-tree", "-r", "-z", "--name-only", to]).split("\0").filter(Boolean);
  const blobs = catBatch(tree.map((p) => `${to}:${p}`));
  const byName = new Map();
  for (const p of tree) for (const s of indexSymbols(blobs.get(`${to}:${p}`)).values()) byName.set(s.name, { p, s });
  return notes.map((n) => {
    const h = byName.get(n.symbol);
    if (!h) return { n, status: "detached" };
    return { n, status: h.s.bodyHash !== n.bodyHash ? "changed" : h.p !== n.path ? "relocated" : "valid" };
  });
}

const score = (res) => {
  let ok = 0; const wrong = [];
  for (const r of res) (truth.get(r.n.symbol) === r.status ? ok++ : wrong.push(`${r.n.symbol}: want ${truth.get(r.n.symbol)} got ${r.status}`));
  const tally = {}; for (const r of res) tally[r.status] = (tally[r.status] || 0) + 1;
  return { ok, total: res.length, tally, wrong: wrong.slice(0, 10) };
};
const time = (fn) => {
  const ms = []; let last;
  for (let i = 0; i < RUNS; i++) { const t = process.hrtime.bigint(); last = fn(); ms.push(Number(process.hrtime.bigint() - t) / 1e6); }
  ms.sort((a, b) => a - b);
  return { last, p50: ms[Math.floor(ms.length / 2)], max: ms.at(-1), all: ms.map((x) => +x.toFixed(1)) };
};

const inc = time(() => revalidate(notes, oldHead, newHead));
const full = time(() => revalidateFull(notes, newHead));
const noop = time(() => revalidate(notes, newHead, newHead));
const result = {
  notes: notes.length, files: FILES, changes: counts,
  incremental: { p50_ms: +inc.p50.toFixed(1), max_ms: +inc.max.toFixed(1), runs: inc.all, ...score(inc.last) },
  fullScan: { p50_ms: +full.p50.toFixed(1), max_ms: +full.max.toFixed(1), runs: full.all, ...score(full.last) },
  noChange: { p50_ms: +noop.p50.toFixed(1) },
  budget_ms: 500, platform: `${process.platform} node ${process.version}`,
};
console.log(JSON.stringify(result, null, 2));
if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify(result, null, 2));
fs.rmSync(root, { recursive: true, force: true });
