// `rules lock propose` (Phase D G1.4): a proposed rules.lock from the accepted, sync-eligible
// notes of this project; a committed lock is replaced only with the user's token, diff shown.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ad-lockprop-"));
process.env.HOME = ROOT;
process.env.USERPROFILE = ROOT;
for (const k of ["AD_ROOT", "AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "AD_TOOL_SHELL"]) delete process.env[k];

const { open } = await import("../src/memory/sqlite.mjs");
const svc = await import("../src/memory/review-service.mjs");
const { testReviewToken } = await import("../testkit/memory-trust.mjs");
const { lockMain, lineDiff } = await import("../src/memory/rule-sync-cli.mjs");
const { rulesMain } = await import("../src/memory/rules-cli.mjs");
const { LOCK_FILE, parseLock, checkSync, writeSync } = await import("../src/rules/sync.mjs");

const opened = [];
after(() => {
  for (const h of opened) h.close?.();
  fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const PID = "prj_0000000000000000000000LCK1";
let n = 0;
async function setup() {
  const dir = path.join(ROOT, `p-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const h = await open({ dbPath: path.join(dir, "episodic.db") });
  opened.push(h);
  return { h, dir: fs.mkdtempSync(path.join(ROOT, "proj-")) };
}
function note(h, text, { accepted = true, provenance = "user-cli", pid = PID } = {}) {
  const id = Number(
    h.run(
      "INSERT INTO learnings (project_slug, project_id, category, text, confidence, status, content_hash, origin, provenance) VALUES ('-p', ?, 'correction', ?, 0.8, 'pending', ?, 'user', ?)",
      [pid, text, `h-${++n}`, provenance]
    ).lastInsertRowid
  );
  if (accepted) svc.acceptLearning(h, testReviewToken(), id);
  h.run("UPDATE learnings SET provenance = ? WHERE id = ?", [provenance, id]);
  return id;
}
const run = (s, argv, o = {}) => {
  const lines = [];
  return lockMain(argv, { handle: s.h, projectRoot: s.dir, projectId: PID, out: (l) => lines.push(l), env: {}, isTTY: () => true, ...o }).then((code) => ({ code, lines }));
};
const lockOf = (s) => JSON.parse(fs.readFileSync(path.join(s.dir, LOCK_FILE), "utf8"));

test("propose: accepted, user-provenance notes of this project only; each with its approved sha; the lock parses clean", async () => {
  const s = await setup();
  const a = note(s.h, "Use pnpm, never npm.");
  note(s.h, "Agent's idea.", { provenance: "agent" });
  note(s.h, "Not accepted yet.", { accepted: false });
  note(s.h, "Other project.", { pid: "prj_0000000000000000000000OTH1" });
  const b = note(s.h, "Run the linter before commit.", { provenance: "user-prompt" });
  const r = await run(s, ["propose"]);
  assert.equal(r.code, 0);
  const lock = lockOf(s);
  assert.deepEqual(lock.rules.map((x) => x.id), [`note-${a}`, `note-${b}`]);
  assert.deepEqual(lock.targets, ["agents", "claude"]);
  const p = parseLock(JSON.stringify(lock));
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.skipped, []);
  assert.equal(p.lock.rules.length, 2);
  assert.ok(r.lines.some((l) => l.startsWith("+ ")), "the diff is shown");
  // The proposed lock syncs: missing until written, then in sync.
  assert.equal(checkSync(s.dir).code, 2);
  writeSync(s.dir);
  assert.equal(checkSync(s.dir).code, 0);
});

test("propose: an existing lock is never overwritten without the user's token; targets kept; diff shown", async () => {
  const s = await setup();
  note(s.h, "Use pnpm.");
  fs.mkdirSync(path.join(s.dir, ".agent-daemon"), { recursive: true });
  const committed = JSON.stringify({ version: 1, targets: ["gemini"], rules: [] });
  fs.writeFileSync(path.join(s.dir, LOCK_FILE), committed);
  // From the agent's shell, without a terminal, or with a refused token: unchanged.
  for (const o of [{ env: { AD_TOOL_SHELL: "1" } }, { isTTY: () => false }, { token: async () => ({ refused: "no" }) }]) {
    const r = await run(s, ["propose"], o);
    assert.equal(r.code, 1);
    assert.equal(fs.readFileSync(path.join(s.dir, LOCK_FILE), "utf8"), committed);
    assert.ok(r.lines.some((l) => l.startsWith("+ ")), "the diff is still shown");
  }
  const r = await run(s, ["propose"], { token: async () => ({ token: testReviewToken() }) });
  assert.equal(r.code, 0);
  assert.deepEqual(lockOf(s).targets, ["gemini"]);
  assert.equal(lockOf(s).rules.length, 1);
  // Up to date: no token asked, nothing written.
  const again = await run(s, ["propose"], { env: { AD_TOOL_SHELL: "1" } });
  assert.equal(again.code, 0);
  assert.match(again.lines.join("\n"), /already matches/);
});

test("propose: routed from `rules lock`; bad usage is exit 1; unknown project refused", async () => {
  const s = await setup();
  const lines = [];
  assert.equal(await rulesMain(["lock", "nope"], { handle: s.h, projectRoot: s.dir, projectId: PID, out: (l) => lines.push(l), env: {}, isTTY: () => true }), 1);
  assert.equal((await run(s, ["propose"], { projectId: null })).code, 1);
  assert.equal(fs.existsSync(path.join(s.dir, LOCK_FILE)), false);
});

test("lineDiff marks kept, removed and added lines", () => {
  assert.deepEqual(lineDiff("a\nb\nc", "a\nc\nd"), ["  a", "- b", "  c", "+ d"]);
});

test("propose: never writes through a symlinked .agent-daemon folder or lock (outside the project); no temp file left", async (t) => {
  const s = await setup();
  note(s.h, "Use pnpm.");
  const outside = fs.mkdtempSync(path.join(ROOT, "outside-"));
  try {
    fs.symlinkSync(outside, path.join(s.dir, ".agent-daemon"), "junction");
  } catch {
    return t.skip("symlinks not available here");
  }
  const r = await run(s, ["propose"]);
  assert.equal(r.code, 1);
  assert.match(r.lines.join("\n"), /symlink/);
  assert.deepEqual(fs.readdirSync(outside), []);
  // The lock file itself a link (a fresh project, a real folder).
  const s2 = await setup();
  note(s2.h, "Use pnpm.");
  fs.mkdirSync(path.join(s2.dir, ".agent-daemon"));
  const target = path.join(outside, "victim.txt");
  fs.writeFileSync(target, "keep");
  fs.symlinkSync(target, path.join(s2.dir, LOCK_FILE));
  const r2 = await run(s2, ["propose"], { token: async () => ({ token: testReviewToken() }) });
  assert.equal(r2.code, 1);
  assert.equal(fs.readFileSync(target, "utf8"), "keep");
  // A clean write leaves only the lock.
  const s3 = await setup();
  note(s3.h, "Use pnpm.");
  assert.equal((await run(s3, ["propose"])).code, 0);
  assert.deepEqual(fs.readdirSync(path.join(s3.dir, ".agent-daemon")), ["rules.lock"]);
});
