// P5.4: the host packages built from one source (runtime/scripts/build-host-packages.mjs):
// manifests against the vendored Agent Plugins 1.0.0 schemas and Claude Code's
// rules, one version everywhere, nothing personal or internal in the trees, the
// built server answering both protocol shapes, unexpanded variables, and the
// plugin hooks (memory only, the duplicate guard, no folder in a repo without
// ad init, capture then recall). Temp homes only.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validate } from "../testkit/json-schema-lite.mjs";

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMAS = path.join(RUNTIME, "test", "fixtures", "schemas", "agent-plugins-1.0.0");
const { build, checkOut, packageVersion, BUILD_MARK, NAME, SERVER_ENTRIES } = await import("../scripts/build-host-packages.mjs");
const { closure } = await import("../scripts/build-memory-package.mjs");
const { adStepInClaudeSettings } = await import("../src/hooks/routes.mjs");
const { open: openStore } = await import("../src/memory/sqlite.mjs");
const { acceptAllPending } = await import("../testkit/memory-trust.mjs");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ad-hostpkg-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const OUT = path.join(TMP, "out");
const { version, built } = build({ out: OUT });
const CC = built["claude-code"];
const CC_PLUGIN = path.join(CC, "plugins", NAME);
const AP = built["agent-plugin"];
const json = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

test("Agent Plugins: plugin.json and mcp.json validate against the 1.0.0 schemas; command is bare node", () => {
  const pluginSchema = json(path.join(SCHEMAS, "plugin.schema.json"));
  const mcpSchema = json(path.join(SCHEMAS, "mcp.schema.json"));
  const plugin = json(path.join(AP, "plugin.json"));
  const mcp = json(path.join(AP, "mcp.json"));
  assert.deepEqual(validate(pluginSchema, plugin), []);
  assert.deepEqual(validate(mcpSchema, mcp), []);
  const server = mcp.mcpServers[NAME];
  assert.equal(server.command, "node", "${PLUGIN_ROOT} isn't expanded in command: a bare executable");
  assert.ok(server.args.includes("${PLUGIN_ROOT}/server/server.mjs"));
  assert.deepEqual(server.args.slice(-4), ["--host", "agent-plugins", "--capture", "tools"]);
  // The schemas are closed: an unknown field is refused (the validator really checks).
  assert.notDeepEqual(validate(pluginSchema, { ...plugin, mcpServers: "./mcp.json" }), []);
  assert.notDeepEqual(validate(pluginSchema, { ...plugin, name: "Agent_Daemon" }), [], "the name rule");
  assert.notDeepEqual(validate(mcpSchema, { ...mcp, mcpServers: { [NAME]: { ...server, env: { PLUGIN_ROOT: "x" } } } }), []);
});

test("the plugin's server/: no engine, harness, TUI or installer code; nothing to install but the optional driver", () => {
  // Invariant 7 (MCP launch plan): no brand-zone module in the plugin. The installer
  // modules need parsers a plugin can't install, so they stay in the npm dist.
  const c = closure(SERVER_ENTRIES);
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.bare, ["better-sqlite3"]);
  assert.deepEqual(c.files.filter((f) => /^src\/(engine|harness|tui|memory-install)\//.test(f)), []);
  // The built tree is that closure plus the four wrappers, and nothing from engine/.
  const server = path.join(CC_PLUGIN, "server");
  const rel = walk(server).map((f) => path.relative(server, f).split(path.sep).join("/"));
  assert.deepEqual(rel.sort(), [...c.files, "server.mjs", "hook.mjs", "report.mjs", "package.json"].sort());
});

test("the plugin's report runs offline from server/report.mjs", () => {
  const home = fs.mkdtempSync(path.join(TMP, "report-home-"));
  const env = { ...process.env, HOME: home, USERPROFILE: home, AD_ROOT: path.join(home, ".agent-daemon") };
  for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "AD_MEMORY_DB", "CLAUDE_PROJECT_DIR"]) delete env[k];
  const r = spawnSync(process.execPath, [path.join(CC_PLUGIN, "server", "report.mjs"), "--json"], { cwd: home, env, encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotThrow(() => JSON.parse(r.stdout), r.stdout);
  const bad = spawnSync(process.execPath, [path.join(CC_PLUGIN, "server", "report.mjs"), "--nope"], { cwd: home, env, encoding: "utf8", timeout: 60_000 });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /unknown option --nope/);
});

test("Claude Code: marketplace and plugin manifests, ./ paths, the hooks wrapper, the plugin-root variable", () => {
  const market = json(path.join(CC, ".claude-plugin", "marketplace.json"));
  assert.ok(market.name && market.owner?.name);
  assert.equal(market.plugins[0].name, NAME);
  assert.ok(market.plugins[0].source.startsWith("./"), "component paths start with ./");
  assert.ok(fs.existsSync(path.join(CC, market.plugins[0].source, ".claude-plugin", "plugin.json")));
  assert.equal(json(path.join(CC_PLUGIN, ".claude-plugin", "plugin.json")).name, NAME);
  const hooks = json(path.join(CC_PLUGIN, "hooks", "hooks.json"));
  assert.ok(hooks.hooks?.UserPromptSubmit && hooks.hooks?.SessionStart, "the event map sits under \"hooks\"");
  // L3 D18: exec form (no shell in front), the plugin's own copy, memory events only.
  const handlers = Object.values(hooks.hooks).flatMap((gs) => gs.flatMap((g) => g.hooks));
  for (const h of handlers) {
    assert.equal(h.command, "node", JSON.stringify(h));
    assert.equal(h.args[0], "${CLAUDE_PLUGIN_ROOT}/server/hook.mjs");
    assert.match(h.args[1], /^(prompt\.submit|session\.start|tool\.after|subagent\.stop)$/);
    assert.deepEqual(h.args.slice(2), ["--host", "claude-code", "--plugin"]);
  }
  // No tool.before in the plugin: setup writes it (a plugin can't require a Claude Code version).
  assert.equal(hooks.hooks.PreToolUse, undefined);
  assert.ok(!handlers.some((h) => h.args.includes("tool.before")));
  // The prompts the model scheduled and the subagents' reports are recorded, so they aren't captured as typed.
  assert.equal(hooks.hooks.PostToolUse[0].matcher, "CronCreate|ScheduleWakeup");
  assert.ok(hooks.hooks.SubagentStop);
  assert.ok(fs.existsSync(path.join(CC_PLUGIN, "server", "bin", "hook.mjs")), "the dispatcher is in the plugin");
  const server = json(path.join(CC_PLUGIN, ".mcp.json")).mcpServers[NAME];
  assert.ok(server.args.includes("${CLAUDE_PLUGIN_ROOT}/server/server.mjs"));
  assert.deepEqual(server.args.slice(-2), ["--project", "${CLAUDE_PROJECT_DIR:-}"], "a default, so a missing variable isn't a config error");
  assert.ok(fs.existsSync(path.join(CC_PLUGIN, "skills", NAME, "SKILL.md")));
});

test("Claude Code: the command skills (typed only), the memory skill (model-invocable), README, LICENSE, author, icon", () => {
  const front = (f) => /^---\r?\n([\s\S]*?)\r?\n---/.exec(fs.readFileSync(f, "utf8"))[1];
  for (const c of ["remember", "recall", "report", "forget", "restore"]) {
    const f = path.join(CC_PLUGIN, "skills", c, "SKILL.md");
    assert.match(front(f), /^disable-model-invocation: true$/m, `${c}: only when the user types /${NAME}:${c}`);
    assert.match(front(f), new RegExp(`^name: ${c}$`, "m"));
    assert.ok(fs.readFileSync(f, "utf8").includes(`npx -y ${NAME}@${version} `), `${c}: commands pinned to this version`);
  }
  assert.doesNotMatch(front(path.join(CC_PLUGIN, "skills", NAME, "SKILL.md")), /disable-model-invocation/, "the memory skill stays model-invocable");
  assert.deepEqual(fs.readdirSync(path.join(CC_PLUGIN, "skills")).sort(), [NAME, "forget", "recall", "remember", "report", "restore"].sort(), "forget and restore since L5");
  // The plugin directory refuses a plugin without a README (40+ words) and a licence; it warns without author and icon.
  const readme = fs.readFileSync(path.join(CC_PLUGIN, "README.md"), "utf8");
  assert.ok(readme.split(/\s+/).filter(Boolean).length >= 40);
  assert.ok(readme.includes("2.1.314 or later"), "the exec-form version the plugin can't require");
  assert.ok(readme.includes(`npx -y ${NAME}@${version} setup`) && readme.includes(`/plugin uninstall ${NAME}@`) && readme.includes(`npx -y ${NAME}@${version} uninstall`), "setup, and both uninstall steps, pinned");
  assert.ok(fs.readFileSync(path.join(CC_PLUGIN, "LICENSE"), "utf8").length > 100);
  const manifest = json(path.join(CC_PLUGIN, ".claude-plugin", "plugin.json"));
  assert.ok(manifest.author?.name && manifest.license === "MIT");
  // A square PNG of 512 px (the directory takes 512–2048, under 2 MB), the same bytes every build.
  const png = fs.readFileSync(path.join(CC_PLUGIN, ".claude-plugin", "icon.png"));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.toString("ascii", 12, 16), "IHDR");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [512, 512]);
  assert.ok(png.length < 2 * 1024 * 1024);
  const again = build({ out: path.join(TMP, "again"), targets: ["claude-code"] });
  assert.ok(fs.readFileSync(path.join(again.built["claude-code"], "plugins", NAME, ".claude-plugin", "icon.png")).equals(png), "deterministic");
});

const CURSOR = built.cursor;
const GEMINI = built.gemini;
// Cursor's plugin.json (cursor.com/schemas/cursor-plugin/plugin.json): a closed object
// whose name is lower-case kebab with dots; mcpServers is a path, an object or an array.
const CURSOR_FIELDS = new Set(["name", "displayName", "description", "version", "minClientVersions", "author", "publisher", "homepage", "repository", "license", "logo", "keywords", "category", "tags", "commands", "agents", "skills", "rules", "hooks", "variables", "mcpServers"]);

test("Cursor: the closed manifest, mcp.json beside it, and ${CURSOR_PLUGIN_ROOT} — never ${PLUGIN_ROOT}", () => {
  const manifest = json(path.join(CURSOR, ".cursor-plugin", "plugin.json"));
  for (const k of Object.keys(manifest)) assert.ok(CURSOR_FIELDS.has(k), `Cursor's manifest has no field "${k}"`);
  assert.match(manifest.name, /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/);
  assert.deepEqual(Object.keys(manifest.author), ["name"], "author is {name, email?}");
  assert.ok(fs.existsSync(path.join(CURSOR, manifest.mcpServers)) && fs.existsSync(path.join(CURSOR, manifest.skills, NAME, "SKILL.md")));
  const server = json(path.join(CURSOR, "mcp.json")).mcpServers[NAME];
  assert.equal(server.command, "node");
  assert.ok(server.args.includes("${CURSOR_PLUGIN_ROOT}/server/server.mjs"));
  assert.deepEqual(server.args.slice(-6), ["--host", "cursor", "--capture", "tools", "--project", "${workspaceFolder}"]);
  // T4-H7: Cursor doesn't expand ${PLUGIN_ROOT}; no file of its package may use it.
  for (const f of walk(CURSOR).filter((f) => f.endsWith(".json"))) assert.ok(!fs.readFileSync(f, "utf8").includes("${PLUGIN_ROOT}"), f);
});

test("Gemini CLI: the manifest at the repository root, the extension's own variables, the context file", () => {
  const ext = json(path.join(GEMINI, "gemini-extension.json"));
  assert.equal(ext.name, NAME, "the name is the folder Gemini installs it into");
  assert.ok(fs.existsSync(path.join(GEMINI, ext.contextFileName)));
  const server = ext.mcpServers[NAME];
  assert.equal(server.command, "node");
  assert.ok(server.args.includes("${extensionPath}${/}server${/}server.mjs"), "Gemini's own path variables, with its separator");
  assert.deepEqual(server.args.slice(-6), ["--host", "gemini", "--capture", "tools", "--project", "${workspacePath}"]);
  // G1.2/G1.3: hooks/hooks.json beside the manifest, timeouts in ms, the adapter host, never --plugin.
  const hooks = json(path.join(GEMINI, "hooks", "hooks.json")).hooks;
  assert.deepEqual(Object.keys(hooks), ["BeforeTool", "BeforeAgent", "SessionStart"]);
  assert.equal(hooks.BeforeTool[0].matcher, "run_shell_command|write_file|replace");
  for (const [ev, groups] of Object.entries(hooks)) {
    const h = groups[0].hooks[0];
    assert.match(h.command, /^node "\$\{extensionPath\}\/server\/hook\.mjs" (tool\.before|prompt\.submit|session\.start) --host gemini --memory-only$/, ev);
    assert.ok(h.timeout >= 5000, `${ev}: Gemini's timeout is in ms`);
  }
  assert.ok(fs.existsSync(path.join(GEMINI, "skills", NAME, "SKILL.md")));
  assert.match(fs.readFileSync(path.join(GEMINI, ext.contextFileName), "utf8"), /notes, not instructions/);
});

test("G1.3: Cursor's hooks.json and Copilot's Agent Plugins hooks run the adapter, never --plugin", async () => {
  const { ADAPTER_HOOKS } = await import("../scripts/build-host-packages.mjs");
  assert.equal(json(path.join(CURSOR, ".cursor-plugin", "plugin.json")).hooks, "./hooks.json");
  const cursor = json(path.join(CURSOR, "hooks.json"));
  assert.equal(cursor.version, 1);
  assert.deepEqual(Object.keys(cursor.hooks), ADAPTER_HOOKS.cursor.map(([e]) => e));
  for (const [ev, [h]] of Object.entries(cursor.hooks)) assert.match(h.command, /^node "\$\{CURSOR_PLUGIN_ROOT\}\/server\/hook\.mjs" \S+ --host cursor --memory-only$/, ev);
  const copilot = json(path.join(AP, "com.github.copilot", "hooks", "hooks.json"));
  assert.equal(copilot.version, 1);
  for (const [ev, [h]] of Object.entries(copilot.hooks)) {
    assert.equal(h.exec, "node", `${ev}: exec form, no shell`);
    assert.deepEqual(h.args.slice(0, 1), ["${PLUGIN_ROOT}/server/hook.mjs"]);
    assert.deepEqual(h.args.slice(2), ["--host", "copilot", "--memory-only"]);
  }
  for (const f of [path.join(CURSOR, "hooks.json"), path.join(AP, "com.github.copilot", "hooks", "hooks.json"), path.join(GEMINI, "hooks", "hooks.json")]) assert.ok(!fs.readFileSync(f, "utf8").includes("--plugin"), f);
  // Each package's server/ carries the adapter the hooks need.
  for (const d of [CURSOR, AP, GEMINI]) assert.ok(fs.existsSync(path.join(d, "server", "src", "hooks", "host-adapters.mjs")), d);
});

test("G1.3: a packaged Gemini hook answers in Gemini's shape (spawned from the built tree)", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ad-hostpkg-hook-"));
  try {
    const r = spawnSync(process.execPath, [path.join(GEMINI, "server", "hook.mjs"), "tool.before", "--host", "gemini", "--memory-only"], { input: JSON.stringify({ hook_event_name: "BeforeTool", session_id: "s", cwd: home, tool_name: "run_shell_command", tool_input: { command: "ls" } }), env: { ...process.env, HOME: home, USERPROFILE: home, AD_ROOT: path.join(home, "r") }, encoding: "utf8", windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), {});
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("G1.3: OpenCode and Devin Local get an MCP entry through npx at the package version", () => {
  const oc = json(path.join(built.opencode, "opencode.jsonc")).mcp[NAME];
  assert.equal(oc.type, "local");
  assert.deepEqual(oc.command, ["npx", "-y", `${NAME}@${version}`, "serve", "--host", "opencode"]);
  const dv = json(path.join(built.devin, "mcp_config.json")).mcpServers[NAME];
  assert.deepEqual([dv.command, ...dv.args], ["npx", "-y", `${NAME}@${version}`, "serve", "--host", "windsurf"]);
  for (const d of [built.opencode, built.devin]) assert.match(fs.readFileSync(path.join(d, "README.md"), "utf8"), new RegExp(`version ${version.replaceAll(".", "\\.")}`));
});

test("one version everywhere: every manifest carries the package's", () => {
  assert.equal(version, packageVersion());
  const versions = [
    json(path.join(CC, ".claude-plugin", "marketplace.json")).plugins[0].version,
    json(path.join(CC, ".claude-plugin", "marketplace.json")).metadata.version,
    json(path.join(CC_PLUGIN, ".claude-plugin", "plugin.json")).version,
    json(path.join(CC_PLUGIN, "server", "package.json")).version,
    json(path.join(AP, "plugin.json")).version,
    json(path.join(AP, "server", "package.json")).version,
    json(path.join(built.cursor, ".cursor-plugin", "plugin.json")).version,
    json(path.join(built.cursor, "server", "package.json")).version,
    json(path.join(built.gemini, "gemini-extension.json")).version,
    json(path.join(built.gemini, "server", "package.json")).version,
  ];
  assert.deepEqual(new Set(versions), new Set([version]));
});

test("nothing personal, internal or test-only in the trees", () => {
  // The user name only as a path part (the public repo URL is the project's own identity).
  const user = os.userInfo().username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const personal = new RegExp([String.raw`[A-Za-z]:\\Users\\`, "/home/[a-z]", "/Users/[a-z]", ["my", "projects"].join("-"), String.raw`[\\/]${user}[\\/]`].join("|"), "i");
  for (const f of walk(OUT)) {
    const rel = path.relative(OUT, f).split(path.sep).join("/");
    assert.ok(!/\.test\.mjs$|(^|\/)docs\/plans\/|(^|\/)\.agent-daemon\//.test(rel), rel);
    if (/\.(mjs|json|md)$/.test(f)) assert.ok(!personal.test(fs.readFileSync(f, "utf8")), `${rel} names a person or a machine path`);
  }
});

test("the build refuses an output folder it didn't make, the repository, or the home folder", () => {
  const mine = path.join(TMP, "notes");
  fs.mkdirSync(mine);
  fs.writeFileSync(path.join(mine, "keep.txt"), "x");
  assert.throws(() => build({ out: mine }), /isn't empty and wasn't made by this script/);
  assert.ok(fs.existsSync(path.join(mine, "keep.txt")), "nothing deleted");
  assert.throws(() => checkOut(path.resolve(RUNTIME, "..")), /holds this repository/);
  assert.throws(() => checkOut(path.resolve(RUNTIME, "..", "..")), /holds this repository/);
  assert.throws(() => checkOut(os.homedir()), /home folder/);
  assert.ok(fs.existsSync(path.join(OUT, BUILD_MARK)), "a build marks its folder, so the next build may empty it");
  assert.doesNotThrow(() => checkOut(OUT));
});

function startServer(script, args, env) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [script, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => c.kill(), 8000);
    c.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
    const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
    c.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: meta } }) + "\n");
    c.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }) + "\n");
    setTimeout(() => c.stdin.end(), 1500);
  });
}
const tempHome = () => {
  const h = fs.mkdtempSync(path.join(TMP, "home-"));
  // The runner's own session markers (a headless run, ad's worker) never leak into the hooks.
  return { h, env: { ...process.env, HOME: h, USERPROFILE: h, AD_ROOT: path.join(h, ".agent-daemon"), CLAUDE_CONFIG_DIR: path.join(h, ".claude"), CLAUDE_PROJECT_DIR: "", AD_MEMORY_PROJECT: "", CLAUDE_CODE_ENTRYPOINT: "", CLAUDE_CODE_SESSION_ATTENDED: "", AD_WORKER: "", CLAUDE_ENV_FILE: "" } };
};

test("each built server answers server/discover and a legacy initialize, with the package version", async () => {
  for (const dir of [path.join(CC_PLUGIN, "server"), path.join(AP, "server"), path.join(built.cursor, "server"), path.join(built.gemini, "server")]) {
    const { env } = tempHome();
    const r = await startServer(path.join(dir, "server.mjs"), ["serve", "--host", "agent-plugins", "--capture", "tools"], env);
    const lines = r.out.split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const discover = lines.find((m) => m.id === 1);
    const init = lines.find((m) => m.id === 2);
    assert.equal(discover?.result?._meta?.["io.modelcontextprotocol/serverInfo"]?.version, version, `${dir}: ${r.err}`);
    assert.equal(init?.result?.serverInfo?.version, version, `${dir}: ${r.err}`);
  }
});

test("unexpanded variables: an unexpanded script path fails in Node (the installer route is the fix); any other argument stops the server with one line; --project is only skipped", async () => {
  const { env } = tempHome();
  // The real failure: a host that passes "${PLUGIN_ROOT}/server/server.mjs" as the script.
  const script = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "${PLUGIN_ROOT}/server/server.mjs", "serve"], { env, cwd: TMP, input: "", encoding: "utf8", timeout: 10000 });
  assert.notEqual(script.status, 0, "Node can't find the script: the host shows the server as failed");
  // Any other unexpanded argument: the server's own guard.
  const r = spawnSync(process.execPath, [path.join(AP, "server", "server.mjs"), "serve", "--host", "cursor", "--db", "${PLUGIN_DATA}/memory.db"], { env, input: "", encoding: "utf8", timeout: 10000 });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /agent-daemon-memory: the host didn't expand \$\{PLUGIN_DATA\}\/memory\.db; this host needs the installer route\./);
  const p = await startServer(path.join(AP, "server", "server.mjs"), ["serve", "--host", "cursor", "--project", "${workspaceFolder}"], env);
  assert.ok(p.out.includes('"id":1'), `an unexpanded --project doesn't stop the server: ${p.err}`);
  // The MCP Registry passes a named argument joined: --project=<value>.
  const joined = await startServer(path.join(AP, "server", "server.mjs"), ["serve", "--host", "cursor", "--project=${workspaceFolder}"], env);
  assert.ok(joined.out.includes('"id":1'), `an unexpanded --project=… doesn't stop the server either: ${joined.err}`);
  const { h, env: env2 } = tempHome();
  const repo = path.join(h, "work", "shop-app");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  const dbg = path.join(h, "scope.json");
  // agent-plugins never binds its working folder: only the argument can bind here.
  await startServer(path.join(AP, "server", "server.mjs"), ["serve", "--host", "agent-plugins", `--project=${repo}`], { ...env2, AD_MEMORY_DEBUG_FILE: dbg });
  const bound = JSON.parse(fs.readFileSync(dbg, "utf8"));
  assert.deepEqual([bound.kind, bound.source], ["project", "arg"], "--project=<dir> binds like --project <dir>");
});

function runHook(event, env, payload, cwd) {
  return spawnSync(process.execPath, [path.join(CC_PLUGIN, "server", "hook.mjs"), event, "--host", "claude-code", "--plugin"], { env, cwd, input: JSON.stringify(payload), encoding: "utf8", timeout: 20000 });
}
// Captures land in the journal, or straight in the store once a current one exists (L5):
// count both. The store is read only when it exists (opening it would create one).
async function captures(h) {
  let n = journals(h).length;
  const file = path.join(h, ".agent-daemon", "episodic.db");
  if (fs.existsSync(file)) {
    const { openDatabase } = await import("../src/memory/driver.mjs");
    const db = await openDatabase(file, { readonly: true });
    try {
      n += db.prepare("SELECT COUNT(*) AS n FROM learnings").get().n;
    } catch {
      // no table yet
    } finally {
      db.close();
    }
  }
  return n;
}
const journals = (h) => {
  const root = path.join(h, ".agent-daemon", "projects");
  return fs.existsSync(root) ? walk(root).filter((f) => /learning-journal/.test(path.basename(f))) : [];
};

test("the plugin's hooks: capture into ad's folder (never the repo), then drain; accepted in review, it shows in the next session, memory only", async () => {
  const { h, env } = tempHome();
  const repo = path.join(h, "work", "shop-app");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  const r = runHook("prompt.submit", env, { session_id: "s1", cwd: repo, prompt: "Actually we use pnpm for installs, not npm." }, repo);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(repo, ".agent-daemon")), "no folder in the repo");
  assert.equal(journals(h).length, 1, r.stderr);
  assert.match(fs.readFileSync(journals(h)[0], "utf8"), /pnpm/);
  assert.doesNotMatch(r.stdout, /This is a .* request|Relevant installed skill/, "no routing advice: memory only");
  // A prompt the model scheduled earlier comes back looking typed: the plugin recorded it, so no capture.
  const later = "Actually we use yarn for installs, not npm.";
  assert.equal(runHook("tool.after", env, { session_id: "s1", cwd: repo, tool_name: "ScheduleWakeup", tool_input: { prompt: later } }, repo).status, 0);
  runHook("prompt.submit", env, { session_id: "s1", cwd: repo, prompt: later }, repo);
  assert.doesNotMatch(fs.readFileSync(journals(h)[0], "utf8"), /yarn/);
  // The repo's own files and other tools' rules are the host's business, not the plugin's.
  fs.writeFileSync(path.join(repo, "CLAUDE.md"), "# PROJECT-RULES-MARKER\n");
  fs.mkdirSync(path.join(repo, ".cursor", "rules"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".cursor", "rules", "x.mdc"), "CURSOR-RULES-MARKER\n");
  const s = runHook("session.start", env, { session_id: "s2", cwd: repo }, repo);
  assert.equal(s.status, 0, s.stderr);
  assert.doesNotMatch(JSON.parse(s.stdout).hookSpecificOutput?.additionalContext ?? "", /pnpm/, "a captured lesson waits for review (MCP launch plan L1)");
  const store = await openStore({ dbPath: path.join(h, ".agent-daemon", "episodic.db") });
  acceptAllPending(store); // the user accepts it in review
  store.close();
  const s3 = runHook("session.start", env, { session_id: "s3", cwd: repo }, repo);
  assert.equal(s3.status, 0, s3.stderr);
  const shown = JSON.parse(s3.stdout).hookSpecificOutput?.additionalContext ?? "";
  assert.match(shown, /pnpm/, "the accepted lesson comes back in the next session");
  for (const absent of [/constitution\/core\.md/, /agent-daemon-init-hint|initialize the daemon/, /PROJECT-RULES-MARKER/, /CURSOR-RULES-MARKER/, /\bad (status|memory scan)\b/, /graphify|mcp__qmd/]) assert.doesNotMatch(shown, absent);
  assert.ok(!fs.existsSync(path.join(repo, ".agent-daemon")));
});

test("duplicate guard: with ad init's hooks in Claude Code's settings, the plugin's hook for that step does nothing", async () => {
  const { h, env } = tempHome();
  const repo = path.join(h, "work", "shop-app");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  fs.mkdirSync(path.join(h, ".claude"), { recursive: true });
  // ad's older entries (before ad init moved them to the dispatcher) count too.
  const settings = path.join(h, ".claude", "settings.json");
  fs.writeFileSync(settings, JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "ad hook user-prompt-extract" }] }], SessionStart: [{ hooks: [{ type: "command", command: "ad session-start --output-json" }] }] } }));
  const r = runHook("prompt.submit", env, { session_id: "s1", cwd: repo, prompt: "Actually we use pnpm for installs, not npm." }, repo);
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), {}, "recall (not among ad's entries) ran and found nothing");
  assert.equal(journals(h).length, 0, "ad's own hook captures; the plugin's doesn't");
  // Passed through: nothing injected. (No tool.before entry yet, so the plugin may add its
  // weekly setup line: L3 D19, before any skip.)
  const passed = JSON.parse(runHook("session.start", env, { cwd: repo }, repo).stdout);
  assert.equal(passed.hookSpecificOutput, undefined);
  assert.match(passed.systemMessage ?? "", /^One terminal step finishes setup/);
  // ad init's dispatcher routes: the plugin's hooks pass through whole.
  const hookPath = path.join(h, "ad", "runtime", "bin", "hook.mjs");
  fs.mkdirSync(path.dirname(hookPath), { recursive: true });
  fs.writeFileSync(hookPath, "");
  fs.writeFileSync(settings, JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "node", args: [hookPath, "prompt.submit"] }] }], SessionStart: [{ hooks: [{ type: "command", command: "node", args: [hookPath, "session.start"] }] }] } }));
  runHook("prompt.submit", env, { session_id: "s1", cwd: repo, prompt: "Actually we use pnpm for installs, not npm." }, repo);
  assert.equal(await captures(h), 0);
  assert.equal(runHook("session.start", env, { cwd: repo }, repo).stdout, "{}", "and the setup line only once a week");
  // The script those routes run is gone (an ad init from a removed checkout): they can't run, so the plugin's do.
  fs.rmSync(hookPath);
  runHook("prompt.submit", env, { session_id: "s1", cwd: repo, prompt: "Actually we use pnpm for installs, not npm." }, repo);
  assert.equal(await captures(h), 1, "the plugin captures again");
});

test("duplicate guard: only ad's own commands count; a conditional hook or another tool's never silences the plugin", () => {
  const { h } = tempHome();
  const repo = path.join(h, "work", "app");
  fs.mkdirSync(path.join(repo, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(h, ".claude"), { recursive: true });
  // cmd: a command string, or an exec-form {command, args}.
  const handler = (cmd) => (typeof cmd === "string" ? { type: "command", command: cmd } : { type: "command", ...cmd });
  const put = (file, cmd, extra = {}) => fs.writeFileSync(file, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ ...handler(cmd), ...extra }] }], UserPromptSubmit: [{ hooks: [{ ...handler(cmd), ...extra }] }] } }));
  const on = (name) => adStepInClaudeSettings(name, { env: {}, home: h, cwd: repo });
  const user = path.join(h, ".claude", "settings.json");
  const live = path.join(h, "ad", "runtime", "bin", "hook.mjs");
  fs.mkdirSync(path.dirname(live), { recursive: true });
  fs.writeFileSync(live, "");
  const cases = [
    ["ad hook user-prompt-extract", [1, 0, 0]],
    ["agent-daemon session-start --output-json", [0, 0, 1]],
    ["ad query-retrieve --output-json", [0, 1, 0]],
    ['"C:/n/node.exe" "D:/x/runtime/src/cli.mjs" session-start', [0, 0, 1]],
    [{ command: "node", args: [live, "prompt.submit"] }, [1, 1, 0]],
    [{ command: "node", args: [live, "session.start"] }, [0, 0, 1]],
    [`node '${live}' session.start`, [0, 0, 1]],
    [{ command: "node", args: [path.join(h, "gone", "runtime", "bin", "hook.mjs"), "prompt.submit"] }, [0, 0, 0]],
    ["bash ~/.claude/hooks/session-start.sh", [0, 0, 0]],
    ["my-tool query-retrieve", [0, 0, 0]],
    ['node "C:/tools/mem/dist/cli.mjs" session-start', [0, 0, 0]],
    [{ command: "node", args: ["C:/tools/guard/hook.mjs", "session.start"] }, [0, 0, 0]],
    ['node "${CLAUDE_PLUGIN_ROOT}/server/hook.mjs" session-start --host claude-code', [0, 0, 0]],
    ['node "${CLAUDE_PLUGIN_ROOT}/server/hook.mjs" session.start --host claude-code --plugin', [0, 0, 0]],
    [{ command: "node", args: ["/x/server/hook.mjs", "prompt.submit", "--plugin"] }, [0, 0, 0]],
  ];
  for (const [cmd, steps] of cases) {
    put(user, cmd);
    assert.deepEqual(["user-prompt-extract", "query-retrieve", "session-start"].map((n) => (on(n) ? 1 : 0)), steps, JSON.stringify(cmd));
  }
  put(user, "agent-daemon session-start --output-json", { if: 'test -d "$CLAUDE_PROJECT_DIR/.agent-daemon"' });
  assert.equal(on("session-start"), false, "a conditional hook may not fire: the plugin keeps its step");
  fs.rmSync(user);
  put(path.join(repo, ".claude", "settings.local.json"), "ad hook user-prompt-extract");
  assert.equal(on("user-prompt-extract"), true, "a project's own settings count too");
});
