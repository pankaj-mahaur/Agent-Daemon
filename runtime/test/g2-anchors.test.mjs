// G2.2: code-anchored memory. A learning that names code gets an anchor (path + symbol
// + name-masked body hash); after HEAD moves one rename-aware diff and one cat-file batch
// re-check every anchor. Scenario fixtures for each verdict (the spike's untested cases
// included), the full-scan fallback, recall and review flags, and the 1,000-note budget.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = mkdtempSync(path.join(tmpdir(), "ad-anchors-"));
process.env.HOME = ROOT;
process.env.USERPROFILE = ROOT;
for (const k of ["AD_ROOT", "AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR"]) delete process.env[k];

const { open, SCHEMA_VERSION } = await import("../src/memory/sqlite.mjs");
const { runAnchors } = await import("../src/memory/anchors/job.mjs");
const { gitRunner } = await import("../src/memory/anchors/git.mjs");
const { codeRefs } = await import("../src/memory/anchors/refs.mjs");
const { indexSymbols } = await import("../src/memory/anchors/symbols.mjs");
const { anchorFlags } = await import("../src/memory/anchors/tables.mjs");
const { trustedGit } = await import("../src/memory/git-tracked.mjs");
const { recallRows } = await import("../src/memory/recall.mjs");
const { noteLine } = await import("../src/memory/recall-render.mjs");
const { checklistRows } = await import("../src/memory/checklist-rows.mjs");
const { plan } = await import("../src/memory/checklist.mjs");
const { applyPlan } = await import("../src/memory/checklist-apply.mjs");
const { testReviewToken } = await import("../testkit/memory-trust.mjs");
const { TABLES } = await import("../src/memory/tables.mjs");

const GIT = trustedGit() ?? "git";
const SLUG = "-work-anchors";
const PID = "prj_anch0000000000000000";
const KEYS = [SLUG, PID];
const opened = [];
after(() => {
  for (const h of opened) {
    try {
      h.close();
    } catch {
      // closed
    }
  }
  rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

let n = 0;
async function fixture(files) {
  const dir = path.join(ROOT, `case-${++n}`);
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const git = (...args) => execFileSync(GIT, ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-C", repo, ...args], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } }).toString();
  git("init", "-q", "-b", "main");
  const write = (map) => {
    for (const [p, body] of Object.entries(map)) {
      const f = path.join(repo, p);
      if (body === null) {
        rmSync(f, { force: true });
        continue;
      }
      mkdirSync(path.dirname(f), { recursive: true });
      writeFileSync(f, body);
    }
  };
  const commit = (map, msg = "c") => {
    if (map) write(map);
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", msg);
  };
  const mv = (a, b) => {
    mkdirSync(path.dirname(path.join(repo, b)), { recursive: true });
    git("mv", a, b);
  };
  commit(files, "base");
  const h = await open({ dbPath: path.join(dir, "episodic.db") });
  opened.push(h);
  const note = (text, status = "active") =>
    Number(h.run("INSERT INTO learnings (project_slug, project_id, category, text, confidence, status, content_hash, origin, provenance, accepted_by, accepted_at) VALUES (?, ?, 'correction', ?, 0.8, ?, ?, 'user', 'user-cli', 'review', ?)", [SLUG, PID, text, status, `h-${n}-${text}`, new Date().toISOString()]).lastInsertRowid);
  const run = gitRunner(repo, { git: GIT });
  const pass = () => runAnchors(h, { root: repo, keys: KEYS, run });
  const anchors = (id) => h.all("SELECT * FROM learning_anchors WHERE learning_id = ? ORDER BY id", [id]);
  return { h, repo, git, mv, commit, note, pass, anchors, run };
}

const fn = (name, k) => `export function ${name}(a) {\n  const x = a * ${k};\n  return x + 1;\n}\n`;

test("schema v9: the anchor tables exist, are registered, never exported; deleting a note drops its anchors", async () => {
  assert.equal(SCHEMA_VERSION, 9);
  const f = await fixture({ "src/a.mjs": fn("alpha", 1) });
  assert.equal(f.h.get("SELECT COUNT(*) AS n FROM schema_version WHERE version = 9").n, 1);
  for (const t of ["learning_anchors", "anchor_heads"]) assert.equal(TABLES.find((x) => x.name === t)?.export, "exclude", t);
  const id = f.note("In src/a.mjs `alpha` must stay pure.");
  f.pass();
  assert.equal(f.anchors(id).length, 1);
  f.h.run("DELETE FROM learnings WHERE id = ?", [id]);
  assert.equal(f.h.get("SELECT COUNT(*) AS n FROM learning_anchors").n, 0);
});

test("refs: paths with a code extension and the symbols named beside them", () => {
  assert.deepEqual(codeRefs("Keep `rankResults` in src/memory/recall.mjs pure; see ./lib/x.ts#build and helper()."), {
    paths: ["src/memory/recall.mjs", "lib/x.ts"],
    symbols: ["build", "rankResults", "helper"],
  });
  assert.deepEqual(codeRefs("No code here, just `prose`."), { paths: [], symbols: [] });
  assert.deepEqual(codeRefs("never ../etc/x.js or /abs/y.js").paths, []);
});

test("symbols: JS, Python, Go; a pure rename keeps the body hash", () => {
  const js = indexSymbols(`${fn("one", 2)}\nexport const two = (a) => {\n  return a;\n};\nclass Three {\n  m() {}\n}\n`, "x.mjs");
  assert.deepEqual(js.map((s) => s.name), ["one", "two", "Three"]);
  assert.equal(indexSymbols(fn("renamed", 2), "x.mjs")[0].bodyHash, js[0].bodyHash);
  assert.deepEqual(indexSymbols("class A:\n    def render(self):\n        return 1\n\ndef top():\n    pass\n", "v.py").map((s) => s.name), ["A", "render", "top"]);
  assert.deepEqual(indexSymbols("package x\n\nfunc (s *S) Run(a int) {\n}\n\ntype S struct {\n}\n", "x.go").map((s) => s.name), ["Run", "S"]);
});

test("capture: one anchor per named symbol, a file-level anchor when none is named, a bare file name resolves", async () => {
  const f = await fixture({ "src/a.mjs": fn("alpha", 1) + fn("beta", 2), "src/deep/conf.ts": "export const x = 1;\n" });
  const both = f.note("src/a.mjs: `alpha` and beta() share a cache.");
  const file = f.note("Never edit src/deep/conf.ts by hand.");
  const bare = f.note("In a.mjs the `beta` helper is hot.");
  const none = f.note("Nothing named here; src/missing.mjs does not exist.");
  const r = f.pass();
  assert.equal(r.captured, 4);
  assert.deepEqual(f.anchors(both).map((a) => [a.path, a.symbol, a.status]), [["src/a.mjs", "alpha", "valid"], ["src/a.mjs", "beta", "valid"]]);
  assert.deepEqual(f.anchors(file).map((a) => [a.path, a.symbol]), [["src/deep/conf.ts", null]]);
  assert.deepEqual(f.anchors(bare).map((a) => [a.path, a.symbol]), [["src/a.mjs", "beta"]]);
  assert.equal(f.anchors(none).length, 0);
  // A second pass at the same HEAD reads nothing new and changes nothing.
  assert.deepEqual(f.pass(), { head: r.head, captured: 0, checked: 0, counts: {}, full: false });
});

test("scenario: a note names a file before it is committed → anchored once the file lands (bounded retry)", async () => {
  const f = await fixture({ "src/a.mjs": fn("alpha", 1) });
  const early = f.note("src/later.mjs: `gamma` must stay pure.");
  const old = f.note("src/later.mjs is the old home.");
  f.h.run("UPDATE learnings SET created_at = ? WHERE id = ?", [new Date(Date.now() - 40 * 86_400_000).toISOString(), old]);
  assert.equal(f.pass().captured, 0);
  // Same HEAD: no retry.
  assert.equal(f.pass().captured, 0);
  f.commit({ "src/later.mjs": fn("gamma", 3) });
  const r = f.pass();
  assert.equal(r.captured, 1);
  assert.deepEqual(f.anchors(early).map((a) => [a.path, a.symbol, a.status]), [["src/later.mjs", "gamma", "valid"]]);
  // Outside the retry window: never retried.
  assert.equal(f.anchors(old).length, 0);
  // Anchored now: the next HEAD only re-checks it.
  f.commit({ "src/other.mjs": "export const y = 2;\n" });
  assert.equal(f.pass().captured, 0);
  assert.equal(f.anchors(early).length, 1);
});

/** One scenario: base files, the note, the change; → the anchor after the pass. */
async function scenario(base, text, change, { gitOps } = {}) {
  const f = await fixture(base);
  const id = f.note(text);
  f.pass();
  if (gitOps) gitOps(f);
  f.commit(change);
  const r = f.pass();
  return { ...f, id, r, a: f.anchors(id) };
}

test("scenario: file rename → relocated, the anchor follows", async () => {
  const s = await scenario({ "src/a.mjs": fn("alpha", 1) + fn("beta", 2) }, "src/a.mjs `alpha`", null, { gitOps: (f) => f.mv("src/a.mjs", "lib/b.mjs") });
  assert.deepEqual(s.a.map((a) => [a.status, a.path, a.symbol]), [["relocated", "lib/b.mjs", "alpha"]]);
});

test("scenario: lines shift, body same → valid with the new lines", async () => {
  const s = await scenario({ "src/a.mjs": fn("alpha", 1) }, "src/a.mjs `alpha`", { "src/a.mjs": "// header\n\n" + fn("alpha", 1) });
  assert.deepEqual(s.a.map((a) => [a.status, a.line_start]), [["valid", 3]]);
});

test("scenario: body edit → changed, flagged in recall", async () => {
  const s = await scenario({ "src/a.mjs": fn("alpha", 1) }, "src/a.mjs `alpha` multiplies once", { "src/a.mjs": fn("alpha", 99) });
  assert.equal(s.a[0].status, "changed");
  assert.equal(anchorFlags(s.h, [s.id]).get(s.id), "changed");
  const row = recallRows(s.h, KEYS).find((r) => r.id === s.id);
  assert.equal(row.code, "changed");
  assert.match(noteLine(row), /\[the code it names changed since\]/);
  // Edited back: valid again.
  s.commit({ "src/a.mjs": fn("alpha", 1) });
  s.pass();
  assert.equal(s.anchors(s.id)[0].status, "valid");
});

test("scenario: delete symbol, delete file → detached, still recalled with a flag", async () => {
  const s = await scenario({ "src/a.mjs": fn("alpha", 1) + fn("beta", 2), "src/c.mjs": fn("gamma", 3) }, "src/a.mjs `alpha`; src/c.mjs `gamma`", { "src/a.mjs": fn("beta", 2), "src/c.mjs": null });
  assert.deepEqual(s.a.map((a) => [a.symbol, a.status]), [["alpha", "detached"], ["gamma", "detached"]]);
  const row = recallRows(s.h, KEYS).find((r) => r.id === s.id);
  assert.ok(row, "a detached note is flagged, not dropped");
  assert.match(noteLine(row), /\[the code it names is gone\]/);
});

test("scenario: move to another file → relocated", async () => {
  const s = await scenario({ "src/a.mjs": fn("alpha", 1) + fn("beta", 2), "src/b.mjs": fn("gamma", 3) }, "src/a.mjs `alpha`", { "src/a.mjs": fn("beta", 2), "src/b.mjs": fn("gamma", 3) + fn("alpha", 1) });
  assert.deepEqual(s.a.map((a) => [a.status, a.path]), [["relocated", "src/b.mjs"]]);
});

test("scenario: symbol rename, body same → relocated under the new name", async () => {
  const s = await scenario({ "src/a.mjs": fn("alpha", 1) + fn("beta", 2) }, "src/a.mjs `alpha`", { "src/a.mjs": fn("alphaRenamed", 1) + fn("beta", 2) });
  assert.deepEqual(s.a.map((a) => [a.status, a.symbol]), [["relocated", "alphaRenamed"]]);
});

test("scenario: move + edit → changed at the new path", async () => {
  const s = await scenario({ "src/a.mjs": fn("alpha", 1) + fn("beta", 2), "lib/b.mjs": fn("gamma", 3) }, "src/a.mjs `alpha`", { "src/a.mjs": fn("beta", 2), "lib/b.mjs": fn("gamma", 3) + fn("alpha", 42) });
  assert.deepEqual(s.a.map((a) => [a.status, a.path]), [["changed", "lib/b.mjs"]]);
});

test("scenario: rename + move (new name, new file, same body) → relocated", async () => {
  const s = await scenario({ "src/a.mjs": fn("alpha", 1) + fn("beta", 2), "lib/b.mjs": fn("gamma", 3) }, "src/a.mjs `alpha`", { "src/a.mjs": fn("beta", 2), "lib/b.mjs": fn("gamma", 3) + fn("omega", 1) });
  assert.deepEqual(s.a.map((a) => [a.status, a.path, a.symbol]), [["relocated", "lib/b.mjs", "omega"]]);
});

test("scenario: file rename + edit of the symbol → changed at the new path", async () => {
  const s = await scenario({ "src/a.mjs": fn("alpha", 1) + fn("beta", 2) + fn("delta", 4) }, "src/a.mjs `alpha`", { "src/a.mjs": null, "src/a2.mjs": fn("alpha", 7) + fn("beta", 2) + fn("delta", 4) });
  assert.deepEqual(s.a.map((a) => [a.status, a.path]), [["changed", "src/a2.mjs"]]);
});

test("scenario: duplicate names — each note keeps its own symbol", async () => {
  // Two files with a `render`; a's moves away unchanged while b's is edited.
  const base = { "ui/a/view.mjs": fn("render", 1) + fn("keep", 5), "ui/b/view.mjs": fn("render", 2), "ui/c/other.mjs": fn("misc", 9) };
  const f = await fixture(base);
  const onA = f.note("ui/a/view.mjs `render` caches");
  const onB = f.note("ui/b/view.mjs `render` streams");
  f.pass();
  f.commit({ "ui/a/view.mjs": fn("keep", 5), "ui/b/view.mjs": fn("render", 3), "ui/c/other.mjs": fn("misc", 9) + fn("render", 1) });
  f.pass();
  assert.deepEqual(f.anchors(onA).map((a) => [a.status, a.path]), [["relocated", "ui/c/other.mjs"]]);
  assert.deepEqual(f.anchors(onB).map((a) => [a.status, a.path]), [["changed", "ui/b/view.mjs"]]);
});

test("scenario: duplicate names in one file — the nearest declaration is the anchor's", async () => {
  const py = (k1, k2) => `class A:\n    def render(self):\n        return ${k1}\n\nclass B:\n    def render(self):\n        return ${k2}\n`;
  const s = await scenario({ "pkg/views.py": py(1, 2) }, "pkg/views.py `render` of A", { "pkg/views.py": py(1, 3) });
  assert.deepEqual(s.a.map((a) => [a.symbol, a.status, a.line_start]), [["render", "valid", 2]]);
});

test("file-level anchor: rename → relocated, edit → changed, delete → detached", async () => {
  const f = await fixture({ "cfg/a.ts": "export const a = 1;\n", "cfg/b.ts": "export const b = 1;\n", "cfg/c.ts": "export const c = 1;\n" });
  const [a, b, c] = ["cfg/a.ts", "cfg/b.ts", "cfg/c.ts"].map((p) => f.note(`Don't touch ${p}.`));
  f.pass();
  f.mv("cfg/a.ts", "cfg/a2.ts");
  f.commit({ "cfg/b.ts": "export const b = 2;\n", "cfg/c.ts": null });
  f.pass();
  assert.deepEqual([a, b, c].map((id) => [f.anchors(id)[0].status, f.anchors(id)[0].path]), [["relocated", "cfg/a2.ts"], ["changed", "cfg/b.ts"], ["detached", "cfg/c.ts"]]);
});

test("fallback: a diff base the store lacks → a scan of HEAD's tree gives the same verdicts", async () => {
  const s = await scenario({ "src/a.mjs": fn("alpha", 1) + fn("beta", 2), "src/b.mjs": fn("gamma", 3) }, "src/a.mjs `alpha` and `beta`", null);
  s.commit({ "src/a.mjs": fn("beta", 5), "src/b.mjs": fn("gamma", 3) + fn("alpha", 1) });
  s.h.run("UPDATE learning_anchors SET commit_sha = ?", ["0".repeat(40)]);
  const r = s.pass();
  assert.equal(r.full, true);
  assert.deepEqual(s.anchors(s.id).map((a) => [a.symbol, a.status, a.path]), [["alpha", "relocated", "src/b.mjs"], ["beta", "changed", "src/a.mjs"]]);
});

test("review: a changed note in use is a row; keep re-anchors it on the current code, no forgets it", async () => {
  const s = await scenario({ "src/a.mjs": fn("alpha", 1), "src/b.mjs": fn("beta", 1) }, "src/a.mjs `alpha`", null);
  const other = s.note("src/b.mjs `beta`");
  s.pass();
  s.commit({ "src/a.mjs": fn("alpha", 2), "src/b.mjs": fn("beta", 2) });
  s.pass();
  const rows = checklistRows(s.h, KEYS).filter((r) => r.kind === "code");
  assert.deepEqual(rows.map((r) => [r.ids[0], r.group, r.status]), [[s.id, "code", "the code it names changed since"], [other, "code", "the code it names changed since"]]);
  const choice = { [rows[0].key]: "yes", [rows[1].key]: "no" };
  const p = plan({ rows, choice, edits: {}, units: {} });
  assert.deepEqual(p.reanchor, [s.id]);
  assert.deepEqual(p.forget, [other]);
  const res = await applyPlan(s.h, testReviewToken(), p, { keys: KEYS, memoryFile: [] });
  assert.deepEqual(res.reanchored, [s.id]);
  s.pass();
  assert.deepEqual(s.anchors(s.id).map((a) => a.status), ["valid"], "anchored again on the current body");
  assert.equal(anchorFlags(s.h, [s.id]).size, 0);
});

test("perf: re-checking 1,000 anchored notes after a mixed change set stays within budget", async () => {
  const FILES = 200;
  const PER = 5;
  const salt = (f, k) => f * PER + k + 1;
  const base = {};
  const name = (f) => `src/mod${Math.floor(f / 20)}/file${f}.mjs`;
  for (let f = 0; f < FILES; f++) base[name(f)] = Array.from({ length: PER }, (_, k) => fn(`fn_${f}_${k}`, salt(f, k))).join("\n");
  const f = await fixture(base);
  f.h.transaction(() => {
    for (let i = 0; i < FILES; i++) for (let k = 0; k < PER; k++) f.note(`${name(i)} \`fn_${i}_${k}\` note`);
  });
  assert.equal(f.pass().captured, 1000);
  const snapshot = f.h.all("SELECT * FROM learning_anchors");
  // Change set (the spike's mix): renames, edits, deletes, moves, line shifts.
  const change = {};
  for (let i = 0; i < 20; i++) {
    f.mv(name(i), name(i).replace("src/", "lib/"));
  }
  for (let i = 20; i < 50; i++) change[name(i)] = Array.from({ length: PER }, (_, k) => fn(`fn_${i}_${k}`, k === 1 ? 999999 : salt(i, k))).join("\n");
  for (let i = 50; i < 55; i++) change[name(i)] = null;
  for (let i = 55; i < 95; i++) change[name(i)] = "// header\n\n" + base[name(i)];
  for (let i = 95; i < 105; i++) change[name(i)] = Array.from({ length: PER - 1 }, (_, k) => fn(`fn_${i}_${k}`, salt(i, k))).join("\n");
  f.commit(change);
  const ms = [];
  let last;
  for (let i = 0; i < 3; i++) {
    // Every run starts from the captured anchors (the base commit, nothing checked yet).
    f.h.transaction(() => {
      for (const r of snapshot) f.h.run("UPDATE learning_anchors SET path = ?, symbol = ?, line_start = ?, line_end = ?, blob = ?, commit_sha = ?, status = ? WHERE id = ?", [r.path, r.symbol, r.line_start, r.line_end, r.blob, r.commit_sha, r.status, r.id]);
    });
    const t = process.hrtime.bigint();
    last = f.pass();
    ms.push(Number(process.hrtime.bigint() - t) / 1e6);
  }
  ms.sort((a, b) => a - b);
  const budget = process.env.CI ? 2000 : 500;
  test.diagnostic?.(`anchors: 1,000 notes re-checked in ${ms.map((x) => x.toFixed(1)).join(" / ")} ms (budget ${budget})`);
  console.log(`# anchors perf: ${ms.map((x) => x.toFixed(1)).join(" / ")} ms for ${last.checked} anchors`);
  assert.equal(last.checked, 1000);
  assert.deepEqual(last.counts, { relocated: 100, changed: 30, detached: 35, valid: 835 });
  assert.ok(ms[0] <= budget, `best of 3 ${ms[0].toFixed(1)} ms > ${budget} ms`);
});

test("a git failure is never a verdict: anchors keep their status and base, the next pass retries", async () => {
  const s = await scenario({ "src/a.mjs": fn("alpha", 1) }, "src/a.mjs `alpha`", null);
  const before = s.anchors(s.id)[0];
  s.commit({ "src/a.mjs": fn("alpha", 2) });
  const broken = (args, input) => (args[0] === "cat-file" && args[1] === "--batch" ? null : s.run(args, input));
  runAnchors(s.h, { root: s.repo, keys: KEYS, run: broken });
  const kept = s.anchors(s.id)[0];
  assert.deepEqual([kept.status, kept.commit_sha], [before.status, before.commit_sha]);
  s.pass();
  assert.equal(s.anchors(s.id)[0].status, "changed");
});
