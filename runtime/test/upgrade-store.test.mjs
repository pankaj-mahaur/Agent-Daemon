// The upgrade path: a store written by ad's old in-tree engine (the merge base of the memory
// split, schema 5) opens through the agent-daemon-memory package with every learning, correction,
// review item and fact intact, and the counts the user sees (`ad memory stats`, review counts)
// are the ones the old engine had. The fixture (test/fixtures/upgrade-store) was built with the
// old engine's own writers; all names in it are invented. Temp AD_ROOT and HOME only.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, "fixtures", "upgrade-store");
const CLI = path.resolve(HERE, "..", "src", "cli.mjs");
const manifest = JSON.parse(await fs.readFile(path.join(FIX, "manifest.json"), "utf8"));

const HOME = await fs.mkdtemp(path.join(os.tmpdir(), "ad-upgrade-"));
const ROOT = path.join(HOME, ".agent-daemon");
await fs.mkdir(ROOT, { recursive: true });
await fs.copyFile(path.join(FIX, "old-engine-store.snapshot"), path.join(ROOT, "episodic.db"));
const env = { ...process.env, HOME, USERPROFILE: HOME, AD_ROOT: ROOT, AGENT_DAEMON_DISABLE_SWEEP: "1" };
for (const k of ["AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "AD_TOOL_SHELL", "AD_HOOK_HOST", "AD_WORKER"]) delete env[k];
const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, AD_ROOT: process.env.AD_ROOT };
Object.assign(process.env, { HOME, USERPROFILE: HOME, AD_ROOT: ROOT });

const api = await import("../src/memory-api.mjs");
after(async () => {
  api.closeMemory();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  await fs.rm(HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const cli = (args) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: HOME, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code, out }));
    child.stdin.end("");
  });

async function rawRows() {
  const { open } = await import("../src/memory/sqlite.mjs");
  const db = await open({ dbPath: path.join(ROOT, "episodic.db"), noMigrate: true });
  if (!db) return null;
  try {
    return {
      texts: db.all("SELECT id, status, category, text FROM learnings ORDER BY id").map((r) => `${r.id}|${r.status}|${r.category}|${r.text}`),
      byStatus: db.all("SELECT status, category, COUNT(*) AS n FROM learnings GROUP BY status, category ORDER BY status, category"),
      facts: db.all("SELECT status, COUNT(*) AS n FROM user_facts GROUP BY status"),
    };
  } finally {
    db.close();
  }
}

test("the package opens the old engine's store without migrating it away (same schema)", async () => {
  if (!(await api.storeAvailable())) return; // no SQLite driver on this machine
  const v = await api.memory().store.schemaVersion();
  assert.equal(v.state, "current");
  assert.equal(v.version, v.current);
});

test("every table keeps its rows: stats equal the old engine's counts", async () => {
  const s = await api.memoryStats();
  if (!s.driver) return;
  assert.deepEqual(s.counts, manifest.stats);
});

test("learnings, corrections and review items are the same rows with the same statuses", async () => {
  if (!(await api.storeAvailable())) return;
  const rows = await rawRows();
  if (!rows) return;
  assert.deepEqual(rows.texts, manifest.texts);
  assert.deepEqual(rows.byStatus, manifest.learningsByStatusCategory);
  assert.deepEqual(rows.facts, manifest.factsByStatus);
  // 7 accepted, 3 waiting for review, 1 held back: the three kinds a review sees.
  const n = (status) => rows.byStatus.filter((r) => r.status === status).reduce((a, r) => a + r.n, 0);
  assert.deepEqual([n("active"), n("pending"), n("quarantined")], [7, 3, 1]);
});

test("the review counts per project are the old engine's (POSIX paths: the fixture's folders are /srv/work/...)", { skip: process.platform === "win32" }, async () => {
  if (!(await api.storeAvailable())) return;
  const m = api.memory();
  assert.equal((await m.review.counts({ cwd: manifest.projects.A })).waiting, 3, "shop-app: 2 saved by the agent and 1 held back");
  assert.equal((await m.review.counts({ cwd: manifest.projects.B })).waiting, 1, "marketing-site: 1 waiting");
});

test("ad memory stats reads the upgraded store", async () => {
  if (!(await api.storeAvailable())) return;
  const { code, out } = await cli(["memory", "stats"]);
  assert.equal(code, 0, out);
  for (const [table, n] of Object.entries(manifest.stats)) assert.match(out, new RegExp(`${table}\\s+${n}\\b`), `${table} ${n}\n${out}`);
});

test("reading it again changes nothing", async () => {
  if (!(await api.storeAvailable())) return;
  api.closeMemory();
  await api.memoryStats();
  api.closeMemory();
  const rows = await rawRows();
  assert.deepEqual(rows.texts, manifest.texts);
});
