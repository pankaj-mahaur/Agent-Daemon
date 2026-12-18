// ad's memory MCP server is a shim over agent-daemon-memory's server (B1 stage 5):
// the protocol layer, tools and rendering are the package's and tested there. This
// smoke test drives the shim the way a host does (src/mcp/memory-server.mjs on a temp
// HOME): both protocol eras answer, tools/list carries the tool names hosts see, and a
// recorded note comes back in a search.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { driveServer, text } from "../testkit/mcp-client.mjs";

const HOME = await fs.mkdtemp(path.join(os.tmpdir(), "ad-mcp-shim-"));
const PROJ = path.join(HOME, "work", "proj");
await fs.mkdir(path.join(PROJ, ".git"), { recursive: true });
const ENV = { ...process.env, HOME, USERPROFILE: HOME, AD_ROOT: path.join(HOME, ".agent-daemon"), AD_MEMORY_DB: undefined, AD_MEMORY_PROJECT: undefined, CLAUDE_PROJECT_DIR: undefined };
after(() => fs.rm(HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } };
const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
const TOOLS = [
  "memory_search", "memory_recent", "memory_files", "memory_timeline", "memory_get", "memory_profile",
  "memory_stats", "user_facts_list", "memory_feedback", "memory_record_correction", "memory_record_learning",
  // 3.4.0 adds the work-mode, verify and wrap-up tools.
  "memory_mode", "verify_plan", "verify_run", "verify_status", "verify_trust", "wrapup_brief", "wrapup_submit",
  // 3.5.0 adds the plan, handoff and project map packs and the skill-evolution insights.
  "plan_get", "plan_write", "handoff_get", "handoff_propose", "map_get", "skills_insights",
];

test("the shim answers initialize and lists the tools hosts see", async () => {
  const r = await driveServer(ENV, [INIT, { jsonrpc: "2.0", id: 2, method: "tools/list" }], 8000, { args: ["--project", PROJ, "--capture", "tools"] });
  assert.equal(r[1].result.protocolVersion, "2025-06-18");
  assert.ok(r[1].result.serverInfo?.name);
  assert.deepEqual(r[2].result.tools.map((t) => t.name).sort(), [...TOOLS].sort());
});

test("a 2026-07-28 client lists without initialize", async () => {
  const r = await driveServer(ENV, [{ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: META } }], 8000, { args: ["--project", PROJ] });
  assert.ok(r[1].result.tools.some((t) => t.name === "memory_search"));
});

test("record then search: the note comes back unreviewed in this project", async () => {
  const r = await driveServer(ENV, [
    INIT,
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "memory_record_learning", arguments: { text: "the shim smoke suite needs the widget cache warmed", kind: "gotcha" } } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "memory_search", arguments: { query: "widget cache warmed" } } },
  ], 8000, { args: ["--project", PROJ, "--capture", "tools", "--host", "claude-code"] });
  assert.match(text(r[2]), /^Saved for review: /);
  // appId "ad": the reply names ad's own review command, never the npx form.
  assert.match(text(r[2]), /ad review/);
  assert.doesNotMatch(text(r[2]), /npx/);
  assert.match(text(r[3]), /widget cache warmed/);
});

test("a store from a newer version: the record goes to the project's journal and the store is untouched (#50)", async (t) => {
  const Database = await import("better-sqlite3").then((m) => m.default, () => null);
  if (!Database) return t.skip("better-sqlite3 not installed");
  const dbPath = path.join(ENV.AD_ROOT, "episodic.db");
  const db = new Database(dbPath);
  try {
    db.exec("INSERT INTO schema_version (version) SELECT MAX(version) + 1 FROM schema_version");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    // An open handle would keep the temp HOME locked on Windows (EBUSY in the after hook).
    db.close();
  }
  const before = await fs.readFile(dbPath);
  const r = await driveServer(ENV, [
    INIT,
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "memory_record_learning", arguments: { text: "a lesson kept while the store is newer", kind: "gotcha" } } },
  ], 8000, { args: ["--project", PROJ, "--capture", "tools"] });
  assert.match(text(r[2]), /newer version: saved to this project's journal/);
  assert.equal(r[2].result.isError, undefined);
  assert.ok((await fs.readFile(dbPath)).equals(before), "the store's bytes are unchanged");
});
