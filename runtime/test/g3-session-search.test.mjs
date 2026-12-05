// G3.2: opt-in session search. Off by default; on needs the user's terminal; snippets are
// redacted; search stays in the project; 90-day retention; delete wipes the text from the file.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = mkdtempSync(path.join(tmpdir(), "ad-session-search-"));
process.env.HOME = ROOT;
process.env.USERPROFILE = ROOT;
for (const k of ["AD_ROOT", "AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR"]) delete process.env[k];

const { open, SCHEMA_VERSION } = await import("../src/memory/sqlite.mjs");
const S = await import("../src/memory/session-search.mjs");
const { sessionsMain } = await import("../src/memory/session-search-cli.mjs");
const { testReviewToken } = await import("../testkit/memory-trust.mjs");

let n = 0;
const dbFile = () => path.join(ROOT, `m${n++}.db`);
const store = (p = dbFile()) => open({ dbPath: p });
after(() => rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const NOW = new Date("2027-03-01T12:00:00Z");
const HOME = "/home/alice";
const day = (d) => NOW.getTime() - d * 86_400_000;
const fakeList = () => ({ root: "/w/app", claude: { files: [{ host: "claude", path: "a.jsonl", mtimeMs: NOW.getTime() }] }, codex: { files: [] } });
const reader = (prompts) => () => ({ prompts, stats: {} });
const P = (id, text, d = 1, extra = {}) => ({ host: "claude", id, ts: day(d), text, session: "sess-1", ...extra });

async function on(h) {
  S.setSessionSearch(h, "on", { now: NOW });
  return h;
}

test("schema v8 (after v7 session_extras): tables exist, version recorded once, re-running is a no-op", async () => {
  assert.equal(SCHEMA_VERSION, 9);
  const h = await store();
  for (const t of ["session_snippets", "session_snippets_fts"]) assert.ok(h.get("SELECT 1 AS x FROM sqlite_schema WHERE name = ?", [t]), t);
  S.migrateSessionSearch(h.raw);
  assert.equal(h.get("SELECT COUNT(*) AS n FROM schema_version WHERE version = 8").n, 1);
  h.close();
});

test("opt-in: off by default, index and search do nothing; on needs the user's terminal", async () => {
  const h = await store();
  assert.equal(S.sessionSearchEnabled(h), false);
  assert.equal(await S.indexSessions(h, { projectId: "p1", cwd: "/w/app", list: fakeList, read: reader([P("cc:1", "deploy the billing worker")]) }), null);
  assert.equal(h.get("SELECT COUNT(*) AS n FROM session_snippets").n, 0);
  const lines = [];
  const refused = await sessionsMain(["on"], { handle: h, out: (l) => lines.push(l), token: async () => ({ refused: "not a terminal" }), list: fakeList, read: reader([]) });
  assert.equal(refused, 2);
  assert.equal(S.sessionSearchEnabled(h), false);
  assert.equal(await sessionsMain(["on"], { handle: h, out: (l) => lines.push(l), token: async () => ({ token: testReviewToken() }), list: fakeList, read: reader([]), now: NOW }), 0);
  assert.equal(S.sessionSearchEnabled(h), true);
  h.run("UPDATE memory_settings SET value = 'yes' WHERE key = ?", [S.SESSION_SEARCH_SETTING]);
  assert.equal(S.sessionSearchEnabled(h), false, "a damaged setting reads as off");
  h.close();
});

test("redaction: secrets masked, home as ~, a prompt still secret-looking is left out", async () => {
  const h = await on(await store());
  const key = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
  const r = await S.indexSessions(h, {
    projectId: "p1", cwd: "/w/app", home: HOME, now: NOW, list: fakeList,
    read: reader([P("cc:1", `use ${key} to push from ${HOME}/code/app`), P("cc:2", "plain words about refunds")])
  });
  assert.equal(r.added, 2);
  const all = h.all("SELECT snippet FROM session_snippets").map((x) => x.snippet).join("\n");
  assert.ok(!all.includes(key), "token masked");
  assert.ok(!all.includes(HOME), "home masked");
  assert.match(all, /~\/code\/app/);
  assert.match(all, /\[redacted:/);
  h.close();
});

test("scoping: a search stays in its project unless --all-projects", async () => {
  const h = await on(await store());
  await S.indexSessions(h, { projectId: "p1", cwd: "/w/a", now: NOW, list: fakeList, read: reader([P("cc:a", "refund webhook retries")]) });
  await S.indexSessions(h, { projectId: "p2", cwd: "/w/b", now: NOW, list: fakeList, read: reader([P("cc:b", "refund ledger export")]) });
  assert.deepEqual(S.searchSessions(h, { query: "refund", projectId: "p1", now: NOW }).map((x) => x.project_id), ["p1"]);
  assert.equal(S.searchSessions(h, { query: "refund", allProjects: true, now: NOW }).length, 2);
  assert.deepEqual(S.searchSessions(h, { query: "refund" , now: NOW }), [], "no project, no cross-project search");
  const hit = S.searchSessions(h, { query: "webhook", projectId: "p1", now: NOW })[0];
  assert.match(hit.text, /\[webhook\]/);
  h.close();
});

test("retention: prompts past 90 days are not kept, and are pruned later", async () => {
  const h = await on(await store());
  await S.indexSessions(h, { projectId: "p1", cwd: "/w/a", now: NOW, list: fakeList, read: reader([P("cc:old", "ancient invoice", 91), P("cc:new", "recent invoice", 89)]) });
  assert.equal(h.get("SELECT COUNT(*) AS n FROM session_snippets").n, 1);
  const later = new Date(NOW.getTime() + 2 * 86_400_000);
  assert.equal(S.searchSessions(h, { query: "invoice", projectId: "p1", now: later }).length, 0, "expired rows never match");
  assert.equal(S.pruneSessions(h, { now: later }), 1);
  assert.equal(h.get("SELECT COUNT(*) AS n FROM session_snippets_fts WHERE session_snippets_fts MATCH 'ancient'").n, 0);
  h.close();
});

test("indexing twice adds nothing", async () => {
  const h = await on(await store());
  const o = { projectId: "p1", cwd: "/w/a", now: NOW, list: fakeList, read: reader([P("cc:1", "same prompt")]) };
  assert.equal((await S.indexSessions(h, o)).added, 1);
  h.run("DELETE FROM memory_settings WHERE key LIKE ?", [`${S.SESSION_INDEXED_SETTING}%`]);
  assert.equal((await S.indexSessions(h, o)).added, 0);
  h.close();
});

test("secure-delete and off: rows gone and the text is no longer in the database file", async () => {
  const file = dbFile();
  const h = await on(await store(file));
  const marker = "zebracornflakeunique";
  await S.indexSessions(h, { projectId: "p1", cwd: "/w/a", now: NOW, list: fakeList, read: reader([P("cc:1", `remember the ${marker} plan`)]) });
  await S.indexSessions(h, { projectId: "p2", cwd: "/w/b", now: NOW, list: fakeList, read: reader([P("cc:2", "other project words")]) });
  h.raw.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  assert.ok(readFileSync(file).includes(marker), "the text is on disk before");
  assert.deepEqual(S.secureDeleteSessions(h, { projectId: "p1" }), { deleted: 1, compacted: true });
  assert.equal(h.get("SELECT COUNT(*) AS n FROM session_snippets").n, 1, "the other project stays");
  const onDisk = () => readFileSync(file).includes(marker) || (existsSync(file + "-wal") && readFileSync(file + "-wal").includes(marker));
  assert.equal(onDisk(), false, "the text is gone from the file and the WAL");
  const lines = [];
  assert.equal(await sessionsMain(["off"], { handle: h, out: (l) => lines.push(l) }), 0);
  assert.equal(S.sessionSearchEnabled(h), false);
  assert.equal(h.get("SELECT COUNT(*) AS n FROM session_snippets").n, 0);
  assert.equal(h.get("SELECT COUNT(*) AS n FROM session_snippets_fts WHERE session_snippets_fts MATCH 'project'").n, 0);
  h.close();
});

test("perf: p95 search <= 100 ms over 5,000 sessions", async () => {
  const h = await on(await store());
  const words = ["refund", "webhook", "billing", "migration", "deploy", "cache", "retry", "token", "schema", "index", "parser", "router", "worker", "queue", "invoice", "ledger", "export", "login", "session", "search"];
  const ins = h.raw.prepare("INSERT INTO session_snippets (project_id, host, session_id, source_id, at, snippet, scope) VALUES (?, ?, ?, ?, ?, ?, ?)");
  let seed = 7;
  const rnd = (k) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % k);
  h.raw.transaction(() => {
    for (let s = 0; s < 5000; s++) {
      for (let p = 0; p < 6; p++) {
        const text = Array.from({ length: 24 }, () => words[rnd(words.length)]).join(" ");
        ins.run(`p${s % 10}`, s % 2 ? "codex" : "claude", `sess-${s}`, `id-${s}-${p}`, new Date(day(rnd(80))).toISOString(), text, S.scopeToken(`p${s % 10}`));
      }
    }
  })();
  const times = [];
  for (let i = 0; i < 200; i++) {
    const q = `${words[i % words.length]} ${words[(i * 7) % words.length]}`;
    const t0 = performance.now();
    S.searchSessions(h, { query: q, projectId: `p${i % 10}`, now: NOW });
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.floor(times.length * 0.95)];
  console.log(`# session search p95 ${p95.toFixed(1)} ms over 5000 sessions (30000 snippets)`);
  // Measured on Linux; CI machines get headroom.
  assert.ok(p95 <= (process.env.CI ? 300 : 100), `p95 ${p95.toFixed(1)} ms`);
  h.close();
});
