// Tests for running Agent Daemon hooks inside Codex (Part 4):
// hooks.json rendering, host adaptation in hooks/io.mjs, harness setup, and
// the detached SessionEnd digest. Payload shapes mirror what codex 0.159.2
// sent in a live probe (SessionStart / UserPromptSubmit / SessionEnd) and
// the documented Bash / apply_patch tool payloads.

import { removeTempDirs } from "../testkit/temp-cleanup.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { codexHooksForProfile, psQuote, shQuote } from "../src/engine/codex/hooks-config.mjs";
import { HOOK_PATH } from "../src/hooks/routes.mjs";
import { normalizeEngineInput, patchPaths, renderDecision } from "../src/hooks/io.mjs";
import { ensureHarnessSetup, installedProfile, MEMORY_SERVER_ID, mergeManagedBlock, renderHarnessBlock } from "../src/harness/setup.mjs";
import { detachedDigestArgs, spawnDetachedDigest } from "../src/hooks/session-end-digest.mjs";
import { digestArgs } from "../src/hooks/engine-session-end.mjs";
import { createEngine } from "../src/engine/index.mjs";

const CLI = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
const SESSION_END_SCRIPT = fileURLToPath(new URL("../src/hooks/engine-session-end.mjs", import.meta.url));
const FAKE = fileURLToPath(new URL("../testkit/fake-codex-app-server.mjs", import.meta.url));

function runNode(args, stdinObj) {
  return new Promise((res) => {
    const child = spawn(process.execPath, args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("close", (code) => res({ code, out }));
    child.stdin.end(JSON.stringify(stdinObj));
  });
}

test("hooks.json: engine events only, every hook through the dispatcher, Edit|Write matcher, ≥10 s timeouts, --host ad", async () => {
  const { hooks } = await codexHooksForProfile("developer", { launcher: null, node: "C:\\Program Files\\nodejs\\node.exe", hook: "D:\\Program Files\\ad\\runtime\\bin\\hook.mjs" });
  // PreCompact: G3.1 handoff writes a checkpoint packet before compaction (docs/memory/cross-agent-handoff.md).
  // Stop: G4.2 claim check (5 Dec 2026), routed through the dispatcher as `stop`; report-only, off by default.
  assert.deepEqual(Object.keys(hooks).sort(), ["PostToolUse", "PreCompact", "PreToolUse", "SessionEnd", "SessionStart", "Stop", "UserPromptSubmit"]);
  assert.deepEqual(hooks.Stop.map((g) => g.hooks[0].command.split(" ").at(-3)), ["stop"]);
  const all = Object.values(hooks).flat().flatMap((g) => g.hooks);
  assert.ok(all.every((h) => h.command.includes("--host ad") && h.commandWindows.includes("--host ad")));
  assert.ok(all.every((h) => h.commandWindows.startsWith("& 'C:\\Program Files\\nodejs\\node.exe' 'D:\\Program Files\\ad\\runtime\\bin\\hook.mjs' ")));
  assert.ok(!JSON.stringify(hooks).includes("cli.mjs"), "no hook loads the full CLI");
  const nonEnd = Object.entries(hooks).filter(([e]) => e !== "SessionEnd").flatMap(([, g]) => g).flatMap((g) => g.hooks);
  assert.ok(nonEnd.every((h) => h.timeout >= 10), "node + PowerShell cold start needs headroom");
  assert.ok(!JSON.stringify(hooks).includes("skill.use"), "Claude-only routes are skipped");
  assert.deepEqual(hooks.PostToolUse.map((g) => g.matcher), ["Bash|Edit|Write"], "one route: the post-tool steps together");
  assert.deepEqual(hooks.PreToolUse.map((g) => [g.matcher, g.hooks[0].command.split(" ").at(-3)]), [["Bash|Write|Edit", "tool.before"]], "the rules check, on every install");
  assert.equal(hooks.SessionStart[0].hooks[0].additionalContextLimit, 3000);
});

test("SessionEnd: session.end within Codex's 3 s cap (it only spawns the digest)", async () => {
  const { hooks } = await codexHooksForProfile("developer", { launcher: null });
  const h = hooks.SessionEnd[0].hooks[0];
  assert.equal(h.timeout, 3);
  assert.ok(h.command.includes(`${shQuote(HOOK_PATH)} session.end --host ad`));
  const src = readFileSync(SESSION_END_SCRIPT, "utf8");
  const imports = [...src.matchAll(/^import .* from "([^"]+)"/gm)].map((m) => m[1]);
  assert.ok(imports.every((i) => i.startsWith("node:")), `the digest launcher: only node builtins, got ${imports}`);
});

test("security profile adds the Bash guard and MCP audit as PreToolUse routes", async () => {
  const { hooks } = await codexHooksForProfile("security", { launcher: null });
  assert.deepEqual(hooks.PreToolUse.map((g) => g.matcher).sort(), ["Bash", "Bash|Write|Edit", "mcp__.*"]);
});

test("shell quoting survives ASCII and typographic quotes in paths", () => {
  assert.equal(psQuote("C:\\O'Brien\\node.exe"), "'C:\\O''Brien\\node.exe'");
  assert.equal(psQuote("C:\\Sam\u2019s\\x"), "'C:\\Sam\u2019\u2019s\\x'");
  assert.equal(psQuote("C:\\$HOME `x"), "'C:\\$HOME `x'", "$ and backtick are literal in single quotes");
  assert.equal(shQuote("/home/o'brien/node"), "'/home/o'\\''brien/node'");
});

test("renderDecision adapts output per host", () => {
  const engine = (kind, v, event) => renderDecision(kind, v, { host: "ad", event });
  assert.deepEqual(engine("approve"), {}, "the engine marks decision:approve as a failed hook");
  assert.deepEqual(engine("block", "no", "PreToolUse"), {
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "no" },
  });
  assert.deepEqual(engine("block", "no", "UserPromptSubmit"), { decision: "block", reason: "no" });
  assert.deepEqual(engine("advise", "ctx", "UserPromptSubmit"), { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "ctx" } });
  assert.deepEqual(renderDecision("approve", null, { host: "codex" }), {}, "the old value still gives the engine's shape");
  const claude = (kind, v) => renderDecision(kind, v, { host: "claude" });
  assert.deepEqual(claude("approve"), {}, "never an allow: Claude Code reads decision:approve on PreToolUse as allow and skips the user's permission prompt");
  assert.deepEqual(claude("block", "no"), { decision: "block", reason: "no" });
  assert.deepEqual(claude("advise", "ctx"), { additionalContext: "ctx" });
});

test("apply_patch input is normalized to file paths", () => {
  const cwd = resolve(tmpdir(), "repo");
  const patch = [
    "*** Begin Patch",
    "*** Update File: src/a.js",
    "@@",
    "-x",
    "+y",
    "*** Add File: b.ts",
    "+new",
    "*** Update File: old.js",
    "*** Move to: moved/new.js",
    "*** Delete File: gone.js",
    "*** End Patch",
  ].join("\n");
  assert.deepEqual(patchPaths(patch, cwd), ["src/a.js", "b.ts", "old.js", "moved/new.js", "gone.js"].map((p) => resolve(cwd, p)));
  const n = normalizeEngineInput({ tool_name: "apply_patch", cwd, tool_input: { command: patch } });
  assert.equal(n.tool_input.file_path, resolve(cwd, "src/a.js"));
  assert.equal(n.tool_input.file_paths.length, 5);
  assert.deepEqual(normalizeEngineInput({ tool_name: "Bash", tool_response: "ok\n" }).tool_response, { output: "ok\n" });
});

test("bash-pre under --host ad denies with the PreToolUse shape", async () => {
  const { code, out } = await runNode([CLI, "hook", "bash-pre", "--host", "ad"], {
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command: "git push --no-verify" },
    session_id: "s",
    cwd: tmpdir(),
  });
  assert.equal(code, 0);
  const d = JSON.parse(out);
  assert.equal(d.hookSpecificOutput.permissionDecision, "deny");
  assert.match(d.hookSpecificOutput.permissionDecisionReason, /--no-verify/);
});

test("bash-pre under --host codex allows harmless commands with an empty object", async () => {
  const { out } = await runNode([CLI, "hook", "bash-pre", "--host", "codex"], { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } });
  assert.deepEqual(JSON.parse(out), {});
});

test("engine-session-end launcher prints {} and builds the digest command", async () => {
  const { code, out } = await runNode([SESSION_END_SCRIPT], { hook_event_name: "SessionEnd" });
  assert.equal(code, 0);
  assert.equal(out, "{}");
  assert.equal(digestArgs({}), null);
  const args = digestArgs({ transcript_path: "/t/rollout.jsonl", session_id: "s1", cwd: "/w" });
  assert.deepEqual(args.slice(1), ["digest", "--transcript", "/t/rollout.jsonl", "--cwd", "/w", "--session-id", "s1"]);
});

test("the codex-session-end shim runs the real launcher", async () => {
  const shim = fileURLToPath(new URL("../src/hooks/codex-session-end.mjs", import.meta.url));
  const { code, out } = await runNode([shim], { hook_event_name: "SessionEnd" });
  assert.equal(code, 0);
  assert.equal(out, "{}");
});

test("session-end-digest --host codex also hands the digest to a detached process", () => {
  const calls = [];
  spawnDetachedDigest({ transcript: "/t/rollout.jsonl", sessionId: "s1", cwd: "/w" }, (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { unref() {} };
  });
  assert.equal(calls[0].cmd, process.execPath);
  assert.equal(calls[0].opts.detached, true);
  assert.equal(detachedDigestArgs({ transcript: "t", cwd: "c" }).includes("--session-id"), false);
});

test("the managed AGENTS.md block is merged, never clobbering user text", () => {
  const block = renderHarnessBlock();
  assert.match(block, /^<!-- agent-daemon:start -->/);
  assert.match(block, /<!-- agent-daemon:end -->$/);
  assert.match(block, /memory_search/);
  assert.ok(Buffer.byteLength(block) < 16 * 1024, "stay well under Codex's 32 KiB instruction cap");
  const user = "# My notes\nprefer pnpm\n";
  const merged = mergeManagedBlock(user, block);
  assert.ok(merged.startsWith(user.trimEnd()));
  const updated = mergeManagedBlock(merged.replace("prefer pnpm", "prefer bun"), "<!-- agent-daemon:start -->\nNEW\n<!-- agent-daemon:end -->");
  assert.match(updated, /prefer bun/);
  assert.match(updated, /NEW/);
  assert.ok(!updated.includes("memory_search"), "old block replaced");
  assert.equal(mergeManagedBlock("", "B"), "B\n");
});

test("installedProfile follows the Claude Code install and AD_PROFILE", () => {
  const home = mkdtempSync(join(tmpdir(), "ad-prof-"));
  try {
    assert.equal(installedProfile({ env: {}, home }), "developer");
    mkdirSync(join(home, ".claude"));
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: "ad hook bash-pre" }] }] } }));
    assert.equal(installedProfile({ env: {}, home }), "security");
    // ad init's dispatcher routes: the Bash guard route means the security profile.
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash|PowerShell|Write|Edit", hooks: [{ command: "node", args: [HOOK_PATH, "tool.before"] }] }] } }));
    assert.equal(installedProfile({ env: {}, home }), "developer");
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ command: "node", args: [HOOK_PATH, "bash.guard"] }] }] } }));
    assert.equal(installedProfile({ env: {}, home }), "security");
    assert.equal(installedProfile({ env: { AD_PROFILE: "minimal" }, home }), "minimal");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

async function withEngine(fn) {
  const root = mkdtempSync(join(tmpdir(), "ad-setup-"));
  const engine = await createEngine({ home: join(root, "home"), command: { cmd: process.execPath, prefix: [FAKE] } });
  try {
    await fn(engine, root);
  } finally {
    await engine.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test("ensureHarnessSetup wires hooks, AGENTS.md, memory MCP and env filters, and trusts only our hooks", async () => {
  await withEngine(async (engine) => {
    const r = await ensureHarnessSetup(engine, { cwd: tmpdir(), roots: [], profile: "developer" });
    assert.equal(r.managed, true);
    assert.deepEqual(r.warnings, []);
    assert.equal(r.hooksWritten, true);
    assert.equal(r.agentsWritten, true);
    assert.equal(r.configWritten, true);
    const hooksFile = join(engine.home, "hooks.json");
    const all = await engine.listHooks([tmpdir()]);
    const ours = all.filter((h) => h.sourcePath === hooksFile);
    assert.ok(ours.length >= 4);
    assert.equal(r.trusted, ours.length);
    assert.ok(ours.every((h) => h.trustStatus === "trusted"));
    assert.equal(all.find((h) => h.sourcePath.includes("repo")).trustStatus, "untrusted", "a repo's hooks are never auto-trusted");

    const cfg = await engine.readConfig();
    assert.equal(cfg.mcp_servers[MEMORY_SERVER_ID].command, process.execPath);
    assert.match(cfg.mcp_servers[MEMORY_SERVER_ID].args[0], /memory-server\.mjs$/);
    assert.equal(cfg.mcp_servers[MEMORY_SERVER_ID].default_tools_approval_mode, "approve", "ad's own memory tools don't ask each time");
    assert.equal(cfg.shell_environment_policy.filters.OPENROUTER_API_KEY, "exclude");
    assert.equal(cfg.shell_environment_policy.set.AD_TOOL_SHELL, "1", "the agent-shell marker is in every tool shell");

    const again = await ensureHarnessSetup(engine, { cwd: tmpdir(), roots: [], profile: "developer" });
    assert.deepEqual([again.hooksWritten, again.agentsWritten, again.configWritten, again.trusted], [false, false, false, 0], "idempotent");
  });
});

test("the agent-shell marker keeps the user's own shell_environment_policy.set entries", async () => {
  await withEngine(async (engine) => {
    await engine.writeConfig([["shell_environment_policy.set.MY_VAR", "mine"]]);
    await ensureHarnessSetup(engine, { cwd: tmpdir(), roots: [], profile: "developer" });
    const set = (await engine.readConfig()).shell_environment_policy.set;
    assert.equal(set.MY_VAR, "mine");
    assert.equal(set.AD_TOOL_SHELL, "1");
  });
});

test("a user's own fields on the memory server survive setup", async () => {
  await withEngine(async (engine) => {
    await engine.writeConfig([[`mcp_servers.${MEMORY_SERVER_ID}.enabled`, false], [`mcp_servers.${MEMORY_SERVER_ID}.default_tools_approval_mode`, "prompt"]]);
    await ensureHarnessSetup(engine, { cwd: tmpdir(), roots: [], profile: "developer" });
    assert.equal((await engine.readConfig()).mcp_servers[MEMORY_SERVER_ID].enabled, false);
    assert.equal((await engine.readConfig()).mcp_servers[MEMORY_SERVER_ID].default_tools_approval_mode, "prompt", "a mode the user chose is kept");
  });
});

test("a failing config step still leaves our hooks trusted, and is reported", async () => {
  await withEngine(async (engine) => {
    const flaky = new Proxy(engine, {
      get: (target, key) => (key === "readConfig" ? async () => { throw new Error("unknown key after upgrade"); } : typeof target[key] === "function" ? target[key].bind(target) : target[key]),
    });
    const r = await ensureHarnessSetup(flaky, { cwd: tmpdir(), roots: [], profile: "developer" });
    assert.ok(r.trusted >= 4);
    assert.ok(r.warnings.some((w) => /config: unknown key after upgrade/.test(w)));
  });
});

test("a 2.x hooks.json (--host codex, old launcher) is rewritten and silently re-trusted", async (t) => {
  const { startHarnessEngine } = await import("../src/harness/start.mjs");
  const root = mkdtempSync(join(tmpdir(), "ad-retrust-"));
  t.after(() => removeTempDirs([root]));
  const home = join(root, "home");
  const command = { cmd: process.execPath, prefix: [FAKE] };
  const engine = await createEngine({ home, command });
  try {
    const json = JSON.stringify(await codexHooksForProfile("developer", { launcher: null }), null, 2)
      .replaceAll("--host ad", "--host codex")
      .replaceAll("engine-session-end.mjs", "codex-session-end.mjs");
    assert.match(json, /--host codex/, "the 2.x shape is really in place");
    writeFileSync(join(home, "hooks.json"), json);
    const r = await ensureHarnessSetup(engine, { cwd: root, roots: [], profile: "developer" });
    assert.equal(r.hooksWritten, true);
    assert.ok(r.trusted >= 1);
    assert.deepEqual(r.warnings, []);
  } finally {
    await engine.close();
  }
  const err = { text: "", write(s) { this.text += String(s); } };
  const started = await startHarnessEngine({ home, command, cwd: root, setup: true, err });
  try {
    assert.ok(started.engine, started.error);
    assert.ok(!/trust/i.test(err.text), `the re-trust is silent, got: ${err.text}`);
  } finally {
    await started.engine?.close();
  }
});

test("ensureHarnessSetup leaves a home it did not create alone", async () => {
  await withEngine(async (engine) => {
    rmSync(join(engine.home, ".agent-daemon-managed"));
    const r = await ensureHarnessSetup(engine, { cwd: tmpdir(), roots: [] });
    assert.equal(r.managed, false);
    assert.equal(existsSync(join(engine.home, "hooks.json")), false);
  });
});

test("the managed AGENTS.md names the agent and its sign-in, with no engine name outside the allowance", async () => {
  const { screenHits } = await import("../scripts/check-brand.mjs");
  const { brandPatterns } = await import("../src/engine/attribution.mjs");
  await withEngine(async (engine) => {
    const r = await ensureHarnessSetup(engine, { cwd: tmpdir(), roots: [], profile: "developer" });
    assert.equal(r.managed, true);
    const agentsMd = readFileSync(join(engine.home, "AGENTS.md"), "utf8");
    assert.match(agentsMd, /You are Agent Daemon's agent/);
    assert.match(agentsMd, /signed in with a ChatGPT plan/);
    assert.deepEqual(screenHits(agentsMd, { allow: brandPatterns() }), []);
  });
});

test("hookHost reads AD_HOOK_HOST with the old value as an alias", async () => {
  const { hookHost } = await import("../src/hooks/io.mjs");
  const prev = process.env.AD_HOOK_HOST;
  try {
    process.env.AD_HOOK_HOST = "codex";
    assert.equal(hookHost(), "ad");
    process.env.AD_HOOK_HOST = "ad";
    assert.equal(hookHost(), "ad");
    process.env.AD_HOOK_HOST = "claude";
    assert.equal(hookHost(), "claude");
    delete process.env.AD_HOOK_HOST;
    assert.equal(hookHost(), "claude");
  } finally {
    if (prev === undefined) delete process.env.AD_HOOK_HOST;
    else process.env.AD_HOOK_HOST = prev;
  }
});

test("P8.4b E1: the engine's analytics, feedback uploads, telemetry exporters and update check are off; a user's own choice is kept", async () => {
  await withEngine(async (engine) => {
    await ensureHarnessSetup(engine, { cwd: tmpdir(), roots: [], profile: "developer" });
    const cfg = await engine.readConfig();
    assert.equal(cfg.analytics?.enabled, false);
    assert.equal(cfg.feedback?.enabled, false);
    assert.equal(cfg.otel?.exporter, "none");
    assert.equal(cfg.otel?.metrics_exporter, "none");
    assert.equal(cfg.check_for_update_on_startup, false);
  });
  await withEngine(async (engine) => {
    await engine.writeConfig([["analytics.enabled", true], ["otel.exporter", "otlp-http"]]);
    await ensureHarnessSetup(engine, { cwd: tmpdir(), roots: [], profile: "developer" });
    const cfg = await engine.readConfig();
    assert.equal(cfg.analytics.enabled, true, "you chose it");
    assert.equal(cfg.otel.exporter, "otlp-http", "you chose it");
    assert.equal(cfg.feedback.enabled, false);
  });
});
