// Phase D, H4a/H4d/H4e: protocol breadth behind negotiation, through the in-process
// client, in both spec eras. structuredContent (always with text) and read-only
// resources; elicitation only for Claude Code in the legacy era (C-ELICIT), never
// from tool arguments; progress notifications with a synchronous result (no Tasks).
// H4b completions and H4c subscriptions stay parked: not offered.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "../src/mcp/server-core.mjs";
import { createInProcessClient } from "../src/mcp/in-process-client.mjs";
import { hostProfile } from "../src/mcp/protocol.mjs";
import { memoryPack, STATS_RESOURCE } from "../src/mcp/packs/memory.mjs";
import { toolsHash } from "../scripts/tools-list.mjs";

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GOLDEN = JSON.parse(fs.readFileSync(path.join(RUNTIME, "test", "fixtures", "tools-list.golden.json"), "utf8"));
const INFO = { name: "t", version: "1" };
const CC = { name: "claude-code", version: "2.1.337" };
const FORM = { elicitation: { form: {}, url: {} } };
const META = (caps = {}, clientInfo = { name: "c", version: "1" }, extra = {}) => ({
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": clientInfo,
  "io.modelcontextprotocol/clientCapabilities": caps,
  ...extra,
});

function breadthPack() {
  const asked = [];
  return {
    asked,
    pack: {
      name: "breadth",
      tools: [
        { name: "stats", description: "s", inputSchema: { type: "object", properties: {} } },
        { name: "slow", description: "l", inputSchema: { type: "object", properties: {} } },
        { name: "confirm", description: "c", inputSchema: { type: "object", properties: { confirmed: { type: "boolean" } } } },
      ],
      resources: [{ uri: "test://stats", name: "stats", mimeType: "text/plain" }],
      read: async () => "learnings: 3",
      async call(name, args, extras) {
        if (name === "stats") return { text: "learnings: 3", structuredContent: { learnings: 3 } };
        if (name === "slow") {
          for (let i = 1; i <= 3; i++) extras.progress(i, 3, `step ${i}`);
          return "done";
        }
        // The tool's own arguments never count as an answer.
        const r = extras.elicit && await extras.elicit({ message: "Save?", requestedSchema: { type: "object", properties: { save: { type: "boolean" } } } });
        asked.push({ args, r });
        return r ? `elicited:${r.action}` : `fallback:review:${"elicit" in extras}`;
      },
    },
  };
}

const legacy = async (version, opts = {}) => {
  const b = breadthPack();
  const server = createServer({ serverInfo: INFO, packs: [b.pack], structuredHosts: opts.structuredHosts ?? [opts.clientInfo?.name ?? "in-process-test"] });
  const c = createInProcessClient(server, opts);
  const init = await c.initialize(version);
  return { b, c, init };
};

test("hostProfile: elicitation only for Claude Code, legacy era, form capability", () => {
  assert.equal(hostProfile({ era: "legacy", version: "2025-11-25", clientInfo: CC, capabilities: FORM }).elicitation, true);
  assert.equal(hostProfile({ era: "legacy", version: "2025-11-25", clientInfo: CC, capabilities: { elicitation: {} } }).elicitation, true);
  assert.equal(hostProfile({ era: "legacy", version: "2025-11-25", clientInfo: CC, capabilities: { elicitation: { url: {} } } }).elicitation, false);
  assert.equal(hostProfile({ era: "legacy", version: "2025-11-25", clientInfo: CC, capabilities: {} }).elicitation, false);
  for (const name of ["other-cli", "Visual Studio Code", "cursor-vscode"]) {
    assert.equal(hostProfile({ era: "legacy", version: "2025-11-25", clientInfo: { name }, capabilities: FORM }).elicitation, false, name);
  }
  assert.equal(hostProfile({ era: "modern", version: "2026-07-28", clientInfo: CC, capabilities: FORM }).elicitation, false);
  const p = hostProfile({ era: "legacy", version: "2025-03-26" });
  assert.deepEqual([p.structuredContent, p.tasks, p.completions, p.subscriptions], [false, false, false, false]);
  assert.equal(hostProfile({ era: "legacy", version: "2025-06-18", clientInfo: { name: "c" }, structuredHosts: ["c"] }).structuredContent, true);
});

test("hostProfile: structuredContent only for verified hosts; unverified and unknown hosts get the text alone", () => {
  for (const era of ["legacy", "modern"]) {
    for (const clientInfo of [{ name: "other-cli", version: "0.174" }, CC, { name: "Visual Studio Code" }, undefined]) {
      assert.equal(hostProfile({ era, version: "2025-11-25", clientInfo }).structuredContent, false, `${era} ${clientInfo?.name}`);
    }
  }
});

test("H4a: an unverified host on 2025-11-25 gets memory_stats as text only, and the text names the scope", async () => {
  const pack = memoryPack({ call: async (name) => (name === "memory_stats" ? { text: "scope: project (cwd) | learnings: 0, user facts: 0", structuredContent: { scope: "project", learnings: 0, facts: 0 } } : "") });
  const c = createInProcessClient(createServer({ serverInfo: INFO, packs: [pack] }), { clientInfo: { name: "other-cli", version: "0.174" } });
  await c.initialize("2025-11-25");
  const r = await c.callTool("memory_stats");
  assert.equal("structuredContent" in r, false);
  assert.match(r.content[0].text, /scope: project \(cwd\)/);
});

test("H4a legacy: structuredContent only from 2025-06-18, text always", async () => {
  for (const [v, sc] of [["2024-11-05", false], ["2025-03-26", false], ["2025-06-18", true], ["2025-11-25", true]]) {
    const { c } = await legacy(v);
    const r = await c.callTool("stats");
    assert.deepEqual(r.content, [{ type: "text", text: "learnings: 3" }], v);
    assert.equal("structuredContent" in r, sc, v);
    if (sc) assert.deepEqual(r.structuredContent, { learnings: 3 });
  }
});

test("H4a modern: structuredContent with text, per-request _meta", async () => {
  const server = createServer({ serverInfo: INFO, packs: [breadthPack().pack], structuredHosts: ["c"] });
  const c = createInProcessClient(server);
  const r = await c.rpc("tools/call", { name: "stats", arguments: {}, _meta: META() });
  assert.equal("structuredContent" in (await c.rpc("tools/call", { name: "stats", arguments: {}, _meta: META({}, { name: "other-cli", version: "0.174" }) })), false);
  assert.equal(r.resultType, "complete");
  assert.deepEqual(r.content, [{ type: "text", text: "learnings: 3" }]);
  assert.deepEqual(r.structuredContent, { learnings: 3 });
});

test("H4a resources: read-only, both eras, advertised only when a pack has some", async () => {
  const { c, init } = await legacy("2025-11-25");
  assert.deepEqual(init.capabilities, { tools: { listChanged: false }, resources: {} });
  assert.deepEqual((await c.rpc("resources/list", {})).resources, [{ uri: "test://stats", name: "stats", mimeType: "text/plain" }]);
  assert.deepEqual((await c.rpc("resources/read", { uri: "test://stats" })).contents, [{ uri: "test://stats", mimeType: "text/plain", text: "learnings: 3" }]);
  await assert.rejects(c.rpc("resources/read", { uri: "test://nope" }), (e) => e.code === -32002);
  await assert.rejects(c.rpc("resources/subscribe", { uri: "test://stats" }), (e) => e.code === -32601);
  await assert.rejects(c.rpc("completion/complete", {}), (e) => e.code === -32601);

  const server = createServer({ serverInfo: INFO, packs: [breadthPack().pack] });
  const m = createInProcessClient(server);
  const d = await m.rpc("server/discover", { _meta: META() });
  assert.deepEqual(d.capabilities, { tools: {}, resources: {} });
  const rr = await m.rpc("resources/read", { uri: "test://stats", _meta: META() });
  assert.equal(rr.resultType, "complete");
  assert.equal(rr.contents[0].text, "learnings: 3");

  // No resources: capabilities and methods as before.
  const bare = createServer({ serverInfo: INFO, packs: [{ name: "x", tools: [], call: async () => "" }] });
  const bc = createInProcessClient(bare);
  assert.deepEqual((await bc.initialize("2025-11-25")).capabilities, { tools: { listChanged: false } });
  await assert.rejects(bc.rpc("resources/list", {}), (e) => e.code === -32601);
});

test("H4d Claude Code, legacy: elicitation/create goes to the host; its answer counts", async () => {
  for (const [reply, expect] of [[{ action: "accept", content: { save: true } }, "elicited:accept"], [{ action: "decline" }, "elicited:decline"], [{ action: "cancel" }, "elicited:cancel"], [{ action: "bogus" }, "elicited:cancel"]]) {
    const { c, b } = await legacy("2025-11-25", { clientInfo: CC, capabilities: FORM, onRequest: async () => reply });
    const r = await c.callTool("confirm", { confirmed: true });
    assert.equal(r.content[0].text, expect);
    const req = c.received.find((m) => m.method === "elicitation/create");
    assert.equal(req.params.mode, "form");
    assert.equal(b.asked.length, 1);
  }
});

test("H4d a host error answer falls back; other hosts and the modern era never get elicitation/create", async () => {
  const err = await legacy("2025-11-25", { clientInfo: CC, capabilities: FORM }); // no onRequest: the client answers an error
  assert.equal((await err.c.callTool("confirm")).content[0].text, "elicited:cancel");

  for (const clientInfo of [{ name: "other-cli", version: "0.174" }, { name: "Visual Studio Code", version: "1" }]) {
    const { c } = await legacy("2025-11-25", { clientInfo, capabilities: FORM, onRequest: async () => ({ action: "accept", content: { save: true } }) });
    // The model passing "confirmed: true" changes nothing: the review path stays.
    assert.equal((await c.callTool("confirm", { confirmed: true })).content[0].text, "fallback:review:false");
    assert.equal(c.received.length, 0);
  }
  const server = createServer({ serverInfo: INFO, packs: [breadthPack().pack] });
  const m = createInProcessClient(server, { onRequest: async () => ({ action: "accept" }) });
  const r = await m.rpc("tools/call", { name: "confirm", arguments: { confirmed: true }, _meta: META(FORM, CC) });
  assert.equal(r.content[0].text, "fallback:review:false");
  assert.equal(m.received.length, 0);
});

test("H4e progress: notifications with a progressToken, both eras; the result stays synchronous (no Tasks)", async () => {
  const { c, init } = await legacy("2025-11-25");
  assert.equal("tasks" in init.capabilities, false);
  const r = await c.callTool("slow", {}, { progressToken: "p1" });
  assert.deepEqual(r.content, [{ type: "text", text: "done" }]);
  assert.deepEqual(c.received.map((m) => [m.method, m.params.progressToken, m.params.progress, m.params.total]), [1, 2, 3].map((i) => ["notifications/progress", "p1", i, 3]));
  // A Tasks request still gets the plain synchronous result.
  const t = await c.rpc("tools/call", { name: "slow", arguments: {}, task: { ttl: 1000 } });
  assert.deepEqual(t.content, [{ type: "text", text: "done" }]);

  const { c: quiet } = await legacy("2025-11-25");
  await quiet.callTool("slow");
  assert.equal(quiet.received.length, 0, "no token, no notifications");

  const server = createServer({ serverInfo: INFO, packs: [breadthPack().pack] });
  const m = createInProcessClient(server);
  const mr = await m.rpc("tools/call", { name: "slow", arguments: {}, _meta: META({}, undefined, { progressToken: 7 }) });
  assert.equal(mr.resultType, "complete");
  assert.equal(m.received.filter((x) => x.params.progressToken === 7).length, 3);
});

test("without send, progress is dropped and elicitation falls back", async () => {
  const server = createServer({ serverInfo: INFO, packs: [breadthPack().pack] });
  await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: FORM, clientInfo: CC } });
  const r = await server.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "confirm", arguments: {} } });
  assert.equal(r.result.content[0].text, "fallback:review:false");
  const p = await server.handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "slow", arguments: {}, _meta: { progressToken: 1 } } });
  assert.equal(p.result.content[0].text, "done");
});

test("memory pack: tools/list golden unchanged; stats resource listed; new features don't touch the tool list", async () => {
  const pack = memoryPack({ call: async (name) => (name === "memory_stats" ? { text: "scope: project (x) | learnings: 1, user facts: 0", structuredContent: { scope: "project", learnings: 1, facts: 0 } } : "") });
  for (const opts of [{}, { clientInfo: CC, capabilities: FORM }]) {
    const server = createServer({ serverInfo: INFO, packs: [pack] });
    const c = createInProcessClient(server, opts);
    await c.initialize("2025-11-25");
    assert.equal(toolsHash(await c.listTools()), GOLDEN.hashes["cursor/auto"]);
    assert.deepEqual((await c.rpc("resources/list", {})).resources, [STATS_RESOURCE]);
    assert.equal((await c.rpc("resources/read", { uri: STATS_RESOURCE.uri })).contents[0].text, "scope: project (x) | learnings: 1, user facts: 0");
  }
});

test("H4d cancelling the call withdraws its open question; mode only from 2025-11-25", async () => {
  const { c } = await legacy("2025-11-25", { clientInfo: CC, capabilities: FORM, onRequest: () => new Promise(() => {}) });
  const call = c.send({ jsonrpc: "2.0", id: 99, method: "tools/call", params: { name: "confirm", arguments: {} } });
  await new Promise((r) => setImmediate(r));
  const ask = c.received.find((m) => m.method === "elicitation/create");
  assert.ok(ask);
  await c.notify("notifications/cancelled", { requestId: 99 });
  assert.equal(await call, null, "a cancelled call gets no reply");
  assert.deepEqual(c.received.at(-1), { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: ask.id, reason: "request cancelled" } });

  const old = await legacy("2025-06-18", { clientInfo: CC, capabilities: { elicitation: {} }, onRequest: async () => ({ action: "accept", content: {} }) });
  await old.c.callTool("confirm");
  assert.equal("mode" in old.c.received[0].params, false);
});
