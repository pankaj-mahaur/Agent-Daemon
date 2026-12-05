// F5 "Skills that learn" (plugin-skills-workflows 05 §6): skill.use events (names only),
// attribution of run outcomes and reviewed lessons to the skills a run used, and /flow:evolve's
// proposals: nothing is written without the user's accept in their own terminal, an accepted
// change is a NEW copy in the user-level skills folder, the original stays, and a plugin cache
// or the project's repo is never a destination.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ad-flows-f5-")));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.env.AD_ROOT = path.join(HOME, ".agent-daemon");
for (const k of ["AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "AD_TOOL_SHELL", "AD_WORKER", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) delete process.env[k];

const { open } = await import("../src/memory/sqlite.mjs");
const R = await import("../src/memory/flow-runs.mjs");
const S = await import("../src/memory/flow-skills.mjs");
const C = await import("../src/skills/copy.mjs");
const { callFlowTool, FLOW_TOOLS } = await import("../src/mcp/flow-tools.mjs");
const { runsMain } = await import("../src/flows/runs-cli.mjs");
const { skillsMain } = await import("../src/flows/skills-cli.mjs");
const { runInteractiveReview } = await import("../src/review.mjs");
const { globalProposedDir } = await import("../src/memory/project-dir.mjs");
const ep = await import("../src/memory/episodic.mjs");

const opened = [];
after(() => {
  for (const h of opened) {
    try {
      h.close();
    } catch {}
  }
  try {
    ep.closeDb();
  } catch {}
  fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

let n = 0;
async function store() {
  const dir = path.join(HOME, `s${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const h = await open({ dbPath: path.join(dir, "m.db") });
  opened.push(h);
  return { dir, h };
}
const journal = async () => ({ ok: true });
const lesson = (h, run, text, status, acceptedBy) =>
  h.run("INSERT INTO learnings (project_slug, category, text, confidence, tags, status, accepted_by) VALUES ('p', 'pattern', ?, 0.5, ?, ?, ?)", [text, JSON.stringify(["flows-retro", `flows-run:${run}`]), status, acceptedBy]);
const onGrammar = (line) => assert.ok(S.SKILL_PATTERNS.some((re) => re.test(line)) || R.REPORT_PATTERNS.some((re) => re.test(line)), `off-grammar line: ${line}`);

const SKILL = (name, extra = "") => `---\nname: ${name}\ndescription: Use when testing flows skill evolution.\n---\n\n# Steps\n\n1. Read the plan.\n${extra}`;
const userSkill = (name, text = SKILL(name)) => {
  const dir = path.join(HOME, ".claude", "skills", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), text);
  return dir;
};
const listDir = (d) => (fs.existsSync(d) ? fs.readdirSync(d).sort() : []);
const reviewIO = (answers) => {
  const lines = [];
  return { lines, io: { ask: async () => answers.shift() ?? "q" }, out: (l) => lines.push(l) };
};

// ---------------------------------------------------------------- skill.use and attribution

test("skill.use: the table holds names only (no body column) and is created on open without a version bump", async () => {
  const { h } = await store();
  const cols = h.all("SELECT name FROM pragma_table_info('flow_skill_uses')").map((r) => r.name);
  assert.deepEqual(cols.sort(), ["run_id", "skill", "source", "used_at"]);
  assert.equal(h.get("SELECT MAX(version) AS v FROM schema_version").v, 6);
});

test("attribution fixtures: outcomes, brakes and lesson review decisions count toward each skill the run used", async () => {
  const { dir, h } = await store();
  const o = { root: dir, cwd: null, journal };
  // run A: done, used tdd + review-slice (MCP flow_finish skills), one accepted and one pending lesson
  await callFlowTool(h, "flow_start", { run_id: "run-aaaa01", preset: "build", host: "claude-code" }, o);
  const fin = await callFlowTool(h, "flow_finish", { run_id: "run-aaaa01", outcome: "done", skills: ["tdd", "review-slice", "tdd"] }, o);
  for (const l of fin.split("\n")) onGrammar(l);
  assert.match(fin, /^flow-skill: used tdd run-aaaa01$/m);
  lesson(h, "run-aaaa01", "Run the narrowest test first.", "active", "review");
  lesson(h, "run-aaaa01", "Pending lesson text.", "active", null);
  // run B: braked and stopped, used tdd (the shell's finish --skill)
  R.startRun(h, { run_id: "run-bbbb02", preset: "critique", host: "codex" });
  for (let i = 0; i < 10; i++) R.stepRun(h, { run_id: "run-bbbb02", kind: "round" });
  const lines = [];
  assert.equal(await runsMain(["finish", "run-bbbb02", "stopped", "--skill", "tdd"], { out: (l) => lines.push(l), root: dir, cwd: dir, handle: h, journal }), 0);
  assert.ok(lines.includes("flow-skill: used tdd run-bbbb02"), lines.join("\n"));
  lesson(h, "run-bbbb02", "A rejected lesson.", "rejected", null);
  // run C: dropped, used a plugin skill only (flows skills use)
  R.startRun(h, { run_id: "run-cccc03", preset: "build", host: "codex" });
  await R.finishRun(h, { run_id: "run-cccc03", outcome: "dropped", journal });
  const l2 = [];
  assert.equal(await skillsMain(["use", "run-cccc03", "superpowers:brainstorm"], { out: (l) => l2.push(l), cwd: dir, handle: h }), 0);
  // run D: still running, used tdd
  R.startRun(h, { run_id: "run-dddd04", preset: "build", host: "codex" });
  S.recordSkillUses(h, { run_id: "run-dddd04", skills: ["tdd"] });
  // a lesson of a run that didn't use tdd never counts for it
  lesson(h, "run-cccc03", "Unrelated accepted lesson.", "active", "review");

  const tdd = S.skillEvidence(h, "tdd");
  assert.deepEqual(
    { runs: tdd.runs, done: tdd.done, stopped: tdd.stopped, dropped: tdd.dropped, running: tdd.running, braked: tdd.braked, a: tdd.lessonsAccepted, p: tdd.lessonsPending, r: tdd.lessonsRejected },
    { runs: 3, done: 1, stopped: 1, dropped: 0, running: 1, braked: 1, a: 1, p: 1, r: 1 },
  );
  assert.deepEqual(tdd.accepted.map((a) => a.text), ["Run the narrowest test first."]);
  const rs = S.skillEvidence(h, "review-slice");
  assert.equal(rs.runs, 1);
  assert.equal(rs.lessonsAccepted, 1);
  const plug = S.skillEvidence(h, "superpowers:brainstorm");
  assert.deepEqual([plug.runs, plug.dropped, plug.lessonsAccepted], [1, 1, 1]);
  assert.deepEqual(S.skillEvidence(h, "never-used").runs, 0);
  // the evidence lines (MCP flow_runs with skill, the shell's evidence) are the same and on grammar
  const viaTool = await callFlowTool(h, "flow_runs", { skill: "tdd" }, o);
  const l3 = [];
  await skillsMain(["evidence", "tdd"], { out: (l) => l3.push(l), cwd: dir, handle: h });
  assert.equal(viaTool, l3.join("\n"));
  for (const l of l3) onGrammar(l);
  assert.match(l3[0], /^flow-skill: tdd runs=3 done=1 stopped=1 dropped=0 running=1 braked=1 lessons-accepted=1 lessons-pending=1 lessons-rejected=1$/);
  // a later review decision changes the attribution (it is joined, not copied)
  h.run("UPDATE learnings SET accepted_by = 'review' WHERE text = 'Pending lesson text.'");
  assert.equal(S.skillEvidence(h, "tdd").lessonsAccepted, 2);
});

test("skill.use refuses bad names, unknown runs and too many skills; a bad name never finishes the run", async () => {
  const { dir, h } = await store();
  const o = { root: dir, cwd: null, journal };
  R.startRun(h, { run_id: "run-eeee05", preset: "build", host: "codex" });
  assert.equal(await callFlowTool(h, "flow_finish", { run_id: "run-eeee05", outcome: "done", skills: ["../etc"] }, o), "flow-error: bad-skill");
  assert.equal(h.get("SELECT finished_at FROM flow_runs WHERE run_id = 'run-eeee05'").finished_at, null);
  assert.throws(() => S.recordSkillUses(h, { run_id: "run-nope99", skills: ["tdd"] }), /no-run/);
  assert.throws(() => S.recordSkillUses(h, { run_id: "run-eeee05", skills: Array.from({ length: 17 }, (_, i) => `s${i}`) }), /too-many-skills/);
  assert.throws(() => S.recordSkillUses(h, { run_id: "run-eeee05", skills: ["Has Space"] }), /bad-skill/);
  const lines = [];
  assert.equal(await skillsMain(["use", "run-eeee05"], { out: (l) => lines.push(l), cwd: dir, handle: h }), 2);
  assert.deepEqual(lines, ["flow-error: bad-args"]);
});

// ---------------------------------------------------------------- /flow:evolve proposals

async function withEvidence(skill) {
  const { dir, h } = await store();
  R.startRun(h, { run_id: `run-${skill}`.slice(0, 40), preset: "build", host: "claude-code" });
  await R.finishRun(h, { run_id: `run-${skill}`.slice(0, 40), outcome: "stopped", journal });
  S.recordSkillUses(h, { run_id: `run-${skill}`.slice(0, 40), skills: [skill] });
  return { dir, h };
}

test("proposing needs evidence and the user's own skill, and writes only a proposal file (no skill folder)", async () => {
  const { dir, h } = await store();
  const work = path.join(HOME, "work-a");
  fs.mkdirSync(work, { recursive: true });
  userSkill("alpha");
  const qdir = path.join(HOME, "queue-a");
  const call = (args) => callFlowTool(h, "flow_evolve", args, { root: dir, cwd: work, journal, proposedDir: qdir });
  assert.match(await call({ skill: "alpha", draft: SKILL("alpha", "2. Run the narrowest test.\n") }), /^flow-evolve: not proposed: No finished flows run used alpha/);
  assert.match(await call({ skill: "ghost", draft: SKILL("ghost") }), /not proposed: No user skill named ghost/);
  R.startRun(h, { run_id: "run-alpha1", preset: "build", host: "claude-code" });
  await R.finishRun(h, { run_id: "run-alpha1", outcome: "done", journal });
  S.recordSkillUses(h, { run_id: "run-alpha1", skills: ["alpha"] });
  assert.match(await call({ skill: "alpha", draft: SKILL("alpha") }), /nothing to propose/, "an unchanged copy is refused");
  assert.match(await call({ skill: "alpha", draft: SKILL("alpha", "token sk-ant-api03-" + "A".repeat(90) + "\n") }), /secret/);
  const before = listDir(path.join(HOME, ".claude", "skills"));
  const line = await call({ skill: "alpha", draft: SKILL("alpha", "2. Run the narrowest test.\n") });
  assert.match(line, /^flow-evolve: proposed alpha-v2 from alpha \(saved for review; nothing written to your skills: .+ review\)$/);
  assert.deepEqual(listDir(path.join(HOME, ".claude", "skills")), before, "no skill folder was written");
  const files = listDir(qdir);
  assert.equal(files.length, 1);
  const parsed = C.parseCopyProposal(fs.readFileSync(path.join(qdir, files[0]), "utf8"));
  assert.equal(parsed.meta.copy, "alpha-v2");
  assert.match(parsed.body, /^---\nname: alpha-v2\n/, "the copy carries its own name");
  assert.match(fs.readFileSync(path.join(qdir, files[0]), "utf8"), /flow-skill: alpha runs=1 done=1/);
  // a tampered proposal is damaged
  fs.writeFileSync(path.join(qdir, "t.md"), fs.readFileSync(path.join(qdir, files[0]), "utf8").replace("narrowest", "widest"));
  assert.equal(C.parseCopyProposal(fs.readFileSync(path.join(qdir, "t.md"), "utf8")).error, C.COPY_TEXTS.damaged);
  // the plugin skills (a name with ':') are not the user's: the tool schema refuses them
  const evolve = FLOW_TOOLS.find((t) => t.name === "flow_evolve");
  assert.doesNotMatch("superpowers:brainstorm", new RegExp(evolve.inputSchema.properties.skill.pattern));
});

test("no write without review: refused from the agent's shell and without a terminal; a wrong confirmation writes nothing", async () => {
  const { h } = await withEvidence("beta");
  userSkill("beta");
  const work = path.join(HOME, "work-b");
  fs.mkdirSync(work, { recursive: true });
  const cli = [];
  assert.equal(await skillsMain(["propose", "beta", "--file", "draft.md"], { out: (l) => cli.push(l), cwd: work, handle: h }), 2, "a missing draft file");
  fs.writeFileSync(path.join(work, "draft.md"), SKILL("beta", "2. Prove it.\n"));
  assert.equal(await skillsMain(["propose", "beta", "--file", "draft.md"], { out: (l) => cli.push(l), cwd: work, handle: h }), 0, cli.join("\n"));
  const q = globalProposedDir();
  const file = listDir(q).find((f) => f.includes("skill-copy-beta-v2"));
  assert.ok(file, listDir(q).join(","));
  const dst = path.join(HOME, ".claude", "skills", "beta-v2");

  // the agent's own shell: the guard refuses, before anything is shown as accepted
  let r = reviewIO(["a", "accept"]);
  assert.equal(await runInteractiveReview({ cwd: work, io: r.io, out: r.out, isTTY: () => true, env: { AD_TOOL_SHELL: "1" }, accept: file }), 2);
  assert.equal(fs.existsSync(dst), false);
  r = reviewIO(["a", "accept"]);
  assert.equal(await runInteractiveReview({ cwd: work, io: r.io, out: r.out, isTTY: () => true, env: { AD_TOOL_SHELL: "1" }, proposals: true }), 2);
  assert.equal(fs.existsSync(dst), false);
  // no terminal: listing only
  r = reviewIO(["a", "accept"]);
  assert.equal(await runInteractiveReview({ cwd: work, io: r.io, out: r.out, isTTY: () => false, env: {}, proposals: true }), 0);
  assert.equal(fs.existsSync(dst), false);
  // a terminal, but the user doesn't type accept
  r = reviewIO(["a", "yes", "q"]);
  assert.equal(await runInteractiveReview({ cwd: work, io: r.io, out: r.out, isTTY: () => true, env: {}, proposals: true }), 0, r.lines.join("\n"));
  assert.equal(fs.existsSync(dst), false);
  assert.ok(r.lines.some((l) => /beta stays as it is/.test(l)), "the review says the original stays");
  assert.ok(fs.existsSync(path.join(q, file)), "still queued");
  fs.rmSync(path.join(q, file));
});

test("new-copy semantics: accepting writes <skill>-v2 beside the original, which stays byte for byte; never overwrites", async () => {
  const { h } = await withEvidence("gamma");
  const src = userSkill("gamma");
  fs.writeFileSync(path.join(src, "notes.md"), "supporting file\n");
  const original = fs.readFileSync(path.join(src, "SKILL.md"), "utf8");
  const work = path.join(HOME, "work-c");
  fs.mkdirSync(work, { recursive: true });
  const draft = SKILL("gamma", "2. Stop when a check can't run.\n");
  const p = await C.proposeCopy({ skill: "gamma", draft, evidence: S.skillEvidence(h, "gamma"), lines: S.evidenceLines(S.skillEvidence(h, "gamma")), cwd: work, dir: globalProposedDir() });
  assert.ok(p.ok, p.text);
  const r = reviewIO(["a", "accept", "q"]);
  assert.equal(await runInteractiveReview({ cwd: work, io: r.io, out: r.out, isTTY: () => true, env: {}, proposals: true }), 0, r.lines.join("\n"));
  assert.match(r.lines.join("\n"), /^\+2\. Stop when a check can't run\.$/m, "the user read the change before accepting");
  const dst = path.join(HOME, ".claude", "skills", "gamma-v2");
  assert.equal(fs.readFileSync(path.join(dst, "SKILL.md"), "utf8"), draft.replace("name: gamma", "name: gamma-v2"));
  assert.equal(fs.readFileSync(path.join(dst, "notes.md"), "utf8"), "supporting file\n", "the skill's other files come along");
  assert.equal(fs.readFileSync(path.join(src, "SKILL.md"), "utf8"), original, "the original is unchanged");
  assert.equal(fs.existsSync(p.file), false, "the proposal was filed");
  // the next proposal for the same skill names the next free copy
  const p2 = await C.proposeCopy({ skill: "gamma", draft, evidence: S.skillEvidence(h, "gamma"), lines: [], cwd: work, dir: path.join(HOME, "queue-c") });
  assert.equal(p2.copy, "gamma-v3");
  // a folder that appeared after proposing is never overwritten
  fs.mkdirSync(path.join(HOME, ".claude", "skills", "gamma-v3"));
  fs.writeFileSync(path.join(HOME, ".claude", "skills", "gamma-v3", "SKILL.md"), "mine\n");
  const res = await C.applyCopy(p2.file, { cwd: work });
  assert.equal(res.ok, false);
  assert.match(res.text, /already exists/);
  assert.equal(fs.readFileSync(path.join(HOME, ".claude", "skills", "gamma-v3", "SKILL.md"), "utf8"), "mine\n");
});

test("never a plugin-cache path, and never the project's repo (D7)", async () => {
  // a user-level skills folder that is a link into a plugin cache
  const fakeHome = path.join(HOME, "home-plugin");
  const cache = path.join(fakeHome, ".claude", "plugins", "cache", "mkt", "plug", "1.0.0", "skills");
  fs.mkdirSync(cache, { recursive: true });
  fs.symlinkSync(cache, path.join(fakeHome, ".claude", "skills"), "dir");
  const d = C.copyDestination("delta-v2", { home: fakeHome });
  assert.equal(d.ok, false);
  assert.match(d.text, /plugin cache/);
  // a skill that lives in a plugin cache is not the user's (not found, so never a base)
  fs.mkdirSync(path.join(cache, "delta"), { recursive: true });
  fs.writeFileSync(path.join(cache, "delta", "SKILL.md"), SKILL("delta"));
  assert.equal(C.findUserSkill("delta", { home: fakeHome }), null);
  for (const p of ["/h/.claude/plugins/cache/x/skills/a", "C:\\u\\.claude\\plugins\\marketplaces\\m\\a", "/h/.claude/plugins/data/x", "/h/.codex/plugins/x"]) assert.ok(C.isPluginCache(p), p);
  for (const p of ["/h/.claude/skills/a", "/h/.agents/skills/a", "/h/code/plugins-cache-notes"]) assert.equal(C.isPluginCache(p), false, p);

  // a user-level folder that resolves into the project's repo
  const repoHome = path.join(HOME, "home-repo");
  const repo = path.join(HOME, "repo-x");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  fs.mkdirSync(path.join(repo, "skills"), { recursive: true });
  fs.mkdirSync(path.join(repoHome, ".claude"), { recursive: true });
  fs.symlinkSync(path.join(repo, "skills"), path.join(repoHome, ".claude", "skills"), "dir");
  const r = C.copyDestination("delta-v2", { home: repoHome, cwd: path.join(repo) });
  assert.equal(r.ok, false);
  assert.match(r.text, /D7/);
  // the plain user-level folders are fine, for both hosts
  const plain = path.join(HOME, "home-plain");
  assert.equal(C.copyDestination("delta-v2", { home: plain, cwd: repo }).dst, path.join(plain, ".claude", "skills", "delta-v2"));
  assert.equal(C.copyDestination("delta-v2", { home: plain, host: "codex", cwd: repo }).dst, path.join(plain, ".agents", "skills", "delta-v2"));
});
