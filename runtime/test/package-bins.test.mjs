// What runtime/package.json promises: every bin names a file that exists (the memory MCP shim
// among them: hosts registered `command: agent-daemon-memory-mcp` before the memory split), and
// the Node floor is the memory package's own.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(RUNTIME, "package.json"), "utf8"));
const require = createRequire(import.meta.url);

test("every bin in package.json resolves to an existing file", () => {
  const bins = Object.entries(pkg.bin ?? {});
  assert.ok(bins.length >= 3, "agent-daemon, ad and agent-daemon-memory-mcp");
  for (const [name, rel] of bins) {
    const file = path.resolve(RUNTIME, rel);
    assert.ok(file.startsWith(RUNTIME + path.sep), `${name} stays inside runtime/`);
    assert.ok(fs.statSync(file, { throwIfNoEntry: false })?.isFile(), `${name} -> ${rel} is missing`);
    assert.match(fs.readFileSync(file, "utf8").split("\n")[0], /^#!\/usr\/bin\/env node/, `${name} -> ${rel} needs a node shebang to run as a command`);
  }
});

test("agent-daemon-memory-mcp is the memory server shim that ad init and ad memory install launch", () => {
  assert.equal(pkg.bin["agent-daemon-memory-mcp"], "./src/mcp/memory-server.mjs");
  const shim = fs.readFileSync(path.join(RUNTIME, "src", "mcp", "memory-server.mjs"), "utf8");
  assert.match(shim, /agent-daemon-memory-mcp bin/, "the shim's comment names the bin");
  assert.match(shim, /appId: "ad"/);
});

test("engines.node is no lower than the memory package's", () => {
  const dep = JSON.parse(fs.readFileSync(require.resolve("agent-daemon-memory/package.json"), "utf8"));
  const floor = (range) => range.match(/(\d+)\.(\d+)/).slice(1, 3).map(Number);
  const [ours, theirs] = [floor(pkg.engines.node), floor(dep.engines.node)];
  assert.ok(ours[0] > theirs[0] || (ours[0] === theirs[0] && ours[1] >= theirs[1]), `${pkg.engines.node} vs the package's ${dep.engines.node}`);
});
