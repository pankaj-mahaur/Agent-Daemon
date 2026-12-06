#!/usr/bin/env node
// M1 weekly watch: fetch a reviewed list of public upstream pages (the MCP spec,
// both hosts' release notes and hook docs, and the model lists `tiers.json`
// maps roles onto), normalize each to text, and compare it with the committed
// baseline in upstream-watch-state.json. When something changed, open or
// update ONE GitHub issue that lists what changed, with links.
//
// Polite by design: one request per source, robots.txt read once per host and
// honoured, no retries, a generic User-Agent, nothing personal sent. A network
// failure is reported (in the log and the issue), never fatal: the job exits 0.
//
// The workflow only reads the baseline (it has `issues: write` and nothing
// else). A maintainer refreshes it after reading the issue:
//   node runtime/scripts/upstream-watch.mjs --update   # rewrite the baseline
//   git add runtime/scripts/upstream-watch-state.json  # commit, close the issue
// Other flags: --dry-run prints the issue body instead of filing it.
//
// Everything network-facing takes an injected fetch, so the tests run offline.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const STATE_PATH = path.join(HERE, "upstream-watch-state.json");
export const USER_AGENT = "upstream-watch/1.0 (weekly docs change check)";
export const MARKER = "<!-- upstream-watch -->";
export const BOT = "github-actions[bot]"; // only the job's own issue is reused
export const ISSUE_TITLE = "Upstream watch: sources changed";
const MAX_LINES = 600; // line hashes kept per source (changelogs put news first)
const SAMPLE = 5; // added lines quoted per source in the issue

// The reviewed list. Adding a source is a reviewed change: keep it public, one
// page each, and say why it matters.
export const SOURCES = [
  { id: "mcp-spec-changelog", why: "MCP spec: changes since the last revision", url: "https://modelcontextprotocol.io/specification/draft/changelog" },
  { id: "mcp-spec-versioning", why: "MCP spec: published protocol versions", url: "https://modelcontextprotocol.io/specification/versioning" },
  { id: "claude-code-changelog", why: "Claude Code release notes", url: "https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md" },
  { id: "claude-code-hooks", why: "Claude Code hook events and payloads", url: "https://code.claude.com/docs/en/hooks" },
  { id: "engine-releases", why: "engine (Codex CLI) release tags", url: "https://api.github.com/repos/openai/codex/releases?per_page=20", kind: "releases" },
  { id: "engine-hooks", why: "engine (Codex CLI) hook docs", url: "https://developers.openai.com/codex/hooks" },
  { id: "claude-models", why: "tiers.json: Claude model ids and aliases", url: "https://docs.claude.com/en/docs/about-claude/models/overview" },
  { id: "claude-code-model-config", why: "tiers.json: Claude Code model aliases", url: "https://code.claude.com/docs/en/model-config" },
  { id: "engine-models", why: "tiers.json: engine (Codex CLI) models", url: "https://developers.openai.com/codex/models" },
];

const sha = (s) => createHash("sha256").update(s).digest("hex");
const shortHash = (s) => sha(s).slice(0, 10);

// HTML and markdown to comparable lines: drop scripts, styles and tags, decode
// the common entities, collapse whitespace, drop empty lines. Release JSON
// keeps only the tag, name and date, so download counts don't read as change.
export function normalize(body, kind) {
  if (kind === "releases") {
    let list;
    try { list = JSON.parse(body); } catch { list = null; }
    if (!Array.isArray(list)) return [];
    return list.map((r) => [r.tag_name, r.name, r.published_at].filter(Boolean).join(" | "));
  }
  let t = String(body);
  if (/<html|<body|<div|<p[\s>]/i.test(t)) {
    t = t.replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr|\/pre)[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  }
  return t.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
}

export function snapshot(lines) {
  return { hash: sha(lines.join("\n")), lineCount: lines.length, lines: lines.slice(0, MAX_LINES).map(shortHash) };
}

// robots.txt: the `User-agent: *` group's Disallow prefixes (empty = allowed).
export function robotsDisallows(text) {
  const out = [];
  let inStar = false;
  let sawRule = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === "user-agent") {
      if (sawRule) { inStar = false; sawRule = false; }
      if (m[2].trim() === "*") inStar = true;
    } else {
      sawRule = true;
      if (inStar && key === "disallow" && m[2].trim()) out.push(m[2].trim());
    }
  }
  return out;
}

const robotsAllows = (disallows, url) => {
  const u = new URL(url);
  const p = u.pathname + u.search;
  return !disallows.some((d) => p.startsWith(d.replace(/\*.*$/, "")));
};

async function get(fetchImpl, url, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { headers: { "user-agent": USER_AGENT, accept: "*/*" }, signal: ctl.signal, redirect: "follow" });
    const body = await res.text();
    return { status: res.status, ok: res.ok, body };
  } finally {
    clearTimeout(timer);
  }
}

// One request per source (plus robots.txt once per host). Returns
// [{ source, snap? , lines?, error? }]; never throws for network trouble.
export async function fetchAll({ sources = SOURCES, fetchImpl = globalThis.fetch, timeoutMs = 30000, log = () => {} } = {}) {
  const robots = new Map();
  const results = [];
  const add = (r) => { results.push(r); log(`${r.source.id}: ${r.error || "ok"}`); };
  for (const source of sources) {
    const origin = new URL(source.url).origin;
    try {
      if (!robots.has(origin)) {
        let dis = [];
        try {
          const r = await get(fetchImpl, `${origin}/robots.txt`, timeoutMs);
          if (r.ok) dis = robotsDisallows(r.body);
          else if (r.status >= 500 || r.status === 429) dis = ["/"]; // RFC 9309: unreachable means stay off
        } catch { dis = ["/"]; }
        robots.set(origin, dis);
      }
      if (!robotsAllows(robots.get(origin), source.url)) {
        add({ source, error: "disallowed by robots.txt; not fetched" });
        continue;
      }
      const r = await get(fetchImpl, source.url, timeoutMs);
      if (!r.ok) {
        add({ source, error: `HTTP ${r.status}${r.status === 429 ? " (rate limited; not retried)" : ""}` });
        continue;
      }
      const lines = normalize(r.body, source.kind);
      if (!lines.length) { add({ source, error: "empty after normalizing" }); continue; }
      add({ source, lines, snap: snapshot(lines) });
    } catch (e) {
      add({ source, error: `fetch failed: ${e?.name === "AbortError" ? "timed out" : e?.message || e}` });
    }
  }
  return results;
}

// Compare fetched results with the baseline: new, changed (with added/removed
// line counts and a few added lines), unreachable. Unchanged sources drop out.
export function diff(state, results) {
  const changed = [];
  const failed = [];
  for (const r of results) {
    if (r.error) { failed.push({ id: r.source.id, url: r.source.url, why: r.source.why, error: r.error }); continue; }
    const old = state.sources?.[r.source.id];
    if (old && old.hash === r.snap.hash) continue;
    const oldSet = new Set(old?.lines || []);
    const newSet = new Set(r.snap.lines);
    const added = r.lines.slice(0, MAX_LINES).filter((l) => !oldSet.has(shortHash(l)));
    const removed = (old?.lines || []).filter((h) => !newSet.has(h)).length;
    changed.push({ id: r.source.id, url: r.source.url, why: r.source.why, isNew: !old, added: added.length, removed, sample: added.slice(0, SAMPLE) });
  }
  return { changed, failed };
}

export function issueBody({ changed, failed }, { runUrl } = {}) {
  const clip = (s) => (s.length > 200 ? `${s.slice(0, 197)}...` : s).replace(/`/g, "'");
  const out = [MARKER, "", "The weekly upstream watch found changes against the committed baseline (`runtime/scripts/upstream-watch-state.json`).", ""];
  out.push("## Changed", "");
  for (const c of changed) {
    out.push(`- **[${c.id}](${c.url})**: ${c.why}. ${c.isNew ? "New source, no baseline yet." : `+${c.added} / -${c.removed} lines.`}`);
    for (const s of c.sample) out.push(`  - \`${clip(s)}\``);
  }
  if (failed.length) {
    out.push("", "## Not checked", "");
    for (const f of failed) out.push(`- [${f.id}](${f.url}): ${f.error}`);
  }
  out.push("", "## What to do", "",
    "1. Read each changed page and decide what it means for the hooks, the MCP server, the engine pin or `tiers.json`.",
    "2. Refresh the baseline: `node runtime/scripts/upstream-watch.mjs --update`, commit `runtime/scripts/upstream-watch-state.json`.",
    "3. Close this issue. The next change opens it again.");
  if (runUrl) out.push("", `Run: ${runUrl}`);
  return out.join("\n") + "\n";
}

// Open or update the single watch issue. `gh` is a small REST helper so the
// test can stand in for GitHub.
export async function fileIssue({ repo, token, body, fetchImpl = globalThis.fetch }) {
  const api = `https://api.github.com/repos/${repo}/issues`;
  const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": USER_AGENT, "content-type": "application/json" };
  const list = await fetchImpl(`${api}?state=open&creator=${encodeURIComponent(BOT)}&per_page=100`, { headers });
  if (!list.ok) throw new Error(`listing issues: HTTP ${list.status}`);
  const open = (await list.json()).find((i) => !i.pull_request && i.user?.login === BOT && String(i.body || "").includes(MARKER));
  const res = await fetchImpl(open ? `${api}/${open.number}` : api, {
    method: open ? "PATCH" : "POST",
    headers,
    body: JSON.stringify(open ? { body } : { title: ISSUE_TITLE, body }),
  });
  if (!res.ok) throw new Error(`${open ? "updating" : "opening"} the issue: HTTP ${res.status}`);
  const json = await res.json();
  return { action: open ? "updated" : "opened", number: json.number, url: json.html_url };
}

export function readState(file = STATE_PATH) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return { sources: {} }; }
}

// A changed or new source replaces its entry; a failed one keeps its old one;
// sources no longer on the list are dropped.
export function updatedState(state, results) {
  const sources = {};
  for (const r of results) {
    const old = state.sources?.[r.source.id];
    if (r.snap) sources[r.source.id] = { url: r.source.url, ...r.snap };
    else if (old) sources[r.source.id] = old;
  }
  return { $comment: "Baseline for runtime/scripts/upstream-watch.mjs: per source, the sha256 of its normalized text and short hashes of its first lines. Refresh with --update after reading the watch issue.", sources };
}

export async function main(argv = process.argv.slice(2), env = process.env, { fetchImpl = globalThis.fetch, statePath = STATE_PATH, out = console } = {}) {
  const update = argv.includes("--update");
  const dryRun = argv.includes("--dry-run");
  try {
    const state = readState(statePath);
    const results = await fetchAll({ fetchImpl, log: (m) => out.log(m) });
    if (update) {
      fs.writeFileSync(statePath, JSON.stringify(updatedState(state, results), null, 2) + "\n");
      out.log(`baseline written: ${statePath}`);
      return { exit: 0 };
    }
    const d = diff(state, results);
    for (const f of d.failed) out.log(`::warning::${f.id}: ${f.error}`);
    if (!d.changed.length) { out.log("no upstream changes"); return { exit: 0, ...d }; }
    const runUrl = env.GITHUB_RUN_ID && env.GITHUB_REPOSITORY ? `${env.GITHUB_SERVER_URL || "https://github.com"}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : undefined;
    const body = issueBody(d, { runUrl });
    if (dryRun || !env.GITHUB_TOKEN || !env.GITHUB_REPOSITORY) { out.log(body); return { exit: 0, ...d, body }; }
    const r = await fileIssue({ repo: env.GITHUB_REPOSITORY, token: env.GITHUB_TOKEN, body, fetchImpl });
    out.log(`issue ${r.action}: ${r.url}`);
    return { exit: 0, ...d, body, issue: r };
  } catch (e) {
    out.log(`::warning::upstream watch failed: ${e?.message || e}`);
    return { exit: 0, error: String(e?.message || e) };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((r) => process.exit(r.exit));
}
