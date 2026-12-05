// Phase D, H1: the server core, the pack registry and the in-process client.
// createServer() has no side effects; tools/list through a registered memory pack
// matches the reviewed golden; and the registry contract below catches a broken
// registry (the mutation tests at the end run it against mutated copies).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { createServer } from "../src/mcp/server-core.mjs";
import { createRegistry } from "../src/mcp/registry.mjs";
import { createInProcessClient } from "../src/mcp/in-process-client.mjs";
import { memoryPack } from "../src/mcp/packs/memory.mjs";
import { CAPTURE_MODES } from "../src/mcp/tools.mjs";
import { toolsHash } from "../scripts/tools-list.mjs";
import { closure } from "../scripts/build-memory-package.mjs";

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GOLDEN = JSON.parse(fs.readFileSync(path.join(RUNTIME, "test", "fixtures", "tools-list.golden.json"), "utf8"));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ad-server-core-test-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }));

const INFO = { name: "test-server", version: "1.0.0" };
const tool = (name) => ({ name, description: `${name} tool`, inputSchema: { type: "object", properties: {} } });
const echoPack = (name, tools) => ({ name, tools: tools.map(tool), call: async (t, args) => `${name}:${t}:${JSON.stringify(args)}` });
const connect = async (server) => {
  const c = createInProcessClient(server);
  await c.initialize();
  return c;
};

test("importing and creating the core has no side effects", () => {
  // A fresh process: import the core, the memory pack and the client, create a server,
  // and report what changed. Nothing written, no stdin listener, console.log untouched.
  const probe = `
    const log = console.log, before = process.stdin.listenerCount("data");
    const { createServer } = await import(${JSON.stringify(pathToFileURL(path.join(RUNTIME, "src/mcp/server-core.mjs")).href)});
    const { memoryPack } = await import(${JSON.stringify(pathToFileURL(path.join(RUNTIME, "src/mcp/packs/memory.mjs")).href)});
    await import(${JSON.stringify(pathToFileURL(path.join(RUNTIME, "src/mcp/in-process-client.mjs")).href)});
    createServer({ serverInfo: { name: "x", version: "0" }, packs: [memoryPack({ call: async () => "" })] });
    // Node 22's module loader can leave an fs close in flight right after import(): let it settle.
    for (let i = 0; i < 50 && process.getActiveResourcesInfo().includes("CloseReq"); i++) await new Promise((r) => setImmediate(r));
    process.stderr.write(JSON.stringify({ logSame: console.log === log, stdin: process.stdin.listenerCount("data") - before, handles: process.getActiveResourcesInfo().filter((r) => r !== "TTYWrap" && r !== "PipeWrap") }));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", probe], { encoding: "utf8", env: { ...process.env, AD_MEMORY_DB: path.join(TMP, "never.db") }, timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "", "the core writes nothing to stdout");
  assert.deepEqual(JSON.parse(r.stderr), { logSame: true, stdin: 0, handles: [] });
  assert.ok(!fs.existsSync(path.join(TMP, "never.db")), "no database is opened");
  // Statically too: the core and the pack reach no memory code, no store, no transport.
  const { files } = closure(["src/mcp/server-core.mjs", "src/mcp/packs/memory.mjs", "src/mcp/in-process-client.mjs"]);
  assert.deepEqual(files, ["src/mcp/in-process-client.mjs", "src/mcp/packs/memory.mjs", "src/mcp/protocol.mjs", "src/mcp/registry.mjs", "src/mcp/server-core.mjs", "src/mcp/tools.mjs"]);
});

test("in-process: tools/list through the memory pack matches the reviewed golden in every capture mode", async () => {
  for (const capture of CAPTURE_MODES) {
    const c = await connect(createServer({ serverInfo: INFO, packs: [memoryPack({ capture, call: async () => "" })] }));
    assert.equal(toolsHash(await c.listTools()), GOLDEN.hashes[`cursor/${capture}`], `capture ${capture}`);
  }
});

test("in-process: initialize reports serverInfo and instructions; a call reaches the owning pack", async () => {
  const server = createServer({ serverInfo: INFO, instructions: "hello", packs: [echoPack("alpha", ["a1", "a2"]), echoPack("beta", ["b1"])] });
  const c = createInProcessClient(server);
  const init = await c.initialize();
  assert.deepEqual(init.serverInfo, INFO);
  assert.equal(init.instructions, "hello");
  assert.deepEqual((await c.listTools()).map((t) => t.name), ["a1", "a2", "b1"]);
  assert.deepEqual(await c.callTool("b1", { q: 1 }), { content: [{ type: "text", text: 'beta:b1:{"q":1}' }] });
  assert.deepEqual(await c.callTool("a2"), { content: [{ type: "text", text: "alpha:a2:{}" }] });
});

test("in-process: an unknown tool is a protocol error; a throwing tool is the tool's isError answer", async () => {
  const boom = { name: "boom", tools: [tool("explode")], call: async () => { throw new Error("kaput"); } };
  const c = await connect(createServer({ serverInfo: INFO, packs: [boom] }));
  await assert.rejects(c.callTool("nope"), (e) => e.code === -32602 && /Unknown tool: nope/.test(e.message));
  assert.deepEqual(await c.callTool("explode"), { content: [{ type: "text", text: "kaput" }], isError: true });
});

test("in-process: use() registers a pack after creation; servers share no state", async () => {
  const one = createServer({ serverInfo: INFO });
  const two = createServer({ serverInfo: INFO });
  assert.equal(one.use(echoPack("late", ["l1"])), one);
  const c1 = await connect(one);
  const c2 = await connect(two);
  assert.deepEqual((await c1.listTools()).map((t) => t.name), ["l1"]);
  assert.deepEqual(await c2.listTools(), []);
  assert.deepEqual(two.registry.packs(), []);
});

test("in-process: a notification is never answered; a malformed message is", async () => {
  const c = createInProcessClient(createServer({ serverInfo: INFO }));
  assert.equal(await c.notify("notifications/initialized"), null);
  assert.equal((await c.send({ jsonrpc: "1.0", id: 9, method: "x" })).error.code, -32600);
});

test("createServer refuses a missing serverInfo and a clashing pack up front", () => {
  assert.throws(() => createServer({}), /serverInfo/);
  assert.throws(() => createServer({ serverInfo: INFO, packs: [echoPack("a", ["t"]), echoPack("b", ["t"])] }), /already served by pack a/);
});

/* ------------------------------------------------------------------ */
/* The registry contract, and mutation tests that show it bites        */
/* ------------------------------------------------------------------ */

/** Every way the contract finds `create` broken; [] for a correct registry. */
async function registryContract(create) {
  const failures = [];
  const check = async (label, fn) => {
    try {
      if ((await fn()) === false) failures.push(label);
    } catch (e) {
      failures.push(`${label}: ${e.message}`);
    }
  };
  const throws = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  await check("lists every tool in registration order", () => {
    const r = create();
    r.register(echoPack("a", ["a1", "a2"]));
    r.register(echoPack("b", ["b1"]));
    return JSON.stringify(r.listTools().map((t) => t.name)) === '["a1","a2","b1"]' && JSON.stringify(r.packs()) === '["a","b"]';
  });
  await check("routes a call to the pack that owns the tool", async () => {
    const r = create();
    r.register(echoPack("a", ["a1"]));
    r.register(echoPack("b", ["b1"]));
    return (await r.callTool("b1", { x: 1 })) === 'b:b1:{"x":1}' && (await r.callTool("a1")) === "a:a1:{}";
  });
  await check("an unknown tool is refused", async () => {
    const r = create();
    r.register(echoPack("a", ["a1"]));
    try {
      await r.callTool("zz");
      return false;
    } catch (e) {
      return /unknown tool/.test(e.message) && r.has("a1") && !r.has("zz");
    }
  });
  await check("a tool served by two packs is refused", () => {
    const r = create();
    r.register(echoPack("a", ["t"]));
    return throws(() => r.register(echoPack("b", ["t"]))) && r.packs().length === 1;
  });
  await check("a pack registered twice is refused", () => {
    const r = create();
    r.register(echoPack("a", ["t"]));
    return throws(() => r.register(echoPack("a", ["u"])));
  });
  await check("a tool listed twice in one pack is refused", () => throws(() => create().register(echoPack("a", ["t", "t"]))));
  await check("a malformed pack is refused", () => {
    const r = create();
    return throws(() => r.register({ name: "a", tools: [] })) && throws(() => r.register({ name: "Bad Name", tools: [], call() {} })) && throws(() => r.register({ name: "a", tools: [{}], call() {} }));
  });
  await check("a pack mutating its tools later changes nothing", () => {
    const r = create();
    const p = echoPack("a", ["a1"]);
    r.register(p);
    p.tools.push(tool("sneaky"));
    return r.listTools().length === 1;
  });
  await check("two registries share nothing", () => {
    const r1 = create();
    r1.register(echoPack("a", ["a1"]));
    return create().listTools().length === 0;
  });
  return failures;
}

test("the registry passes its contract", async () => {
  assert.deepEqual(await registryContract(createRegistry), []);
});

// Each mutant breaks one promise; the contract must notice every one.
const MUTANTS = {
  "no duplicate-tool check": ["if (owner.has(t.name)) throw", "if (false) throw"],
  "no duplicate-pack check": ["if (packs.some((p) => p.name === pack.name)) throw", "if (false) throw"],
  "no in-pack duplicate check": ["if (names.has(t.name)) throw", "if (false) throw"],
  "no call check": ['if (typeof pack.call !== "function") throw', "if (false) throw"],
  "listing reversed": ["packs.flatMap((p) => p.tools)", "[...packs].reverse().flatMap((p) => p.tools)"],
  "first pack answers every call": ["const p = owner.get(name);", "const p = packs[0];"],
  "unknown tool answered": ['if (!p) throw new Error(`unknown tool: ${name}`);', 'if (!p) return "";'],
  "tools not copied": ["Object.freeze([...pack.tools])", "pack.tools"],
  "shared module state": ["const packs = []; // registration order is listing order", "const packs = SHARED;"],
  "registration dropped": ["packs.push(entry);", ""],
};

test("mutation: the contract catches every broken registry", async () => {
  const src = fs.readFileSync(path.join(RUNTIME, "src", "mcp", "registry.mjs"), "utf8");
  for (const [label, [from, to]] of Object.entries(MUTANTS)) {
    assert.ok(src.includes(from), `mutant "${label}": ${from} is no longer in registry.mjs`);
    const file = path.join(TMP, `registry-${label.replace(/\W+/g, "-")}.mjs`);
    fs.writeFileSync(file, `const SHARED = [];\n${src.replace(from, to)}`);
    const { createRegistry: mutated } = await import(pathToFileURL(file).href);
    assert.notDeepEqual(await registryContract(mutated), [], `mutant "${label}" survived the contract`);
  }
});
