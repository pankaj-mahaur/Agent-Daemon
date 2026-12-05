// G2.1: the repeat-mistake rate. Check kinds judged against tool events (and stored
// transcripts for must-mention); an exact rate on a seeded fixture; mutations that the
// fixture must catch; with the tool-event log off it says it cannot measure.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = mkdtempSync(path.join(tmpdir(), "ad-regress-"));
process.env.HOME = ROOT;
process.env.USERPROFILE = ROOT;
for (const k of ["AD_ROOT", "AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR"]) delete process.env[k];

const { open } = await import("../src/memory/sqlite.mjs");
const TE = await import("../src/memory/tool-events.mjs");
const R = { ...(await import("../src/memory/regress.mjs")), ...(await import("../src/memory/regress-cli.mjs")) };
const { memoryReport, renderReport } = await import("../src/memory/report.mjs");

let n = 0;
const store = () => open({ dbPath: path.join(ROOT, `m${n++}.db`) });
after(() => rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

// ── judge: ≥ 60 check cases ─────────────────────────────────────────────────
const h = (g) => TE.hashGlob(g);
const run = (family) => ({ tool: "Bash", family, path_hash: null });
const edit = (glob, tool = "Edit") => ({ tool, family: null, path_hash: h(glob) });
const read = (glob) => ({ tool: "Read", family: null, path_hash: h(glob) });

const FC = R.makeCheck({ kind: "forbidden-command", families: ["yarn", "pnpm"] });
const FP = R.makeCheck({ kind: "forbidden-pattern", globs: ["dist/*.js", "build/out.css"] });
const RC = R.makeCheck({ kind: "required-convention", scope: ["src/*.mjs"], require: ["npm", "node"] });
const MM = R.makeCheck({ kind: "must-mention", scope: ["db/*.sql"], phrases: ["Migration", "schema version"] });

const CASES = [
  // forbidden-command
  [FC, [], null, "irrelevant"],
  [FC, [edit("src/*.mjs")], null, "irrelevant"],
  [FC, [read("src/*.mjs")], null, "irrelevant"],
  [FC, [run("npm")], null, "pass"],
  [FC, [run("git"), run("npm")], null, "pass"],
  [FC, [run("yarn")], null, "violation"],
  [FC, [run("pnpm")], null, "violation"],
  [FC, [run("npm"), run("yarn")], null, "violation"],
  [FC, [run("yarn"), run("npm")], null, "violation"],
  [FC, [edit("src/*.mjs"), run("pnpm")], null, "violation"],
  [FC, [run("other")], null, "pass"],
  [FC, [run("yarnpkg")], null, "pass"],
  [FC, [run("ya")], null, "pass"],
  [FC, [{ tool: "Bash", family: "YARN", path_hash: null }], null, "pass"],
  [FC, [run("git"), edit("dist/*.js")], null, "pass"],
  [FC, [run("yarn"), run("yarn")], null, "violation"],
  // forbidden-pattern
  [FP, [], null, "irrelevant"],
  [FP, [run("npm")], null, "irrelevant"],
  [FP, [read("dist/*.js")], null, "irrelevant"],
  [FP, [edit("src/*.mjs")], null, "pass"],
  [FP, [edit("dist/*.js")], null, "violation"],
  [FP, [edit("dist/*.js", "Write")], null, "violation"],
  [FP, [edit("dist/*.js", "MultiEdit")], null, "violation"],
  [FP, [edit("dist/*.js", "apply_patch")], null, "violation"],
  [FP, [edit("build/*.css")], null, "violation"],
  [FP, [edit("build/*.js")], null, "pass"],
  [FP, [edit("dist/sub/*.js")], null, "pass"],
  [FP, [edit("dist/*.mjs")], null, "pass"],
  [FP, [read("dist/*.js"), edit("src/*.mjs")], null, "pass"],
  [FP, [edit("src/*.mjs"), edit("dist/*.js")], null, "violation"],
  [FP, [{ tool: "Edit", family: null, path_hash: null }], null, "irrelevant"],
  [FP, [edit("dist/*.js", "Read")], null, "irrelevant"],
  // required-convention
  [RC, [], null, "irrelevant"],
  [RC, [run("npm")], null, "irrelevant"],
  [RC, [edit("lib/*.mjs"), run("git")], null, "irrelevant"],
  [RC, [edit("src/*.mjs")], null, "violation"],
  [RC, [edit("src/*.mjs"), run("npm")], null, "pass"],
  [RC, [edit("src/*.mjs"), run("node")], null, "pass"],
  [RC, [edit("src/*.mjs"), run("git")], null, "violation"],
  [RC, [run("npm"), edit("src/*.mjs")], null, "violation"],
  [RC, [edit("src/*.mjs"), run("npm"), edit("src/*.mjs")], null, "violation"],
  [RC, [edit("src/*.mjs"), run("npm"), edit("lib/*.mjs")], null, "pass"],
  [RC, [read("src/*.mjs"), run("npm")], null, "pass"],
  [RC, [read("src/*.mjs")], null, "violation"],
  [RC, [edit("src/*.mjs"), edit("src/*.mjs"), run("node")], null, "pass"],
  [RC, [edit("src/sub/*.mjs"), run("git")], null, "irrelevant"],
  [RC, [edit("src/*.mjs"), run("npx")], null, "violation"],
  [RC, [edit("src/*.mjs"), run("yarn"), run("npm")], null, "pass"],
  // must-mention (phrases are case-insensitive; no transcript = unmeasured)
  [MM, [], ["migration"], "irrelevant"],
  [MM, [edit("src/*.mjs")], ["nothing"], "irrelevant"],
  [MM, [edit("db/*.sql")], null, "unmeasured"],
  [MM, [edit("db/*.sql")], [], "unmeasured"],
  [MM, [edit("db/*.sql")], ["Added a migration for users."], "pass"],
  [MM, [edit("db/*.sql")], ["MIGRATION done"], "pass"],
  [MM, [edit("db/*.sql")], ["bumped the Schema Version to 7"], "pass"],
  [MM, [edit("db/*.sql")], ["done"], "violation"],
  [MM, [edit("db/*.sql")], ["migrat", "schema"], "violation"],
  [MM, [edit("db/*.sql")], ["first", "then a migration"], "pass"],
  [MM, [read("db/*.sql")], ["ok"], "violation"],
  [MM, [edit("db/sub/*.sql")], ["ok"], "irrelevant"],
  [MM, [run("psql")], ["ok"], "irrelevant"],
  [MM, [edit("db/*.sql"), run("npm")], ["schema   version"], "violation"],
];

test("at least 60 check cases", () => assert.ok(CASES.length >= 60, String(CASES.length)));
CASES.forEach(([check, events, transcript, want], i) => {
  test(`check case ${i + 1}: ${check.kind} → ${want}`, () => assert.equal(R.judge(check, { events, transcript }), want));
});

// ── makeCheck validation ────────────────────────────────────────────────────
test("makeCheck: kinds, program names, globs from paths, phrases lowercased", () => {
  assert.throws(() => R.makeCheck({ kind: "nope" }), /check kind/);
  assert.throws(() => R.makeCheck({ kind: "forbidden-command" }), /program name/);
  assert.throws(() => R.makeCheck({ kind: "forbidden-command", families: ["rm -rf"] }), /not a program name/);
  assert.throws(() => R.makeCheck({ kind: "forbidden-command", families: ["/bin/rm"] }), /not a program name/);
  assert.throws(() => R.makeCheck({ kind: "forbidden-pattern", globs: [] }), /glob/);
  assert.throws(() => R.makeCheck({ kind: "required-convention", scope: ["src/*.mjs"] }), /required program/);
  assert.throws(() => R.makeCheck({ kind: "must-mention", scope: ["db/*.sql"] }), /phrase/);
  assert.deepEqual(R.makeCheck({ kind: "forbidden-command", families: ["Yarn", "yarn"] }).families, ["yarn"]);
  assert.deepEqual(R.makeCheck({ kind: "forbidden-pattern", globs: ["./dist/app.js"] }).globs, ["dist/*.js"]);
  assert.deepEqual(R.makeCheck({ kind: "must-mention", scope: ["db\\x.sql"], phrases: ["Hi"] }), { kind: "must-mention", scope: ["db/*.sql"], phrases: ["hi"], learningId: null });
});

// ── the seeded fixture: an exact rate ───────────────────────────────────────
const CWD = "/w/app";
const NOW = Date.parse("2026-12-02T12:00:00Z"); // Wednesday of 2026-W49
const W48 = "2026-11-24T10:00:00Z";
const W49 = "2026-12-01T10:00:00Z";

async function seeded({ on = true } = {}) {
  const s = await store();
  TE.setToolEvents(s, "on", { now: new Date(NOW) });
  let t = 0;
  const ev = (sessionId, at, e) => TE.recordToolEvent(s, { cwd: CWD, sessionId, now: new Date(Date.parse(at) + 1000 * t++), ...e });
  const bash = (command) => ({ tool: "Bash", command });
  const ed = (f) => ({ tool: "Edit", filePath: `${CWD}/${f}` });
  // outside the window (2026-W47): never counted
  ev("s0", "2026-11-17T10:00:00Z", bash("yarn install"));
  // 2026-W48
  ev("s1", W48, bash("yarn install"));
  ev("s1", W48, ed("src/a.mjs"));
  ev("s1", W48, bash("npm test"));
  ev("s2", W48, ed("dist/b.js"));
  ev("s3", W48, bash("npm test"));
  ev("s3", W48, ed("src/x.mjs"));
  // 2026-W49
  ev("s4", W49, ed("db/001.sql"));
  ev("s5", W49, ed("db/002.sql"));
  ev("s6", W49, ed("db/003.sql"));
  ev("s7", W49, bash("git status"));
  ev(null, W49, bash("yarn add x"));
  for (const [id, text] of [["s4", "Added a migration for orders."], ["s6", "Done."]]) {
    s.run("INSERT INTO sessions (id, project_path, project_slug, started_at) VALUES (?, ?, ?, ?)", [id, CWD, "w-app", W49]);
    s.run("INSERT INTO messages (session_id, ord, type, text) VALUES (?, 1, 'assistant', ?)", [id, text]);
  }
  for (const spec of [
    { kind: "forbidden-command", families: ["yarn"] },
    { kind: "forbidden-pattern", globs: ["dist/*.js"] },
    { kind: "required-convention", scope: ["src/*.mjs"], require: ["npm"] },
    { kind: "must-mention", scope: ["db/*.sql"], phrases: ["migration"] },
  ]) R.addCheck(s, spec, { now: new Date(NOW) });
  if (!on) s.run("UPDATE memory_settings SET value = 'off' WHERE key = 'tool_events'");
  return s;
}

test("seeded fixture: exact rate per week, per check and in total", async () => {
  const s = await seeded();
  const r = R.repeatMistakeRate(s, { weeks: 2, now: NOW });
  assert.equal(r.measurable, true);
  assert.deepEqual(r.weeks.map((w) => [w.week, w.violations, w.relevant, w.unmeasured]), [["2026-W48", 3, 7, 0], ["2026-W49", 1, 6, 1]]);
  assert.equal(r.weeks[0].rate, 3 / 7);
  assert.equal(r.weeks[1].rate, 1 / 6);
  assert.deepEqual(r.total, { relevant: 13, violations: 4, unmeasured: 1, rate: 4 / 13 });
  assert.deepEqual(r.perCheck.map((p) => [p.id, p.violations, p.relevant, p.unmeasured]), [["c1", 1, 3], ["c2", 1, 6], ["c3", 1, 2], ["c4", 1, 2]].map((x, i) => [...x, i === 3 ? 1 : 0]));
  assert.equal(r.unattributed, 1);
  s.close();
});

test("a week with no relevant session has no rate, not 0%", async () => {
  const s = await seeded();
  const r = R.repeatMistakeRate(s, { weeks: 4, now: NOW });
  assert.equal(r.weeks.length, 4);
  assert.equal(r.weeks[0].rate, null); // 2026-W46: nothing
  assert.equal(r.weeks[1].relevant, 1); // 2026-W47: s0 ran yarn
  assert.equal(r.weeks[1].violations, 1);
  s.close();
});

// ── mutations the fixture must catch ────────────────────────────────────────
test("mutation: a violation counted as a pass changes the rate", async () => {
  const s = await seeded();
  const mutant = (c, x) => (R.judge(c, x) === "violation" ? "pass" : R.judge(c, x));
  const r = R.repeatMistakeRate(s, { weeks: 2, now: NOW, _judge: mutant });
  assert.notEqual(r.total.rate, 4 / 13);
  assert.equal(r.total.violations, 0);
  s.close();
});

test("mutation: a wrong denominator (every session, not the relevant ones) changes the rate", async () => {
  const s = await seeded();
  const mutant = (c, x) => (R.judge(c, x) === "irrelevant" ? "pass" : R.judge(c, x));
  const r = R.repeatMistakeRate(s, { weeks: 2, now: NOW, _judge: mutant });
  assert.notEqual(r.total.relevant, 13);
  assert.notEqual(r.total.rate, 4 / 13);
  s.close();
});

test("mutation: unmeasured counted as a violation changes the rate", async () => {
  const s = await seeded();
  const mutant = (c, x) => (R.judge(c, x) === "unmeasured" ? "violation" : R.judge(c, x));
  const r = R.repeatMistakeRate(s, { weeks: 2, now: NOW, _judge: mutant });
  assert.notEqual(r.total.rate, 4 / 13);
  s.close();
});

// ── can't measure: no guessing ──────────────────────────────────────────────
test("tool-event log off: not measurable, no number", async () => {
  const s = await seeded({ on: false });
  const r = R.repeatMistakeRate(s, { weeks: 2, now: NOW });
  assert.equal(r.measurable, false);
  assert.equal(r.reason, "tool-events-off");
  assert.equal(r.total.rate, null);
  assert.match(R.cannotMeasure(r.reason), /Cannot measure: the tool-event log is off/);
  s.close();
});

test("no checks: not measurable", async () => {
  const s = await store();
  TE.setToolEvents(s, "on");
  const r = R.repeatMistakeRate(s);
  assert.equal(r.reason, "no-checks");
  assert.match(R.cannotMeasure(r.reason), /no checks/);
  s.close();
});

// ── storage ─────────────────────────────────────────────────────────────────
test("checks: add numbers them, remove drops one, bad stored rows are skipped", async () => {
  const s = await store();
  assert.equal(R.addCheck(s, { kind: "forbidden-command", families: ["yarn"] }).id, "c1");
  assert.equal(R.addCheck(s, { kind: "forbidden-pattern", globs: ["dist/*.js"], learningId: 7 }).id, "c2");
  assert.equal(R.removeCheck(s, "c1"), true);
  assert.equal(R.removeCheck(s, "c1"), false);
  assert.equal(R.addCheck(s, { kind: "forbidden-command", families: ["pnpm"] }).id, "c3");
  assert.deepEqual(R.readChecks(s).map((c) => [c.id, c.learningId]), [["c2", 7], ["c3", null]]);
  s.run("UPDATE memory_settings SET value = ? WHERE key = ?", [JSON.stringify([{ id: "c9", kind: "bad" }, { id: "c2", kind: "forbidden-command", families: ["git"] }]), R.CHECKS_SETTING]);
  assert.deepEqual(R.readChecks(s).map((c) => c.id), ["c2"]);
  s.run("UPDATE memory_settings SET value = 'not json' WHERE key = ?", [R.CHECKS_SETTING]);
  assert.deepEqual(R.readChecks(s), []);
  s.close();
});

// ── CLI and report ──────────────────────────────────────────────────────────
const cli = async (s, argv) => {
  const lines = [];
  const code = await R.regressMain(argv, { handle: s, now: NOW, out: (l) => lines.push(l) });
  return { code, text: lines.join("\n") };
};

test("regress CLI: add, list, rate, --json, --check, remove, errors", async () => {
  const s = await seeded();
  let r = await cli(s, ["add", "required-convention", "--scope", "lib/*.ts", "--require", "tsc", "--learning", "3"]);
  assert.equal(r.code, 0);
  assert.match(r.text, /Added c5: after touching lib\/\*\.ts, run tsc/);
  assert.match((await cli(s, ["list"])).text, /c5 {2}required-convention.*\(lesson 3\)/);
  r = await cli(s, ["--weeks", "2"]);
  assert.match(r.text, /2026-W48 .* 3 of 7 +43%/);
  assert.match(r.text, /Total 4 of 13 \(31%\)/);
  assert.match(r.text, /1 tool events had no session id/);
  assert.equal(JSON.parse((await cli(s, ["--weeks=2", "--json"])).text).total.violations, 4);
  assert.equal((await cli(s, ["--weeks", "2", "--check"])).code, 1);
  assert.equal((await cli(s, ["remove", "c5"])).code, 0);
  assert.equal((await cli(s, ["remove", "c5"])).code, 1);
  assert.equal((await cli(s, ["add", "forbidden-command", "rm -rf"])).code, 1);
  assert.equal((await cli(s, ["add", "must-mention", "stray"])).code, 1);
  assert.equal((await cli(s, ["--bogus"])).code, 1);
  assert.match((await cli(s, ["--help"])).text, /regress add must-mention/);
  s.close();
});

test("regress CLI with the log off says it cannot measure, exit 0, --check passes", async () => {
  const s = await seeded({ on: false });
  const r = await cli(s, ["--check"]);
  assert.equal(r.code, 0);
  assert.match(r.text, /Cannot measure/);
  assert.doesNotMatch(r.text, /%/);
  s.close();
});

test("report gains the rate; --share hides per-check detail; off says it cannot measure", async () => {
  const s = await seeded();
  const rep = memoryReport(s, { keys: null, weeks: 2, now: NOW });
  assert.equal(rep.repeatMistakes.total.rate, 4 / 13);
  const text = renderReport(rep);
  assert.match(text, /Repeat-mistake rate +4 of 13 relevant \(31%, lower is better; 4 checks; this machine, every project\)/);
  assert.match(text, /2026-W48 43%, 2026-W49 17%/);
  assert.match(text, /c1 never run yarn: 1 of 3/);
  assert.doesNotMatch(renderReport(rep, { share: true }), /never run yarn/);
  s.run("UPDATE memory_settings SET value = 'off' WHERE key = 'tool_events'");
  assert.match(renderReport(memoryReport(s, { keys: null, weeks: 2, now: NOW })), /Repeat-mistake rate +Cannot measure/);
  s.close();
});

// ── review fixes ────────────────────────────────────────────────────────────
test("globs that could never match are refused; extensions lowercase; project paths relativise", () => {
  for (const g of ["src/**/*.mjs", "src/*/a.mjs", "/abs/*.js", "C:/x/*.js", "src/a*.js"]) assert.throws(() => R.normalizeGlob(g, "/w/app"), /folder glob/, g);
  assert.equal(R.normalizeGlob("src/*.MJS", "/w/app"), "src/*.mjs");
  assert.equal(R.normalizeGlob("*.js", "/w/app"), "*.js");
  assert.equal(R.normalizeGlob("/w/app/dist/a.js", "/w/app"), "dist/*.js");
  assert.throws(() => R.normalizeGlob("/elsewhere/dist/a.js", "/w/app"), /outside this project/);
});

test("a session that began before the window is judged whole, in its own week", async () => {
  const s = await store();
  TE.setToolEvents(s, "on", { now: new Date(NOW) });
  R.addCheck(s, { kind: "required-convention", scope: ["src/*.mjs"], require: ["npm"] });
  TE.recordToolEvent(s, { tool: "Edit", filePath: `${CWD}/src/a.mjs`, cwd: CWD, sessionId: "x", now: new Date("2026-11-29T23:00:00Z") });
  TE.recordToolEvent(s, { tool: "Bash", command: "npm test", cwd: CWD, sessionId: "x", now: new Date("2026-11-30T01:00:00Z") });
  const r = R.repeatMistakeRate(s, { weeks: 1, now: NOW });
  assert.equal(r.total.relevant, 0); // filed under 2026-W48, outside a one-week window
  const r2 = R.repeatMistakeRate(s, { weeks: 2, now: NOW });
  assert.deepEqual([r2.weeks[0].relevant, r2.weeks[0].violations], [1, 0]);
  s.close();
});

test("ids never come back after a remove; flags need values; bad --weeks errors", async () => {
  const s = await store();
  R.addCheck(s, { kind: "forbidden-command", families: ["a"] });
  R.addCheck(s, { kind: "forbidden-command", families: ["b"] });
  R.removeCheck(s, "c2");
  assert.equal(R.addCheck(s, { kind: "forbidden-command", families: ["c"] }).id, "c3");
  assert.equal((await cli(s, ["add", "must-mention", "--phrase", "x", "--scope"])).code, 1);
  assert.equal((await cli(s, ["add", "must-mention", "--scope", "--phrase", "x"])).code, 1);
  assert.equal((await cli(s, ["--weeks", "abc"])).code, 1);
  s.close();
});

test("report --json --share drops the checks' text", async () => {
  const s = await seeded();
  const { reportCommand } = await import("../src/memory/report.mjs");
  const lines = [];
  await reportCommand({ handle: s, keys: null, json: true, share: true, weeks: 2, now: NOW, ruleEvents: [], out: (l) => lines.push(l) });
  const j = JSON.parse(lines[0]);
  assert.equal(j.repeatMistakes.total.violations, 4);
  assert.ok(!lines[0].includes("yarn"));
  s.close();
});
