// F3, the user's own skills (plugin-skills-workflows 05 §F3, 03 §6). Done-when: a scan never
// reads past the frontmatter; the index is opt-in (off by default, `scan` refused from the
// agent's shell, nothing hinted without it); prompt.submit's hint stays within the hook's budget
// (hook-latency.test.mjs: 250 / 350 / 900 ms on Linux / macOS / Windows); doctor overlap goldens.
// Temp folders only: no real home, ad root or terminal.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { flowsMain } from "../src/flows/cli.mjs";
import { HOOK_PATH } from "../src/hooks/routes.mjs";
import * as U from "../src/flows/user-skills.mjs";

const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ad-flows-skills-")));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }));
let n = 0;
const fresh = () => {
  const dir = path.join(TMP, `t${++n}`);
  const home = path.join(dir, "home");
  const root = path.join(home, ".agent-daemon");
  const project = path.join(dir, "proj");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  return { dir, home, root, project, env: { HOME: home, USERPROFILE: home, AD_ROOT: root, PATH: process.env.PATH } };
};
const NOW = new Date("2026-12-05T10:00:00Z");
const TOKEN = async () => ({ token: { test: true } });
const isTok = (t) => Boolean(t?.test);
async function run(argv, t, o = {}) {
  const lines = [];
  const code = await flowsMain(argv, { out: (l) => lines.push(String(l)), env: t.env, home: t.home, root: t.root, isTTY: () => true, now: NOW, cwd: t.project, isToken: isTok, ...o });
  return { code, lines, text: lines.join("\n") };
}
const BODY_SECRET = "BODY-SENTINEL-do-not-index";
function skill(base, name, fm, body = `# ${name}\n\n${BODY_SECRET}\n`) {
  fs.mkdirSync(path.join(base, name), { recursive: true });
  fs.writeFileSync(path.join(base, name, "SKILL.md"), fm === null ? body : `---\n${fm}\n---\n${body}`);
}
function seed(t) {
  const user = path.join(t.home, ".claude", "skills");
  skill(user, "my-debugger", "name: my-debugger\ndescription: Debug a crash or a failing build, triage the error and diagnose the root cause");
  skill(user, "pr-shipper", 'name: pr-shipper\ndescription: "Ship it: commit, push and open the release PR"');
  skill(user, "plan", "name: plan\ndescription: >\n  My own planning notes\n  for big features");
  skill(user, "flow-retro", "name: flow-retro\ndescription: a retro");
  skill(user, "Bad Name!", "name: Bad Name!\ndescription: refused");
  skill(user, "nofm", null, `# no frontmatter\n${BODY_SECRET}\n`);
  skill(path.join(t.project, ".claude", "skills"), "repo-tests", "name: repo-tests\ndescription: Write a failing test first, tdd for this repo's tests");
}

test("readFrontmatter: stops at the closing line; at most one read past it; the body never parsed", () => {
  const t = fresh();
  const file = path.join(t.dir, "SKILL.md");
  const fm = "---\nname: big\ndescription: a skill with a huge body\n---\n";
  fs.writeFileSync(file, fm + `${BODY_SECRET}\n`.repeat(100_000));
  let bytes = 0;
  let maxEnd = 0;
  const fsx = { ...fs, readSync: (fd, b, off, len, pos) => {
    const r = fs.readSync(fd, b, off, len, pos);
    bytes += r;
    maxEnd = Math.max(maxEnd, pos + r);
    return r;
  } };
  const text = U.readFrontmatter(file, { fsx });
  assert.equal(text, "name: big\ndescription: a skill with a huge body");
  assert.ok(maxEnd <= Buffer.byteLength(fm) + U.CHUNK, `read to byte ${maxEnd}`);
  assert.ok(bytes < 2 * U.CHUNK);
  // No frontmatter: one read, nothing kept.
  fs.writeFileSync(file, `# title\n${BODY_SECRET}\n`.repeat(1000));
  bytes = 0;
  assert.equal(U.readFrontmatter(file, { fsx }), null);
  assert.ok(bytes <= U.CHUNK);
  // An unclosed block stops at FM_MAX.
  fs.writeFileSync(file, "---\nname: x\n" + "y: z\n".repeat(10_000));
  bytes = 0;
  assert.equal(U.readFrontmatter(file, { fsx }), null);
  assert.ok(bytes <= U.FM_MAX);
});

test("scan: names and descriptions only, from the user's and the project's folders", () => {
  const t = fresh();
  seed(t);
  const idx = U.scanSkills({ home: t.home, env: t.env, project: t.project, now: NOW });
  assert.deepEqual(idx.user.map((s) => s.name), ["flow-retro", "my-debugger", "plan", "pr-shipper"]);
  assert.equal(idx.user.find((s) => s.name === "plan").description, "My own planning notes for big features");
  assert.equal(idx.user.find((s) => s.name === "pr-shipper").description, "Ship it: commit, push and open the release PR");
  assert.deepEqual(idx.projects[path.resolve(t.project)].map((s) => s.name), ["repo-tests"]);
  assert.ok(!JSON.stringify(idx).includes(BODY_SECRET.toLowerCase()) && !JSON.stringify(idx).includes(BODY_SECRET));
});

test("opt-in: off by default; scan refused from the agent's shell and without a terminal; off removes it", async () => {
  const t = fresh();
  seed(t);
  assert.match((await run(["skills"], t)).text, /skills index: off/);
  assert.equal((await run(["skills", "suggest"], t)).code, 1);
  const agent = await run(["skills", "scan"], { ...t, env: { ...t.env, AD_TOOL_SHELL: "1" } }, { token: TOKEN });
  assert.equal(agent.code, 1);
  assert.match(agent.text, /Nothing changed/);
  assert.equal((await run(["skills", "scan"], t, { token: TOKEN, isTTY: () => false })).code, 1);
  assert.equal((await run(["skills", "scan"], t, { token: async () => ({ refused: "no" }) })).code, 1);
  assert.ok(!fs.existsSync(U.indexPath(t.root)));
  assert.equal(U.skillHintContext({ cwd: t.project, prompt: "debug the crash in the failing build and diagnose the error" }, { root: t.root }), null);
  const ok = await run(["skills", "scan"], t, { token: TOKEN });
  assert.equal(ok.code, 0, ok.text);
  assert.match(ok.text, /4 of yours, 1 in this project/);
  assert.equal(fs.statSync(U.indexPath(t.root)).mode & 0o077, process.platform === "win32" ? fs.statSync(U.indexPath(t.root)).mode & 0o077 : 0);
  assert.match((await run(["skills"], t)).text, /skills index: on \(scanned 2026-12-05\)/);
  assert.match((await run(["skills", "off"], t)).text, /removed/);
  assert.ok(!fs.existsSync(U.indexPath(t.root)));
  assert.equal((await run(["skills", "bogus"], t)).code, 1);
});

test("bind suggestions: slots matched on name and description", async () => {
  const t = fresh();
  seed(t);
  U.writeIndex(t.root, U.scanSkills({ home: t.home, env: t.env, project: t.project, now: NOW }));
  const r = await run(["skills", "suggest"], t);
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines, [
    "plan: plan   (flows bind plan plan)",
    "tdd: repo-tests   (flows bind tdd repo-tests)",
    "debug: my-debugger   (flows bind debug my-debugger)",
    "finish: pr-shipper   (flows bind finish pr-shipper)",
  ]);
});

test("hints: names only, from the index; none for short prompts or 'don't use skills'", () => {
  const t = fresh();
  seed(t);
  U.writeIndex(t.root, U.scanSkills({ home: t.home, env: t.env, project: t.project, now: NOW }));
  const h = U.skillHintContext({ cwd: t.project, prompt: "the build crashes, please debug and diagnose the error" }, { root: t.root });
  assert.equal(h, "flows: your own skill `my-debugger` may fit this prompt (matched on name and description from your local skills index; use only if it helps).");
  assert.ok(!h.includes("triage the error"));
  assert.equal(U.skillHintContext({ cwd: t.project, prompt: "debug crash" }, { root: t.root }), null);
  assert.equal(U.skillHintContext({ cwd: t.project, prompt: "don't use skills: debug the crash and diagnose the error" }, { root: t.root }), null);
  // The project's skills only in that project.
  const tdd = "write a failing test first for these tests, tdd style";
  assert.match(U.skillHintContext({ cwd: t.project, prompt: tdd }, { root: t.root }) ?? "", /repo-tests/);
  assert.doesNotMatch(U.skillHintContext({ cwd: t.dir, prompt: tdd }, { root: t.root }) ?? "", /repo-tests/);
});

test("doctor overlap goldens", async () => {
  const t = fresh();
  seed(t);
  const index = U.scanSkills({ home: t.home, env: t.env, project: t.project, now: NOW });
  assert.deepEqual(U.overlapRows({ index, project: t.project, names: await U.flowsNames() }), [
    { code: "flows.skill-overlap", ok: true, note: "your user skill flow-retro (claude) duplicates the name of the flows block retro: the plugin's is /flow:retro; type that to be sure which one runs" },
    { code: "flows.skill-overlap", ok: true, note: "your user skill plan (claude) shares its name with the flows block plan: the plugin's is /flow:plan; type that to be sure which one runs" },
  ]);
  assert.deepEqual(U.overlapRows({ index: null, names: await U.flowsNames() }), []);
});

// prompt.submit through bin/hook.mjs: the hint's added cost is the hook with a 500-skill index
// minus the hook with none, spawned alike and alternated. It must fit in a small share of the
// hook's budget (hook-latency.test.mjs: 250 / 350 / 900 ms on Linux / macOS / Windows); HINT_SHARE
// is a fifth of the budget's work part (strict); inside the parallel suite the whole work part.
const OS = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
const BUDGET_MS = { linux: 250, macos: 350, windows: 900 }[OS];
const FLOOR_REF_MS = { linux: 45, macos: 60, windows: 220 }[OS];
const HINT_SHARE = (BUDGET_MS - FLOOR_REF_MS) / 5;
test("hint latency: a 500-skill index adds little to prompt.submit", () => {
  const t = fresh();
  const user = path.join(t.home, ".claude", "skills");
  for (let i = 0; i < U.MAX_SKILLS; i++) skill(user, `skill-${i}`, `name: skill-${i}\ndescription: helper number ${i} for deploys, migrations, reviews and release notes of service ${i}`);
  skill(user, "my-debugger", "name: my-debugger\ndescription: Debug a crash, triage the error and diagnose the root cause");
  U.writeIndex(t.root, U.scanSkills({ home: t.home, env: t.env, project: t.project, now: NOW }));
  const bare = path.join(t.dir, "bare-root");
  fs.mkdirSync(bare);
  const env = { ...t.env, AD_HOOK_HOST: "claude" };
  for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "CLAUDE_PROJECT_DIR", "AD_MEMORY_DB"]) delete env[k];
  const payload = JSON.stringify({ session_id: "s", cwd: t.project, hook_event_name: "UserPromptSubmit", prompt: "the build crashes, please debug and diagnose the error" });
  const time = (root) => {
    const t0 = process.hrtime.bigint();
    const r = spawnSync(process.execPath, [HOOK_PATH, "prompt.submit"], { input: payload, env: { ...env, AD_ROOT: root }, encoding: "utf8", timeout: 60_000, windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return { ms: Number(process.hrtime.bigint() - t0) / 1e6, out: r.stdout };
  };
  assert.match(time(t.root).out, /my-debugger/);
  assert.doesNotMatch(time(bare).out, /my-debugger/);
  const h = [];
  const f = [];
  for (let i = 0; i <= 9; i++) {
    const a = time(t.root).ms;
    const b = time(bare).ms;
    if (i) h.push(a), f.push(b);
  }
  const p50 = (xs) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];
  const added = p50(h) - p50(f);
  if (process.env.AD_FLOWS_LATENCY_REPORT === "1") console.log(`prompt.submit (${OS}): p50 ${p50(h).toFixed(1)} ms with the index, ${p50(f).toFixed(1)} without; added ${added.toFixed(1)} ms (share ${HINT_SHARE} ms)`);
  // Strict (AD_HOOK_LATENCY=strict, run alone): the share. In the parallel suite, whose bursts the
  // alternation can't cancel at this size, the hook's whole work budget.
  const limit = process.env.AD_HOOK_LATENCY === "strict" ? HINT_SHARE : BUDGET_MS - FLOOR_REF_MS;
  assert.ok(added <= limit, `the hint adds ${added.toFixed(1)} ms > ${limit}`);
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 100; i++) U.skillHintContext({ cwd: t.project, prompt: "the build crashes, please debug and diagnose the error" }, { root: t.root });
  const each = Number(process.hrtime.bigint() - t0) / 1e6 / 100;
  if (process.env.AD_FLOWS_LATENCY_REPORT === "1") console.log(`skillHintContext in process: ${each.toFixed(2)} ms per call`);
  assert.ok(each < HINT_SHARE, `${each} ms per hint`);
});

test("review: a FIFO skill doesn't hang the scan; the index stays readable at its caps", () => {
  const t = fresh();
  const user = path.join(t.home, ".claude", "skills");
  if (process.platform !== "win32") {
    fs.mkdirSync(path.join(user, "fifo"), { recursive: true });
    spawnSync("mkfifo", [path.join(user, "fifo", "SKILL.md")]);
  }
  const long = Array.from({ length: 80 }, (_, i) => `word${i}x`).join(" ");
  for (let i = 0; i < U.MAX_SKILLS; i++) skill(user, `s-${i}`, `name: s-${i}\ndescription: ${long}`);
  let idx = U.scanSkills({ home: t.home, env: t.env, now: NOW });
  for (let p = 0; p < U.MAX_PROJECTS + 3; p++) {
    const proj = path.join(t.dir, `p${p}`);
    skill(path.join(proj, ".claude", "skills"), "local", "name: local\ndescription: x");
    idx = U.scanSkills({ home: t.home, env: t.env, project: proj, now: NOW, previous: idx });
  }
  assert.equal(Object.keys(idx.projects).length, U.MAX_PROJECTS);
  assert.ok(!idx.user.some((s) => s.name === "fifo"));
  U.writeIndex(t.root, idx);
  const back = U.readIndex(t.root);
  assert.ok(back && back.user.length === U.MAX_SKILLS);
});
