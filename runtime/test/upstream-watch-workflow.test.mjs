// M1 weekly watch: upstream-watch.yml runs weekly and on demand with nothing
// but `issues: write`, and its script diffs the committed baseline, survives
// network failures, honours robots.txt, and keeps ONE issue. All offline: every
// request goes to an injected fetch.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MARKER, SOURCES, STATE_PATH, USER_AGENT, diff, fetchAll, fileIssue, issueBody, main, normalize, robotsDisallows, snapshot, updatedState,
} from "../scripts/upstream-watch.mjs";

const BOT_USER = { login: "github-actions[bot]" };
const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILE = path.resolve(RUNTIME, "..", ".github", "workflows", "upstream-watch.yml");
const text = fs.readFileSync(FILE, "utf8").replace(/\r\n/g, "\n");

const SRC = [
  { id: "a", why: "page a", url: "https://a.example/docs/a" },
  { id: "b", why: "page b", url: "https://b.example/rel", kind: "releases" },
];
const HTML_A = "<html><head><title>x</title></head><body><script>var t=Date.now()</script><h1>Hooks</h1><p>PreToolUse &amp; PostToolUse</p></body></html>";
const REL_B = JSON.stringify([{ tag_name: "v1.1", name: "1.1", published_at: "2026-12-01", assets: [{ download_count: 5 }] }]);

// A fake network: a map of url → body / status / thrown error; records calls.
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init });
    const r = routes[url];
    if (r instanceof Error) throw r;
    if (r === undefined) return { ok: false, status: 404, text: async () => "", json: async () => ({}) };
    const { status = 200, body = r } = typeof r === "object" && "status" in r ? r : {};
    const s = typeof body === "string" ? body : JSON.stringify(body);
    return { ok: status < 300, status, text: async () => s, json: async () => JSON.parse(s) };
  };
  fn.calls = calls;
  return fn;
}

test("workflow: weekly schedule and manual dispatch", () => {
  assert.match(text, /\non:\n {2}schedule:\n {4}- cron: "\d+ \d+ \* \* \d"/);
  assert.match(text, /\n {2}workflow_dispatch:/);
});

test("workflow: issues write is the only permission, no secret but the run's token", () => {
  const perms = text.match(/\npermissions:\n((?: {2}.*\n)+)/);
  assert.ok(perms, "top-level permissions block");
  assert.equal(perms[1].trim(), "issues: write");
  assert.equal((text.match(/permissions:/g) || []).length, 1, "no job-level permissions widen it");
  const secrets = [...text.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(secrets)], ["GITHUB_TOKEN"]);
  assert.match(text, /persist-credentials: false/);
  assert.match(text, /node runtime\/scripts\/upstream-watch\.mjs\n?$/);
  const jobs = text.slice(text.indexOf("\njobs:"));
  assert.doesNotMatch(jobs, /--update|git push|git commit/);
});

test("the reviewed list covers the plan's sources, all public https", () => {
  const ids = SOURCES.map((s) => s.id);
  for (const want of ["mcp-spec-changelog", "claude-code-changelog", "claude-code-hooks", "engine-releases", "engine-hooks", "claude-models"]) assert.ok(ids.includes(want), want);
  assert.equal(new Set(ids).size, ids.length);
  for (const s of SOURCES) { assert.match(s.url, /^https:\/\//); assert.ok(s.why); }
  assert.doesNotMatch(USER_AGENT, /@|https?:/i, "generic client name, no contact details");
});

test("committed baseline has an entry for every source", () => {
  const state = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  for (const s of SOURCES) assert.match(state.sources[s.id]?.hash || "", /^[0-9a-f]{64}$/, s.id);
});

test("normalize: tags, scripts and entities out; releases keep tag, name, date", () => {
  assert.deepEqual(normalize(HTML_A), ["Hooks", "PreToolUse & PostToolUse"]);
  assert.deepEqual(normalize(REL_B, "releases"), ["v1.1 | 1.1 | 2026-12-01"]);
  assert.deepEqual(normalize("not json", "releases"), []);
  assert.deepEqual(normalize("# Log\n\n## 2.0\n-  new   hook\n"), ["# Log", "## 2.0", "- new hook"]);
});

test("robots.txt: only the * group's Disallow rules count", () => {
  const dis = robotsDisallows("User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /private\nAllow: /\n# Disallow: /docs\n");
  assert.deepEqual(dis, ["/private"]);
});

test("fetchAll: one request per source plus robots once per host, generic UA", async () => {
  const f = fakeFetch({ "https://a.example/docs/a": HTML_A, "https://b.example/rel": REL_B });
  const res = await fetchAll({ sources: SRC, fetchImpl: f });
  assert.deepEqual(f.calls.map((c) => c.url), ["https://a.example/robots.txt", "https://a.example/docs/a", "https://b.example/robots.txt", "https://b.example/rel"]);
  for (const c of f.calls) assert.equal(c.init.headers["user-agent"], USER_AGENT);
  assert.ok(res.every((r) => r.snap));
});

test("fetchAll: failures, 429 and robots disallow are reported, never thrown", async () => {
  const f = fakeFetch({
    "https://a.example/robots.txt": "User-agent: *\nDisallow: /docs\n",
    "https://b.example/rel": { status: 429, body: "slow down" },
  });
  const res = await fetchAll({ sources: SRC, fetchImpl: f });
  assert.match(res[0].error, /robots/);
  assert.match(res[1].error, /HTTP 429.*not retried/);
  assert.ok(!f.calls.some((c) => c.url === "https://a.example/docs/a"), "disallowed page not fetched");
  const down = fakeFetch({ "https://b.example/robots.txt": new Error("ECONNRESET"), "https://b.example/rel": REL_B });
  const res3 = await fetchAll({ sources: SRC.slice(1), fetchImpl: down });
  assert.match(res3[0].error, /robots/, "unreachable robots.txt means stay off (RFC 9309)");
  assert.equal(down.calls.length, 1);
  const res2 = await fetchAll({ sources: SRC.slice(0, 1), fetchImpl: fakeFetch({ "https://a.example/docs/a": new TypeError("fetch failed") }) });
  assert.match(res2[0].error, /fetch failed/);
});

test("diff: unchanged drops out, changed lists added lines, new and failed are flagged", () => {
  const oldLines = ["# Log", "## 1.0", "- old"];
  const state = { sources: { a: snapshot(oldLines), gone: snapshot(["x"]) } };
  const results = [
    { source: SRC[0], lines: ["# Log", "## 1.1", "- new hook", "## 1.0", "- old"], snap: snapshot(["# Log", "## 1.1", "- new hook", "## 1.0", "- old"]) },
    { source: SRC[1], lines: ["v1"], snap: snapshot(["v1"]) },
    { source: { id: "c", url: "https://c.example", why: "c" }, error: "HTTP 500" },
  ];
  const d = diff(state, results);
  assert.deepEqual(d.changed.map((c) => [c.id, c.isNew, c.added, c.removed]), [["a", false, 2, 0], ["b", true, 1, 0]]);
  assert.deepEqual(d.changed[0].sample, ["## 1.1", "- new hook"]);
  assert.deepEqual(d.failed.map((f) => f.id), ["c"]);
  assert.deepEqual(diff({ sources: { a: snapshot(oldLines) } }, [{ source: SRC[0], lines: oldLines, snap: snapshot(oldLines) }]).changed, []);

  const next = updatedState(state, results);
  assert.deepEqual(Object.keys(next.sources).sort(), ["a", "b"], "failed keeps nothing it never had; delisted sources drop");
});

test("issue body: marker, links, samples, failures, next steps", () => {
  const body = issueBody({
    changed: [{ id: "a", url: "https://a.example/docs/a", why: "page a", isNew: false, added: 2, removed: 1, sample: ["use `x`"] }],
    failed: [{ id: "c", url: "https://c.example", error: "HTTP 500" }],
  }, { runUrl: "https://github.com/o/r/actions/runs/1" });
  assert.ok(body.startsWith(MARKER));
  assert.match(body, /\*\*\[a\]\(https:\/\/a\.example\/docs\/a\)\*\*: page a\. \+2 \/ -1 lines\./);
  assert.match(body, /`use 'x'`/, "backticks in quoted lines can't break the code span");
  assert.match(body, /## Not checked\n\n- \[c\]\(https:\/\/c\.example\): HTTP 500/);
  assert.match(body, /--update/);
  assert.match(body, /Run: https:\/\/github\.com\/o\/r\/actions\/runs\/1/);
});

test("fileIssue: updates the open watch issue, else opens one", async () => {
  const api = "https://api.github.com/repos/o/r/issues";
  const open = fakeFetch({ [`${api}?state=open&creator=github-actions%5Bbot%5D&per_page=100`]: [{ number: 3, body: "other", user: BOT_USER }, { number: 5, body: MARKER, user: { login: "someone" } }, { number: 7, body: `${MARKER}\nold`, user: BOT_USER }], [`${api}/7`]: { number: 7, html_url: "u7" } });
  assert.deepEqual(await fileIssue({ repo: "o/r", token: "t", body: "new", fetchImpl: open }), { action: "updated", number: 7, url: "u7" });
  assert.equal(open.calls[1].init.method, "PATCH");
  assert.equal(open.calls[1].init.headers.authorization, "Bearer t");

  const none = fakeFetch({ [`${api}?state=open&creator=github-actions%5Bbot%5D&per_page=100`]: [{ number: 9, body: MARKER, pull_request: {}, user: BOT_USER }], [api]: { number: 10, html_url: "u10" } });
  assert.deepEqual(await fileIssue({ repo: "o/r", token: "t", body: "new", fetchImpl: none }), { action: "opened", number: 10, url: "u10" });
  assert.equal(none.calls[1].init.method, "POST");
});

test("main: offline network exits 0 with warnings and files nothing", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-upstream-watch-"));
  try {
    const statePath = path.join(tmp, "state.json");
    fs.writeFileSync(statePath, fs.readFileSync(STATE_PATH));
    const logs = [];
    const f = fakeFetch(Object.fromEntries(SOURCES.map((s) => [s.url, new TypeError("fetch failed")])));
    const r = await main([], { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r" }, { fetchImpl: f, statePath, out: { log: (m) => logs.push(m) } });
    assert.equal(r.exit, 0);
    assert.equal(r.changed.length, 0);
    assert.equal(r.failed.length, SOURCES.length);
    assert.ok(logs.some((l) => l.startsWith("::warning::")));
    assert.ok(!f.calls.some((c) => c.url.startsWith("https://api.github.com/repos/o/r")), "no issue for failures alone");

    // --update with everything down keeps the old baseline.
    await main(["--update"], {}, { fetchImpl: f, statePath, out: { log() {} } });
    assert.deepEqual(JSON.parse(fs.readFileSync(statePath, "utf8")).sources, JSON.parse(fs.readFileSync(STATE_PATH, "utf8")).sources);

    // A GitHub error is a warning too.
    const g = fakeFetch({ [SOURCES[0].url]: "# changed page" });
    const r2 = await main([], { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r" }, { fetchImpl: g, statePath, out: { log() {} } });
    assert.equal(r2.exit, 0);
    assert.match(r2.error, /listing issues: HTTP 404/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
