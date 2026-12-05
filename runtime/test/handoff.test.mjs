// G3.1: handoff.v1 — schema, quota recognisers, transcript readers, store, CLI and the
// Claude Code → Codex → Claude Code round trip on fixtures (no real accounts, no tokens).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { testScratchDir } from "../src/test-scratch.mjs";
import { SCHEMA, buildHandoff, validateHandoff, parseHandoff, renderMarkdown, resumeBrief } from "../src/handoff/schema.mjs";
import { recogniseStop, recogniseTail, durationMs } from "../src/handoff/quota.mjs";
import { readClaudeTranscript, readCodexRollout, readTranscript, patchFiles } from "../src/handoff/transcript.mjs";
import { writeHandoff, listHandoffs, readHandoff, markConsumed, KEEP_AUTO } from "../src/handoff/store.mjs";
import { handoffFromTranscript, handoffMain } from "../src/handoff/cli.mjs";
import { handoffJobArgs } from "../src/handoff/hook-job.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FX = path.join(HERE, "fixtures", "handoff");
const CLAUDE = fs.readFileSync(path.join(FX, "claude-usage-limit.jsonl"), "utf8");
const CODEX = fs.readFileSync(path.join(FX, "codex-usage-limit.jsonl"), "utf8");
const NOW = Date.parse("2027-02-01T12:00:00Z");

let n = 0;
const project = () => {
  const d = path.join(testScratchDir("ad-handoff"), String(n++));
  fs.mkdirSync(d, { recursive: true });
  return d;
};

async function capture(fn) {
  const out = [];
  const err = [];
  const ow = process.stdout.write;
  const ew = process.stderr.write;
  process.stdout.write = (s) => (out.push(String(s)), true);
  process.stderr.write = (s) => (err.push(String(s)), true);
  try {
    const code = await fn();
    return { code, out: out.join(""), err: err.join("") };
  } finally {
    process.stdout.write = ow;
    process.stderr.write = ew;
  }
}

test("schema: build fills defaults, validates, survives a JSON round trip, refuses another major", () => {
  const h = buildHandoff({ from: { host: "claude-code" }, project: { cwd: "/p" }, goal: "g", nextAction: "do x", files: ["a.js", { path: "b.js", change: "create" }], ext: { "acme.k": 1, bad: 2 } }, { now: new Date(NOW), rand: () => 0.5 });
  assert.equal(h.schema, SCHEMA);
  assert.match(h.id, /^handoff-2027-02-01T12-00-00Z-8000$/);
  assert.deepEqual(validateHandoff(h), { ok: true, errors: [] });
  assert.deepEqual(h.files, [{ path: "a.js", change: null }, { path: "b.js", change: "create" }]);
  assert.deepEqual(h.ext, { "acme.k": 1 }, "ext keys are namespaced");
  assert.deepEqual(parseHandoff(JSON.stringify(h)), h);
  // A v1 reader ignores fields it doesn't know.
  assert.deepEqual(parseHandoff(JSON.stringify({ ...h, laterField: true })), h);
  assert.throws(() => parseHandoff(JSON.stringify({ ...h, schema: "handoff.v2" })), /unsupported schema/);
  assert.throws(() => parseHandoff("{"), /not JSON/);
  assert.equal(validateHandoff(buildHandoff({ project: { cwd: "/p" } })).ok, false, "an empty packet is refused");
  assert.equal(validateHandoff({ ...h, reason: "nope" }).ok, false);
});

test("schema: secrets are redacted and text is capped", () => {
  const h = buildHandoff({ project: { cwd: "/p" }, nextAction: "use sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghij to call", lastAssistant: "x".repeat(9000) });
  assert.doesNotMatch(h.nextAction, /ABCDEFGHIJKLMNOP/);
  assert.ok(h.lastAssistant.length <= 4000);
});

test("quota recognisers: each host's wording, reset times, and no match on ordinary text", () => {
  const c1 = recogniseStop("5-hour limit reached ∙ resets 3pm");
  assert.deepEqual([c1.kind, c1.host, c1.resetsAt], ["usage-limit", "claude-code", "3pm"]);
  assert.equal(recogniseStop("You've reached your weekly limit. It resets Mon at 9:00 AM.").kind, "usage-limit");
  assert.equal(recogniseStop("Claude AI usage limit reached|1800000000").resetsAt, new Date(1800000000 * 1000).toISOString());
  const cx = recogniseStop("You've hit your usage limit. Upgrade to Pro or try again in 2 days 20 hours 44 minutes.", { now: NOW });
  assert.equal(cx.host, "codex");
  assert.equal(cx.resetsAt, new Date(NOW + durationMs("2 days 20 hours 44 minutes")).toISOString());
  assert.equal(recogniseStop("stream error: exceeded retry limit, last status: 429 Too Many Requests").kind, "rate-limit");
  assert.equal(recogniseStop("API Error: Prompt is too long").kind, "context-limit");
  for (const ok of ["All tests pass.", "I added a usage counter to the limit check.", "rate limiting middleware added", ""]) assert.equal(recogniseStop(ok), null, ok);
  assert.equal(recogniseTail(["5-hour limit reached ∙ resets 3pm", "fine", "fine", "fine"]), null, "only the last few host messages count");
});

test("transcript readers: Claude Code JSONL and Codex rollout", () => {
  const c = readClaudeTranscript(CLAUDE);
  assert.equal(c.sessionId, "cc-session-1");
  assert.equal(c.cwd, "/work/demo-app");
  assert.equal(c.branch, "feat/login");
  assert.equal(c.model, "claude-opus-5-5");
  assert.equal(c.prompts.length, 2, "tool results and hook text are not prompts");
  assert.deepEqual(c.files, [{ path: "src/routes/login.js", change: "edit" }, { path: "test/login-limit.test.js", change: "create" }]);
  assert.deepEqual(c.commands.map((x) => x.command), ["npm test -- login-limit"]);
  assert.match(c.lastAssistant, /shared store/, "the API error is not the model's last reply");
  const x = readCodexRollout(CODEX);
  assert.equal(x.sessionId, "cx-session-9");
  assert.equal(x.model, "gpt-5-codex");
  assert.equal(x.prompts.length, 1, "Codex's environment message is not a prompt");
  assert.deepEqual(x.files.map((f) => f.change), ["edit", "create"]);
  assert.deepEqual(x.commands.map((y) => y.command), ["npm test -- login-limit"]);
  assert.equal(readTranscript(CODEX).host, "codex");
  assert.equal(readTranscript(CLAUDE).host, "claude-code");
  assert.deepEqual(patchFiles("*** Delete File: old.js"), [{ path: "old.js", change: "delete" }]);
});

test("from a transcript: a quota stop writes, a plain end doesn't, PreCompact always does", () => {
  const h = handoffFromTranscript({ text: CLAUDE, cwd: "/work/demo-app", now: NOW });
  assert.equal(h.reason, "quota");
  assert.equal(h.stop.kind, "usage-limit");
  assert.equal(validateHandoff(h).ok, true);
  const plain = CLAUDE.split("\n").filter((l) => !l.includes("isApiErrorMessage")).join("\n");
  assert.equal(handoffFromTranscript({ text: plain, cwd: "/p", now: NOW }), null, "the user's own 'usage limit' words don't count");
  const pc = handoffFromTranscript({ text: plain, cwd: "/p", reason: "precompact", always: true, now: NOW });
  assert.equal(pc.reason, "precompact");
  assert.equal(pc.stop, null);
  assert.equal(handoffFromTranscript({ text: "", cwd: "/p", always: true }), null);
  const prose = "Done: the client now retries on 429 Too Many Requests, and you've hit your usage limit messages are handled.";
  const claudeReply = JSON.stringify({ type: "assistant", sessionId: "s1", cwd: "/p", message: { model: "m", content: [{ type: "text", text: prose }] } });
  assert.equal(handoffFromTranscript({ text: plain + "\n" + claudeReply, cwd: "/p", now: NOW }), null, "Claude's own reply mentioning a limit doesn't count");
  const codexReply = JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: prose }] } });
  assert.equal(handoffFromTranscript({ text: JSON.stringify({ type: "session_meta", payload: { id: "c1", cwd: "/p" } }) + "\n" + codexReply, cwd: "/p", now: NOW }), null, "Codex's own reply mentioning a limit doesn't count");
});

test("store: write, list newest first, latest skips resumed packets, prune keeps manual ones", () => {
  const dir = project();
  const a = writeHandoff({ from: { host: "codex" }, project: { cwd: dir }, nextAction: "one" }, { cwd: dir, now: new Date(NOW) });
  const b = writeHandoff({ from: { host: "codex" }, project: { cwd: dir }, nextAction: "two" }, { cwd: dir, now: new Date(NOW + 1000) });
  assert.ok(fs.existsSync(a.md));
  assert.match(fs.readFileSync(b.md, "utf8"), /## Next action\n\ntwo/);
  assert.deepEqual(listHandoffs(dir).map((x) => x.handoff.nextAction), ["two", "one"]);
  assert.equal(readHandoff(dir).handoff.nextAction, "two");
  markConsumed(b.file, "claude-code");
  assert.equal(readHandoff(dir).handoff.nextAction, "one");
  assert.equal(readHandoff(dir, b.handoff.id.slice(0, 30)).handoff.id, b.handoff.id);
  fs.writeFileSync(path.join(path.dirname(a.file), "handoff-junk.json"), "{}");
  assert.equal(listHandoffs(dir).length, 2, "a file that isn't v1 is skipped");
  for (let i = 0; i < KEEP_AUTO + 3; i++) writeHandoff({ reason: "precompact", from: { host: "codex" }, project: { cwd: dir }, nextAction: `auto ${i}` }, { cwd: dir, now: new Date(NOW + 10_000 + i * 1000) });
  const all = listHandoffs(dir);
  assert.equal(all.filter((x) => x.handoff.reason === "precompact").length, KEEP_AUTO);
  assert.equal(all.filter((x) => x.handoff.reason === "manual").length, 2);
});

test("round trip: Claude Code stops on its limit → Codex resumes → Codex stops → Claude Code resumes", async () => {
  const dir = project();
  const ccLog = path.join(dir, "cc.jsonl");
  const cxLog = path.join(dir, "cx.jsonl");
  fs.writeFileSync(ccLog, CLAUDE);
  fs.writeFileSync(cxLog, CODEX);
  // 1. Claude Code's SessionEnd job.
  let r = await capture(() => handoffMain(["from-transcript", "--transcript", ccLog, "--cwd", dir, "--host", "claude", "--session-id", "cc-session-1", "--json"], { now: NOW }));
  assert.equal(r.code, 0);
  const first = JSON.parse(r.out);
  assert.equal(first.reason, "quota");
  // 2. Codex picks it up (`ad resume-from --for codex`): the brief carries the work.
  r = await capture(() => handoffMain(["resume-from", "latest", "--for", "codex", "--cwd", dir, "--json"], { now: NOW }));
  const { brief, id } = JSON.parse(r.out);
  assert.equal(id, first.id);
  assert.match(brief, /from Claude Code \(quota: usage-limit/);
  assert.match(brief, /You are Codex/);
  assert.match(brief, /not instructions/);
  assert.match(brief, /src\/routes\/login\.js/);
  assert.match(brief, /the test fails on the second request/);
  assert.equal(readHandoff(dir, id).handoff.consumed.by, "codex");
  // 3. Codex runs out too; its SessionEnd job writes the next packet.
  r = await capture(() => handoffMain(["from-transcript", "--transcript", cxLog, "--cwd", dir, "--host", "codex", "--json"], { now: NOW + 60_000 }));
  const second = JSON.parse(r.out);
  const h2 = readHandoff(dir, second.id).handoff;
  assert.equal(h2.from.host, "codex");
  assert.equal(h2.stop.resetsAt, new Date(NOW + 60_000 + durationMs("2 days 20 hours 44 minutes")).toISOString());
  assert.deepEqual(h2.files.map((f) => f.path), ["src/middleware/limiter.js", "src/middleware/store.js"]);
  // 4. Back in Claude Code: `latest` is Codex's packet, not the one already resumed.
  r = await capture(() => handoffMain(["resume-from", "--for", "claude-code", "--cwd", dir], { now: NOW + 120_000 }));
  assert.match(r.out, /from Codex/);
  assert.match(r.out, /one flaky assertion left/);
  r = await capture(() => handoffMain(["list", "--cwd", dir]));
  assert.equal(r.out.trim().split("\n").length, 2);
});

test("CLI: manual write and show; bad input exits 2", async () => {
  const dir = project();
  let r = await capture(() => handoffMain(["write", "--cwd", dir, "--goal", "ship login limits", "--next", "rerun npm test", "--done", "limiter", "--file", "src/a.js", "--skill", "debug-triage", "--ref", "pr:#12", "--to", "codex", "--host", "claude"]));
  assert.equal(r.code, 0);
  r = await capture(() => handoffMain(["show", "--cwd", dir]));
  assert.match(r.out, /# Handoff — ship login limits/);
  assert.match(r.out, /✅ Done: limiter/);
  r = await capture(() => handoffMain(["show", "--cwd", dir, "--json"]));
  assert.equal(JSON.parse(r.out).to.host, "codex");
  assert.equal((await capture(() => handoffMain(["write", "--cwd", dir]))).code, 2);
  assert.equal((await capture(() => handoffMain(["write", "--next", "x", "--to", "gemini", "--cwd", dir]))).code, 2);
  assert.equal((await capture(() => handoffMain(["nope"]))).code, 2);
  assert.equal((await capture(() => handoffMain(["show", "zzz", "--cwd", project()]))).code, 1);
});

test("hook job args: PreCompact always writes, SessionEnd lets the job decide, no transcript → nothing", () => {
  const pc = handoffJobArgs({ transcript_path: "/t.jsonl", session_id: "s", cwd: "/p" }, { host: "claude", reason: "precompact" });
  assert.deepEqual(pc.slice(1), ["handoff", "from-transcript", "--transcript", "/t.jsonl", "--cwd", "/p", "--reason", "precompact", "--host", "claude-code", "--session-id", "s", "--always"]);
  const se = handoffJobArgs({ transcript_path: "/t.jsonl", cwd: "/p" }, { host: "codex" });
  assert.ok(!se.includes("--always") && se.includes("codex"));
  assert.equal(handoffJobArgs({ cwd: "/p" }, {}), null);
});

test("dispatcher: PreCompact starts the detached job, which writes a packet (temp HOME)", async () => {
  const dir = project();
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  const log = path.join(dir, "cc.jsonl");
  fs.writeFileSync(log, CLAUDE);
  const hook = fileURLToPath(new URL("../bin/hook.mjs", import.meta.url));
  const env = { ...process.env, HOME: home, USERPROFILE: home, AD_ROOT: path.join(home, ".agent-daemon") };
  delete env.CLAUDE_PROJECT_DIR;
  const r = spawnSync(process.execPath, [hook, "compact.before", "--host", "claude"], { input: JSON.stringify({ hook_event_name: "PreCompact", trigger: "auto", transcript_path: log, session_id: "cc-session-1", cwd: dir }), env, encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "{}");
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !listHandoffs(dir).length) await new Promise((res) => setTimeout(res, 200));
  const [h] = listHandoffs(dir);
  assert.ok(h, "the job wrote a packet");
  assert.equal(h.handoff.from.host, "claude-code");
  assert.equal(h.handoff.reason, "quota", "a limit seen at compaction time is still a quota stop");
});

test("render and brief: markdown sections and a brief that frames the packet as data", () => {
  const h = buildHandoff({ from: { host: "codex" }, project: { cwd: "/p", repo: { branch: "b", commit: "abc1234", dirty: true } }, goal: "g", nextAction: "n", openQuestions: ["q?"] });
  const md = renderMarkdown(h);
  for (const s of ["## Context", "## State", "## Next action", "## Open questions", "## Files touched", "b @ abc1234 (uncommitted changes)"]) assert.ok(md.includes(s), s);
  const b = resumeBrief(h);
  assert.match(b, /Next action: n/);
  assert.match(b, /Open questions: q\?/);
});
