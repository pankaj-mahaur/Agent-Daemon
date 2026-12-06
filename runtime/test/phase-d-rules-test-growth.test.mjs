// Phase D C2 and C3: `rules test <pattern>` replays a pattern on seeded history (read-only,
// a read to self-protection), and the report/view growth (per-agent split, rule-hit
// timeline, the repeat-mistake rate on the page) with exact-output goldens. Temp HOME only.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ad-c2c3-"));
process.env.HOME = ROOT;
process.env.USERPROFILE = ROOT;
process.env.AD_ROOT = path.join(ROOT, ".agent-daemon");
for (const k of ["AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "AD_TOOL_SHELL", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) delete process.env[k];
after(() => fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const { rulesMain } = await import("../src/memory/rules-cli.mjs");
const { verbClass } = await import("../src/hooks/self-protect.mjs");
const { hostSplit, ruleTimeline, growthLines } = await import("../src/memory/report.mjs");
const { renderViewer } = await import("../src/memory/viewer-html.mjs");
const { assertGolden } = await import("../testkit/golden.mjs");

const NOW = Date.now();

function fixture() {
  const home = path.join(ROOT, "h");
  const proj = path.join(home, "work", "shop");
  fs.mkdirSync(path.join(proj, ".git"), { recursive: true });
  return { home, proj };
}

async function seedHistory() {
  const { home, proj } = fixture();
  const slug = (await import("../src/mistakes/history.mjs")).claudeProjectSlug(proj);
  const dir = path.join(home, ".claude", "projects", slug);
  fs.mkdirSync(dir, { recursive: true });
  let i = 0;
  const line = (cmd, ageDays, cwd = proj) => JSON.stringify({ type: "assistant", cwd, timestamp: new Date(NOW - ageDays * 86_400_000).toISOString(), message: { content: [{ type: "tool_use", id: `t${++i}`, name: "Bash", input: { command: cmd } }] } });
  const lines = [
    line("npm install lodash", 1),
    line(`npm ci --token=ghp_${"a".repeat(36)}`, 2),
    line(`npm install ${path.join(home, "private", "pkg.tgz")}`, 3),
    line("pnpm install", 1),
    line("npm test", 1),
    line("npm install old", 40),
    line("npm install other-project", 1, path.join(home, "work", "other")),
  ];
  fs.writeFileSync(path.join(dir, "s1.jsonl"), lines.join("\n") + "\n");
  return { home, proj };
}

const run = async (argv, o) => {
  const lines = [];
  const code = await rulesMain(argv, { out: (l) => lines.push(l), isTTY: () => true, command: (v) => `ad ${v}`, ...o });
  return { code, lines };
};

test("rules test: replays the pattern on this project's last 30 days, dates and redacted commands, writes nothing", async () => {
  const { home, proj } = await seedHistory();
  const env = { HOME: home, USERPROFILE: home };
  const storeDir = path.join(home, ".agent-daemon");
  const r = await run(["test", "npm install|ci"], { env, home, cwd: proj, handle: { get() { throw new Error("no store read"); }, all() { throw new Error("no store read"); }, run() { throw new Error("no store write"); } } });
  assert.equal(r.code, 0, r.lines.join("\n"));
  assert.match(r.lines[0], /asks before `npm install\|ci` would have asked before 3 of 5 agent calls in this project's last 30 days\./);
  const rows = r.lines.slice(1, 4);
  const day = (d) => new Date(NOW - d * 86_400_000).toISOString().slice(0, 10);
  assert.deepEqual(rows.map((l) => l.slice(2, 12)), [day(1), day(2), day(3)], "newest first, with dates");
  assert.ok(rows.every((l) => l.includes("claude")));
  assert.ok(!r.lines.join("\n").includes("ghp_"), "a secret in a command never shows");
  assert.ok(!r.lines.join("\n").includes(path.join(home, "private")), "a full path never shows");
  assert.match(r.lines.at(-1), /^Nothing was saved\. To keep it: ad rules add <learning-id> --pattern "npm install\|ci"$/);
  assert.equal(fs.existsSync(storeDir), false, "no store, no file written");

  const b = await run(["test", "npm", "install", "--block", "--json"], { env, home, cwd: proj });
  const j = JSON.parse(b.lines[0]);
  assert.equal(j.decision, "deny");
  assert.equal(j.hits, 2);
  assert.equal(j.calls, 5);
  assert.deepEqual(j.matches.map((m) => m.host), ["claude", "claude"]);

  const blocked = await run(["test", "npm install", "--block"], { env, home, cwd: proj });
  assert.match(blocked.lines[0], /stops `npm install` would have blocked 2 of 5/);
});

test("rules test: bad patterns, ad's own commands, no history, and the agent's shell", async () => {
  const { home, proj } = fixture();
  const env = { HOME: home, USERPROFILE: home };
  assert.equal((await run(["test"], { env, home, cwd: proj })).code, 1);
  const own = await run(["test", "ad rules pause"], { env, home, cwd: proj });
  assert.equal(own.code, 1);
  assert.match(own.lines[0], /ad's own/);
  const none = await run(["test", "npm install"], { env, home, cwd: path.join(ROOT, "not-a-project"), readCalls: async () => ({ root: null, calls: [] }) });
  assert.equal(none.code, 1);
  assert.match(none.lines[0], /no agent history to replay here/);
  // From the agent's shell: a read, so it runs (no token asked).
  const agent = await run(["test", "npm install"], { env: { ...env, AD_TOOL_SHELL: "1" }, isTTY: () => false, cwd: proj, readCalls: async () => ({ root: proj, calls: [] }) });
  assert.equal(agent.code, 0);
  assert.match(agent.lines[0], /would have asked before 0 of 0 agent calls/);
});

test("self-protection classes rules test as a read; writes stay the token's", () => {
  assert.equal(verbClass("ad", ["rules", "test", "npm install|ci"]).cls, "read");
  assert.equal(verbClass("ad", ["rules", "test", "npm", "install", "--block", "--json"]).cls, "read");
  assert.equal(verbClass("pkg", ["rules", "test", "write migrations/**"]).cls, "read");
  assert.equal(verbClass("ad", ["rules", "test", "npm", "--pattern", "x"]).cls, "token");
  assert.equal(verbClass("ad", ["rules", "add", "3"]).cls, "token");
});

// ---- C3 -------------------------------------------------------------------------------

const WNOW = Date.parse("2026-11-25T12:00:00Z"); // a Wednesday in 2026-W48
const at = (s) => `${s}T10:00:00.000Z`;
const EVENTS = [
  { at: at("2026-11-24"), project: "p1", host: "claude", decision: "asked", rules: [{ id: 3 }] },
  { at: at("2026-11-23"), project: "p1", host: "codex", decision: "stopped", rules: [{ id: 3 }, { id: 7 }] },
  { at: at("2026-11-12"), project: "p1", host: "claude", decision: "asked", rules: [{ id: 7 }] },
  { at: at("2026-11-12"), project: "p2", host: "claude", decision: "asked", rules: [{ id: 9 }] },
  { at: at("2026-11-12"), project: "p1", host: "claude", decision: "passed", rules: [{ id: 3 }] },
  { at: at("2026-11-11"), decision: "self-protect", outcome: "deny", host: "claude" },
  { at: at("2026-11-11"), project: "p1", host: "bad host\u{1b}[31m", decision: "asked", rules: [{ id: 3 }] },
];
const CORR = [{ host: "claude", match_kind: "exact" }, { host: "claude", match_kind: null }, { host: "codex", match_kind: null }, { host: null, match_kind: null }];

test("hostSplit and ruleTimeline: exact numbers, this project's events only", () => {
  assert.deepEqual(hostSplit(CORR, EVENTS, { projectId: "p1", days: 30, now: WNOW }), [
    { host: "claude", corrections: 2, repeats: 1, asked: 2, stopped: 0 },
    { host: "codex", corrections: 1, repeats: 0, asked: 0, stopped: 1 },
    { host: "other", corrections: 0, repeats: 0, asked: 1, stopped: 0 },
    { host: "unknown", corrections: 1, repeats: 0, asked: 0, stopped: 0 },
  ]);
  assert.deepEqual(ruleTimeline(EVENTS, { projectId: "p1", weeks: 3, now: WNOW }), {
    weeks: ["2026-W46", "2026-W47", "2026-W48"],
    rules: [
      { id: 3, counts: [1, 0, 2], total: 3 },
      { id: 7, counts: [1, 0, 1], total: 2 },
    ],
  });
  assert.equal(ruleTimeline(EVENTS, { all: true, weeks: 3, now: WNOW }).rules.find((r) => r.id === 9).total, 1);
});

test("report growth lines: golden, numbers and rule ids only", () => {
  const r = { byHost: hostSplit(CORR, EVENTS, { projectId: "p1", days: 30, now: WNOW }), ruleTimeline: ruleTimeline(EVENTS, { projectId: "p1", weeks: 3, now: WNOW }) };
  assertGolden("report-growth.txt", growthLines(r).join("\n"));
  assert.deepEqual(growthLines({ byHost: [], ruleTimeline: { weeks: [], rules: [] } }), []);
});

test("report --share: the growth lines carry no rule text (end to end over a seeded store)", async () => {
  const ep = await import("../src/memory/episodic.mjs");
  const { reportCommand } = await import("../src/memory/report.mjs");
  const h = await ep.db();
  const key = "D--work-shop";
  h.run("INSERT INTO correction_events (ts, project_slug, source, host) VALUES (?, ?, 'hooks', 'codex')", [new Date(NOW - 86_400_000).toISOString(), key]);
  const id = await ep.insertLearning({ projectSlug: key, category: "correction", text: "never run supersecretdeploy", origin: "user" });
  const { acceptLearnings } = await import("../testkit/memory-trust.mjs");
  acceptLearnings(h, id);
  const ruleId = 5; // the event names only the rule id; the lesson text is in the store
  const events = [{ at: new Date(NOW - 3_600_000).toISOString(), project: null, host: "codex", decision: "asked", rules: [{ id: ruleId }] }];
  for (const share of [true, false]) {
    const lines = [];
    await reportCommand({ handle: h, keys: null, share, ruleEvents: events, now: NOW, out: (l) => lines.push(l) });
    const text = lines.join("\n");
    assert.match(text, /By agent/);
    assert.match(text, new RegExp(`rule ${ruleId} `));
    assert.ok(!text.includes("supersecretdeploy"), "no rule or lesson text");
    const json = [];
    await reportCommand({ handle: h, keys: null, share, json: true, ruleEvents: events, now: NOW, out: (l) => json.push(l) });
    const j = JSON.parse(json[0]);
    assert.equal(j.byHost.find((x) => x.host === "codex").asked, 1);
    assert.ok(!json[0].includes("supersecretdeploy"));
  }
  ep.closeDb();
});

test("view: the Agents and trends tab, golden fragments, escaped, no check text", () => {
  const data = {
    learnings: [],
    rules: [],
    weekly: [],
    allProjects: false,
    byHost: [{ host: "claude", corrections: 2, repeats: 1, asked: 2, stopped: 0 }],
    ruleTimeline: { weeks: ["2026-W47", "2026-W48"], rules: [{ id: 3, counts: [0, 2], total: 2 }] },
    repeatMistakes: { measurable: true, checks: 1, total: { relevant: 4, violations: 1, rate: 0.25 }, weeks: [{ week: "2026-W48", relevant: 4, violations: 1, rate: 0.25 }] },
  };
  const html = renderViewer(data, { generatedAt: "x" });
  assert.ok(html.includes('data-tab="growth">Agents and trends</button>'));
  assert.ok(html.includes("<tr><td>claude</td><td class=\"num\">2</td><td class=\"num\">1</td><td class=\"num\">2</td><td class=\"num\">0</td></tr>"));
  assert.ok(html.includes("<th>Rule</th><th>2026-W47</th><th>2026-W48</th><th>Total</th>"));
  assert.ok(html.includes("<tr><td class=\"num\">3</td><td class=\"num\">0</td><td class=\"num\">2</td><td class=\"num\">2</td></tr>"));
  assert.ok(html.includes("<p>1 of 4 relevant sessions (25%, lower is better; 1 check; this machine, every project)</p>"));
  const off = renderViewer({ ...data, repeatMistakes: { measurable: false, reason: "tool-events-off" }, byHost: [{ host: "<b>", corrections: 0, repeats: 0, asked: 0, stopped: 0 }] });
  assert.ok(off.includes("Not measured: the tool-event log is off."));
  assert.ok(off.includes("&lt;b&gt;") && !off.includes("<td><b>"));
});
