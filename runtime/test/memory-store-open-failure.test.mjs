// A store that won't open (corrupt, locked, newer than this ad) is reported as that, with the
// open's own message and a pointer to `ad doctor`, and never as a missing SQLite driver.
// A junk episodic.db in a temp AD_ROOT and HOME; the real ones are never read.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOME = await fs.mkdtemp(path.join(os.tmpdir(), "ad-openfail-"));
const ROOT = path.join(HOME, ".agent-daemon");
await fs.mkdir(ROOT, { recursive: true });
await fs.writeFile(path.join(ROOT, "episodic.db"), "this is not a sqlite database, only text\n".repeat(200));
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.mjs");
const env = { ...process.env, HOME, USERPROFILE: HOME, AD_ROOT: ROOT, AGENT_DAEMON_DISABLE_SWEEP: "1" };
for (const k of ["AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "AD_TOOL_SHELL", "AD_HOOK_HOST", "AD_WORKER"]) delete env[k];

after(async () => {
  const { closeMemory } = await import("../src/memory-api.mjs");
  closeMemory();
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

test("storeState / storeProblem / memoryStats tell an open that threw from no driver", async () => {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, AD_ROOT: process.env.AD_ROOT };
  Object.assign(process.env, { HOME, USERPROFILE: HOME, AD_ROOT: ROOT });
  const api = await import("../src/memory-api.mjs");
  try {
    const st = await api.storeState();
    if (st.driver === false) return; // no SQLite driver on this machine: nothing to tell apart
    assert.equal(st.open, false);
    assert.equal(st.driver, true);
    assert.ok(st.error, "the open's own message");
    const problem = await api.storeProblem();
    assert.match(problem, new RegExp(st.error.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(problem, /ad doctor/);
    assert.doesNotMatch(problem, /not installed/);
    assert.equal(await api.storeAvailable(), false);
    const stats = await api.memoryStats();
    assert.equal(stats.driver, false);
    assert.equal(stats.error, st.error);
    assert.equal(await api.withStore(() => "ran", "fallback"), "fallback");
  } finally {
    api.closeMemory();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

for (const args of [["memory", "stats"], ["memory", "migrate"], ["memory", "scan"], ["memory", "promote", "fact:1"], ["memory", "held"], ["route", "evolve"]]) {
  test(`ad ${args.join(" ")} names the open failure and ad doctor, not a missing driver`, async () => {
    const { code, out } = await cli(args);
    assert.notEqual(code, 0, out);
    assert.match(out, /the memory store didn't open \(.+\); run ad doctor/, out);
    assert.doesNotMatch(out, /better-sqlite3 not installed/, out);
  });
}

test("ad doctor shows the episodic DB row as not opened, with the cause", async () => {
  const { out } = await cli(["doctor"]);
  assert.match(out, /episodic DB\s+didn't open: .+/, out);
  assert.match(out, /SQLite driver \(episodic memory\)/);
});

test("the store file is left as it was", async () => {
  assert.match(await fs.readFile(path.join(ROOT, "episodic.db"), "utf8"), /^this is not a sqlite database/);
});
