// L9 / FINAL-PLAN A2b: `agent-daemon-memory accept --host claude-code|codex` walks the
// activation path against fixture hosts (temp HOME, temp ad root) and writes one acceptance
// record with every support-matrix field, without changing the user's memory: the store and
// everything else under ad's root are byte-identical afterwards (only the record is new).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const made = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const { makeContext, install } = await import("agent-daemon-memory/src/memory-install/install.mjs");
const { accept, parseAcceptFlags, claudeSurface, RECORD_FIELDS, ACCEPT_SCHEMA, NEXT_STEP } = await import("agent-daemon-memory/src/memory-install/accept.mjs");
const { main } = await import("agent-daemon-memory/src/memory-install/cli.mjs");
const { PRODUCT } = await import("agent-daemon-memory/src/product.mjs");

/** A fake home and ad root; codex: an installed MCP entry; plugin: Claude Code's plugin, served by this clone. */
async function home({ codex = false, plugin = false, hosts = [], env: extraEnv = {} } = {}) {
  const h = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ad-accept-test-")));
  made.push(h);
  for (const d of [".codex", ".claude", ".cursor", ".copilot", ".gemini"]) fs.mkdirSync(path.join(h, d), { recursive: true });
  const env = { HOME: h, USERPROFILE: h, CODEX_HOME: path.join(h, ".codex"), CLAUDE_CONFIG_DIR: path.join(h, ".claude"), AD_ROOT: path.join(h, ".agent-daemon"), PATH: process.env.PATH, ...extraEnv };
  if (process.env.AD_SQLITE_DRIVER) env.AD_SQLITE_DRIVER = process.env.AD_SQLITE_DRIVER;
  // A fake codex that answers --version (doctor's codexVersionOf asks it).
  const fakeCodex = path.join(h, "fake-codex.mjs");
  fs.writeFileSync(fakeCodex, "process.stdout.write('codex-cli 0.163.0\\n');\n");
  const lines = [];
  const ctx = makeContext({
    env,
    home: h,
    root: env.AD_ROOT,
    resolve: (n) => (n === "codex" ? { cmd: process.execPath, prefix: [fakeCodex] } : null),
    out: (l) => lines.push(String(l)),
    isTTY: () => false,
    noSetup: true,
    claudeVersion: async () => "2.1.200",
  });
  if (codex) assert.equal(await install({ ctx, yes: true, hosts: ["codex"] }), 0, lines.join("\n"));
  if (hosts.length) assert.equal(await install({ ctx, yes: true, hosts }), 0, lines.join("\n"));
  if (plugin) {
    const id = `${PRODUCT.plugin}@${PRODUCT.marketplace}`;
    const installPath = path.join(h, ".claude", "plugins", "cache", "x", PRODUCT.plugin, "3.2.0");
    fs.mkdirSync(path.join(installPath, "server", "bin"), { recursive: true });
    fs.writeFileSync(path.join(installPath, "server", "bin", "hook.mjs"), "");
    // The plugin's server, standing in for the bundled one: this clone's CLI serves.
    const cli = pathToFileURL(fileURLToPath(import.meta.resolve("agent-daemon-memory/src/memory-install/cli.mjs"))).href;
    fs.writeFileSync(path.join(installPath, "server", "server.mjs"), `const { main } = await import(${JSON.stringify(cli)});\nawait main();\n`);
    fs.writeFileSync(path.join(h, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { [id]: [{ scope: "user", installPath, version: "3.2.0" }] } }));
  }
  // The user's store exists before accept runs, with a project of theirs in it.
  const { open } = await import("agent-daemon-memory/src/memory/sqlite.mjs");
  fs.mkdirSync(env.AD_ROOT, { recursive: true });
  const db = await open({ dbPath: path.join(env.AD_ROOT, "episodic.db"), prefer: "node:sqlite" });
  db?.close();
  // Drop an index the schema recreates: any read-write open (schema, migrations) then rewrites the
  // file on every OS, so the "unchanged" check catches it even where SQLite would skip a no-op write.
  const { DatabaseSync } = await import("node:sqlite");
  const raw = new DatabaseSync(path.join(env.AD_ROOT, "episodic.db"));
  raw.exec("DROP INDEX IF EXISTS idx_sessions_project; PRAGMA wal_checkpoint(TRUNCATE);");
  raw.close();
  fs.writeFileSync(path.join(env.AD_ROOT, "projects.json"), JSON.stringify({ schemaVersion: 1, revision: 1, projects: [{ id: "p1", name: "shop-app", paths: [] }] }));
  lines.length = 0;
  return { h, env, ctx, lines };
}

/** Every file under ad's root (but the acceptance records) → its sha256. */
function snapshot(root) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(root, p);
      if (rel === "acceptance") continue;
      if (e.isDirectory()) walk(p);
      // SQLite's sidecars: the shared-memory index is not data; a write-ahead log must be empty.
      else if (rel === "episodic.db-shm") continue;
      else if (rel === "episodic.db-wal") assert.equal(fs.statSync(p).size, 0, "the store has unflushed writes");
      // Bytes and the modified time: a write that leaves the same bytes (a no-op migration, upkeep) still counts.
      else out[rel] = `${crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")} ${fs.statSync(p).mtimeMs}`;
    }
  };
  walk(root);
  return out;
}

function assertEveryField(rec) {
  for (const k of RECORD_FIELDS) assert.ok(k in rec, `field ${k} is missing: ${JSON.stringify(rec)}`);
  // Only a host with no route has no install command to name.
  for (const k of RECORD_FIELDS) if (k !== "installCommand" || rec.route !== "none") assert.ok(rec[k] !== null, `field ${k} is null`);
  assert.equal(rec.schema, ACCEPT_SCHEMA);
  assert.match(rec.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(rec.package.name, PRODUCT.package);
  assert.ok(rec.package.version);
  assert.ok(rec.os.platform && rec.os.release && rec.os.arch && rec.os.node);
  assert.ok(rec.host.id && rec.host.name);
  assert.equal(typeof rec.toolsVisible.ok, "boolean");
  assert.equal(typeof rec.projectBound.ok, "boolean");
  assert.ok(rec.capturePath.path);
  assert.ok(rec.recallCheck.probe && rec.recallCheck.inHost);
  assert.ok(Array.isArray(rec.manualSteps));
}

test("flags: host required, surface only for claude-code, recall passed|failed", () => {
  assert.match(parseAcceptFlags([]).error, /--host must be/);
  assert.match(parseAcceptFlags(["--host", "windsurf"]).error, /--host must be/);
  assert.match(parseAcceptFlags(["--host", "codex", "--surface", "cli"]).error, /claude-code only/);
  assert.match(parseAcceptFlags(["--host", "claude-code", "--surface", "web"]).error, /--surface must be/);
  assert.match(parseAcceptFlags(["--host", "codex", "--recall", "yes"]).error, /passed or failed/);
  assert.match(parseAcceptFlags(["--host", "codex", "--out"]).error, /needs a value/);
  assert.match(parseAcceptFlags(["--host", "codex", "--bogus"]).error, /unknown option/);
  assert.deepEqual(parseAcceptFlags(["--host", "claude-code", "--surface", "desktop", "--recall", "passed", "--out", "a.json"]), { host: "claude-code", surface: "desktop", recall: "passed", out: "a.json" });
});

test("surface: the flag wins; else a known CLAUDE_CODE_ENTRYPOINT; else unknown", () => {
  assert.deepEqual(claudeSurface("cli", { CLAUDE_CODE_ENTRYPOINT: "claude-vscode" }), { value: "cli", source: "--surface" });
  assert.equal(claudeSurface(undefined, { CLAUDE_CODE_ENTRYPOINT: "claude-desktop" }).value, "desktop");
  assert.equal(claudeSurface(undefined, { CLAUDE_CODE_ENTRYPOINT: "claude-vscode" }).value, "vscode");
  assert.equal(claudeSurface(undefined, { CLAUDE_CODE_ENTRYPOINT: "cli" }).value, "cli");
  assert.equal(claudeSurface(undefined, { CLAUDE_CODE_ENTRYPOINT: "sdk-ts" }).value, null);
  assert.equal(claudeSurface(undefined, {}).value, null);
});

test("codex (installer): every field, /hooks trust, the store and ad's root unchanged", async () => {
  const t = await home({ codex: true });
  const before = snapshot(t.env.AD_ROOT);
  const file = path.join(t.h, "out", "codex.json");
  const code = await accept(["--host", "codex", "--out", file], { ctx: t.ctx, cwd: t.h, out: (l) => t.lines.push(l) });
  const rec = JSON.parse(fs.readFileSync(file, "utf8"));
  assertEveryField(rec);
  assert.equal(rec.host.version, "0.163.0");
  assert.equal(rec.host.surface, undefined);
  assert.equal(rec.route, "installer");
  assert.match(rec.installCommand, /install --host codex/);
  assert.equal(rec.toolsVisible.ok, true, JSON.stringify(rec.toolsVisible));
  assert.ok(rec.toolsVisible.tools.includes("memory_search"));
  assert.equal(rec.projectBound.ok, true, JSON.stringify(rec.projectBound));
  assert.equal(rec.recallCheck.probe, "passed");
  assert.equal(rec.recallCheck.inHost, "manual");
  assert.ok(rec.hooksTrust && typeof rec.hooksTrust.ok === "boolean" && rec.hooksTrust.note);
  // setup never ran here: no hooks to trust, so the record says fail and names /hooks.
  assert.equal(rec.hooksTrust.ok, false);
  assert.ok(rec.failed.includes("hooksTrust"));
  assert.ok(rec.manualSteps.some((s) => /\/hooks/.test(s)));
  assert.equal(code, 1);
  // No home path in a record meant for a public issue.
  assert.ok(!JSON.stringify(rec).includes(t.h), "the record names the home folder");
  assert.deepEqual(snapshot(t.env.AD_ROOT), before, "accept changed ad's root");
  assert.ok(t.lines.some((l) => l.includes("codex.json")));
  assert.ok(t.lines.includes(NEXT_STEP));
});

test("claude-code (plugin): surface from the agent's shell, every field, store unchanged, default path", async () => {
  const t = await home({ plugin: true, env: { CLAUDE_CODE_ENTRYPOINT: "claude-vscode" } });
  const before = snapshot(t.env.AD_ROOT);
  const code = await accept(["--host", "claude-code", "--recall", "passed"], { ctx: t.ctx, cwd: t.h, out: (l) => t.lines.push(l), now: Date.parse("2026-12-01T10:00:00Z") });
  const file = path.join(t.env.AD_ROOT, "acceptance", "claude-code-2026-12-01.json");
  const rec = JSON.parse(fs.readFileSync(file, "utf8"));
  assertEveryField(rec);
  assert.deepEqual([rec.host.version, rec.host.surface, rec.host.surfaceSource], ["2.1.200", "vscode", "CLAUDE_CODE_ENTRYPOINT"]);
  assert.equal(rec.route, "plugin");
  assert.equal(rec.installCommand, `/plugin install ${PRODUCT.plugin}@${PRODUCT.marketplace}`);
  assert.equal(rec.toolsVisible.ok, true, JSON.stringify(rec.toolsVisible));
  assert.equal(rec.projectBound.ok, true, JSON.stringify(rec.projectBound));
  assert.equal(rec.capturePath.path, "hooks");
  assert.equal(rec.capturePath.ok, true, JSON.stringify(rec.capturePath));
  assert.deepEqual([rec.recallCheck.probe, rec.recallCheck.inHost], ["passed", "passed"]);
  assert.equal(rec.hooksTrust, undefined);
  assert.deepEqual(rec.failed, []);
  assert.equal(rec.result, "pass");
  assert.equal(code, 0);
  assert.deepEqual(snapshot(t.env.AD_ROOT), before, "accept changed ad's root");
  assert.ok(t.lines.some((l) => /Wrote ~\/\.agent-daemon\/acceptance\/claude-code-2026-12-01\.json/.test(l)), t.lines.join("\n"));
});

// FINAL-PLAN §7 W14: the beta hosts. Their installer entries bind the way the host starts them:
// Cursor from --project ${workspaceFolder}, VS Code and Gemini CLI from the working folder.
for (const host of ["cursor", "vscode", "gemini"]) {
  test(`${host} (installer): every field, bound, record tool saved, version and package route left to the tester`, async () => {
    const t = await home({ hosts: [host] });
    const before = snapshot(t.env.AD_ROOT);
    const file = path.join(t.h, "out", `${host}.json`);
    const code = await accept(["--host", host, "--recall", "passed", "--out", file], { ctx: t.ctx, cwd: t.h, out: (l) => t.lines.push(l) });
    const rec = JSON.parse(fs.readFileSync(file, "utf8"));
    assertEveryField(rec);
    assert.equal(rec.host.id, host);
    assert.equal(rec.host.version, null);
    assert.equal(rec.host.surface, undefined);
    assert.equal(rec.route, "installer");
    assert.match(rec.installCommand, new RegExp(`install --host ${host}`));
    assert.equal(rec.toolsVisible.ok, true, JSON.stringify(rec.toolsVisible));
    assert.equal(rec.projectBound.ok, true, JSON.stringify(rec.projectBound));
    assert.equal(rec.capturePath.path, "tools");
    assert.equal(rec.capturePath.ok, true, JSON.stringify(rec.capturePath));
    assert.equal(rec.hooksTrust, undefined);
    assert.ok(rec.manualSteps.some((s) => /host\.version/.test(s)));
    assert.ok(rec.manualSteps.some((s) => /installer's entry only/.test(s)));
    assert.deepEqual(rec.failed, [], JSON.stringify(rec));
    assert.equal(code, 0);
    assert.ok(!JSON.stringify(rec).includes(t.h), "the record names the home folder");
    assert.deepEqual(snapshot(t.env.AD_ROOT), before, "accept changed ad's root");
  });
}

test("nothing set up: route none, still one record, exit 1", async () => {
  const t = await home();
  const file = path.join(t.h, "none.json");
  const code = await accept(["--host", "claude-code", "--surface", "cli", "--out", file], { ctx: t.ctx, cwd: t.h, out: () => {} });
  const rec = JSON.parse(fs.readFileSync(file, "utf8"));
  assertEveryField(rec);
  assert.equal(rec.route, "none");
  assert.equal(rec.toolsVisible.ok, false);
  assert.equal(rec.recallCheck.probe, "not run");
  assert.ok(rec.failed.includes("route"));
  assert.equal(code, 1);
});

test("the package CLI: accept is a verb, not gated in the agent's shell; bad flags exit 2", async () => {
  const lines = [];
  assert.equal(await main(["accept", "--host", "nope"], { log: (l) => lines.push(l), env: { AD_TOOL_SHELL: "1" } }), 2);
  assert.match(lines.join("\n"), /--host must be/);
  lines.length = 0;
  await main(["--help"], { log: (l) => lines.push(l) });
  assert.match(lines.join("\n"), /accept --host claude-code\|codex/);
});

test("ad's clone routes `ad memory accept` to the package CLI", () => {
  const h = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ad-accept-cli-")));
  made.push(h);
  const env = { ...process.env, HOME: h, USERPROFILE: h };
  delete env.AD_ROOT;
  const r = spawnSync(process.execPath, [path.join(HERE, "..", "src", "cli.mjs"), "memory", "accept", "--host", "nope"], { env, encoding: "utf8", timeout: 60_000 });
  assert.match(`${r.stdout}${r.stderr}`, /--host must be claude-code or codex/);
});

test("cleanup never fails accept: a held probe folder is reported, with retries asked for", async () => {
  const { removeProbe } = await import("agent-daemon-memory/src/memory-install/accept.mjs");
  const calls = [];
  const busy = (dir, o) => {
    calls.push(o);
    throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${dir}'`), { code: "EBUSY" });
  };
  assert.equal(removeProbe("/x/ad-accept-1", busy), "/x/ad-accept-1");
  assert.deepEqual(calls[0], { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  assert.equal(removeProbe("/x/ad-accept-2", () => {}), null);

  const t = await home({ codex: true });
  const before = snapshot(t.env.AD_ROOT);
  const file = path.join(t.h, "held.json");
  let held = null;
  const code = await accept(["--host", "codex", "--out", file], { ctx: t.ctx, cwd: t.h, out: (l) => t.lines.push(l), rmProbe: (dir, o) => ((held = dir), busy(dir, o)) });
  const rec = JSON.parse(fs.readFileSync(file, "utf8"));
  assertEveryField(rec);
  assert.equal(rec.toolsVisible.ok, true);
  assert.deepEqual(rec.failed, ["hooksTrust"], "a cleanup failure is not a failed check");
  assert.equal(code, 1);
  assert.ok(rec.probeLeftover && held && rec.probeLeftover.endsWith(path.basename(held)), JSON.stringify(rec.probeLeftover));
  assert.ok(t.lines.some((l) => /couldn't remove the throw-away probe folder/.test(l)));
  fs.rmSync(held, { recursive: true, force: true });
  assert.deepEqual(snapshot(t.env.AD_ROOT), before);
});

test("smoke resolves only after the server has exited (Windows keeps a live child's folder locked)", async () => {
  const { smoke } = await import("agent-daemon-memory/src/memory-install/doctor.mjs");
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ad-accept-smoke-")));
  made.push(dir);
  const pidFile = path.join(dir, "pid");
  // Answers id 1, then keeps running (and ignores stdin closing) until it is killed.
  const script = `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }) + "\\n"); setInterval(() => {}, 1000);`;
  const r = await smoke({ command: process.execPath, args: ["-e", script] }, [{ id: 1, method: "ping" }], { cwd: dir, timeoutMs: 10000 });
  assert.ok(r.got[1]);
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  assert.throws(() => process.kill(pid, 0), /ESRCH/, "the child is still running after smoke resolved");
});
