// The agent-daemon-memory dependency: it installs, its public API is the one ad expects,
// ad imports it only through its exports map, and both sides agree on the store schema
// (ad and the product share one episodic.db, so the versions must never drift).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { SCHEMA_VERSION } from "../src/memory/sqlite.mjs";
import { allowedSubpaths, check, scanText } from "../scripts/check-memory-imports.mjs";

const require = createRequire(import.meta.url);

test("agent-daemon-memory/api loads with API v2", async () => {
  const api = await import("agent-daemon-memory/api");
  assert.equal(api.API_VERSION, 2);
  assert.equal(typeof api.createMemory, "function");
});

test("the dependency is the npm package, pinned exactly like the other dependencies", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  // Not a git url, a file path or a range (a published version of the package is whatever
  // npm resolves, so a range lets a newer release replace the checks ad pins): exactly 3.4.0.
  assert.equal(pkg.dependencies["agent-daemon-memory"], "3.4.0");
  assert.match(pkg.dependencies["agent-daemon-memory"], /^\d+\.\d+\.\d+$/);
  const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
  assert.equal(lock.packages[""].dependencies["agent-daemon-memory"], "3.4.0");
  assert.equal(lock.packages["node_modules/agent-daemon-memory"].version, "3.4.0");
  const installed = JSON.parse(readFileSync(require.resolve("agent-daemon-memory/package.json"), "utf8"));
  assert.equal(installed.version, "3.4.0");
});

test("the packed files are bin, src and profiles (no tests, testkit or scripts), and cover what bin and src import", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.deepEqual(pkg.files, ["bin", "src", "profiles"]);
  for (const entry of Object.values(pkg.bin)) assert.ok(pkg.files.some((f) => entry.replace(/^\.\//, "").startsWith(`${f}/`)), `${entry} is packed`);
});

test("ad's store schema equals the pinned product's", async () => {
  const { createMemory } = await import("agent-daemon-memory/api");
  const root = mkdtempSync(join(tmpdir(), "ad-memdep-"));
  const env = { ...process.env, AD_ROOT: root, HOME: root, USERPROFILE: root };
  const mem = createMemory({ appId: "ad", root, home: root, env });
  try {
    await mem.store.open();
    const s = await mem.store.schemaVersion();
    assert.equal(SCHEMA_VERSION, 5);
    assert.equal(s.current, SCHEMA_VERSION);
    assert.equal(s.version, SCHEMA_VERSION);
  } finally {
    await mem.store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("import lint: only exports-map entry points pass", () => {
  const allowed = allowedSubpaths();
  assert.deepEqual([...allowed].sort(), ["", "/api", "/cli", "/hooks", "/mcp", "/package.json", "/text"]);
  assert.deepEqual(scanText(`import x from "agent-daemon-memory/api";`, allowed), []);
  assert.deepEqual(scanText(`await import('agent-daemon-memory')`, allowed), []);
  assert.deepEqual(
    scanText(`import { open } from "agent-daemon-memory/src/memory/sqlite.mjs";`, allowed),
    ["agent-daemon-memory/src/memory/sqlite.mjs"],
  );
  assert.deepEqual(scanText(`"agent-daemon-memory-mcp": "./x"`, allowed), []);
  assert.throws(() => require.resolve("agent-daemon-memory/src/memory/sqlite.mjs"));
});

test("import lint: ad's own code is clean", () => {
  assert.deepEqual(check(), []);
});
