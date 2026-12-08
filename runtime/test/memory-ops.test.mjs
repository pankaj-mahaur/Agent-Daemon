// B1 stage 4, group 2: ad memory held / assign / consolidate / scan / promote run on
// agent-daemon-memory's public API (memory-ops.mjs). A temp home and ad root; the
// children have no terminal, so every gated step refuses.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HOME = await fs.mkdtemp(path.join(os.tmpdir(), "ad-memops-home-"));
const WORK = await fs.mkdtemp(path.join(os.tmpdir(), "ad-memops-work-"));
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.mjs");
const env = { ...process.env, HOME, USERPROFILE: HOME, AD_ROOT: path.join(HOME, ".agent-daemon"), AGENT_DAEMON_DISABLE_SWEEP: "1" };
for (const k of ["AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "AD_TOOL_SHELL", "AD_HOOK_HOST", "AD_WORKER"]) delete env[k];

after(async () => {
  for (const d of [HOME, WORK]) await fs.rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const cli = (args, extra = {}) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: WORK, env: { ...env, ...extra }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code, out }));
    child.stdin.end("");
  });

test("ad memory held lists through the package, named ad memory", async () => {
  const r = await cli(["memory", "held", "--json"]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(JSON.parse(r.out), []);
  const bad = await cli(["memory", "held", "bogus"]);
  assert.match(bad.out, /ad memory held: unknown command "bogus"/);
});

test("ad memory held accept and assign refuse without a terminal", async () => {
  const held = await cli(["memory", "held", "accept", "learnings:1"]);
  assert.notEqual(held.code, 0);
  assert.match(held.out, /ad memory held accept only runs in your own terminal/);
  const assign = await cli(["memory", "assign", "learnings:1", "--project", WORK]);
  assert.notEqual(assign.code, 0);
  assert.match(assign.out, /ad memory assign only runs in your own terminal/);
});

test("ad memory consolidate scans; applying needs a reviewed proposal", async () => {
  const r = await cli(["memory", "consolidate", "--dry-run"]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Scanned 0 active learning\(s\)/);
  const apply = await cli(["memory", "consolidate", "--apply-merges"]);
  assert.equal(apply.code, 1, apply.out);
  assert.match(apply.out, /ad memory consolidate: no reviewed merge proposal to apply/);
});

test("ad memory scan runs once, then says so; promote refuses without a terminal", async () => {
  const first = await cli(["memory", "scan", "--output-json"]);
  assert.equal(first.code, 0, first.out);
  const again = await cli(["memory", "scan"]);
  assert.match(again.out, /Older memory notes were already checked\./);
  const promote = await cli(["memory", "promote", "fact:1"]);
  assert.notEqual(promote.code, 0);
});
