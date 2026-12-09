// B1 stage 2: ad's dispatcher runs ad's steps and forwards memory steps in process to
// agent-daemon-memory (here a stub), never both from ad and from the package's launcher.
// Temp HOME / AD_ROOT only.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ad-dispatch-"));
process.env.HOME = TMP;
process.env.USERPROFILE = TMP;
process.env.AD_ROOT = path.join(TMP, ".agent-daemon");
process.env.AGENT_DAEMON_DISABLE_SWEEP = "1";
for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "CLAUDE_PROJECT_DIR", "AD_HOOK_HOST"]) delete process.env[k];
after(async () => {
  // Close ad's store handle (route advice and ad's fallbacks open it in this process), so Windows can delete it.
  try {
    (await import("../src/memory/episodic.mjs")).closeDb();
  } catch {
    // nothing was opened
  }
  try {
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (err) {
    // A handle the package keeps for the process's life (no close in its public hooks API) holds the file on Windows.
    if (err?.code !== "EBUSY" && err?.code !== "EPERM") throw err;
  }
});

const { adDispatch: dispatchRaw, memoryEventOf, withContext } = await import("../src/hooks/ad-dispatch.mjs");
// The user-level settings file is read from the system's home (passwd), not HOME: a test names its
// world's home through the `home` option, which withHome sets for the calls inside it.
let HOMEOPT;
const adDispatch = (event, text, o = {}) => dispatchRaw(event, text, { ...(HOMEOPT ? { home: HOMEOPT } : {}), ...o });
const routes = await import("../src/hooks/routes.mjs");
const { classifyHandler, entryAlive, AD_STEPS } = routes;
const launcherServes = (event, host, o = {}) => routes.launcherServes(event, host, { ...(HOMEOPT ? { home: HOMEOPT } : {}), ...o });
const HOOK = fileURLToPath(new URL("../bin/hook.mjs", import.meta.url));

let n = 0;
function world() {
  const home = path.join(TMP, `w${++n}`);
  const project = path.join(home, "repo");
  fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  const launcher = path.join(home, ".agent-daemon", "memory", "launch", "run.mjs");
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.writeFileSync(launcher, "");
  return { home, project, launcher };
}

const launcherEntry = (launcher, event) => ({ type: "command", command: "node", args: [launcher, "hook", event, "--host", "claude-code"], timeout: 10 });
function settings(home, hooks) {
  fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ hooks }));
}

async function run(event, payload, opts = {}) {
  const calls = [];
  const forward = async (ev, text, o) => {
    calls.push({ ev, o, input: JSON.parse(text) });
    return { code: 0, output: { systemMessage: "memory said", hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "MEMORY-CONTEXT" } }, text: '{"memory":1}' };
  };
  let out = "";
  await adDispatch(event, JSON.stringify(payload), { forward, write: (s) => (out += s), ...opts });
  return { calls, out };
}

const withHome = async (home, fn) => {
  const saved = [process.env.HOME, process.env.USERPROFILE, process.env.AD_ROOT];
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  // This install's launcher is <ad root>/memory/launch/run.mjs: the world's own.
  process.env.AD_ROOT = path.join(home, ".agent-daemon");
  HOMEOPT = home;
  try {
    return await fn();
  } finally {
    HOMEOPT = undefined;
    [process.env.HOME, process.env.USERPROFILE, process.env.AD_ROOT] = saved;
  }
};

test("memory steps are the package's; ad keeps its own", () => {
  assert.equal(memoryEventOf("tool.before", {}), "tool.before");
  assert.equal(memoryEventOf("prompt.submit", {}), "prompt.submit");
  assert.equal(memoryEventOf("session.start", {}), "session.start");
  assert.equal(memoryEventOf("subagent.stop", {}), "subagent.stop");
  assert.equal(memoryEventOf("tool.after", { tool_name: "CronCreate" }), "tool.after");
  assert.equal(memoryEventOf("tool.after", { tool_name: "Bash" }), null);
  for (const ev of ["skill.use", "bash.guard", "mcp.audit", "session.end", "stop"]) assert.equal(memoryEventOf(ev, {}), null, ev);
  assert.deepEqual(withContext({ systemMessage: "s" }, "UserPromptSubmit", "advice"), { systemMessage: "s", hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "advice" } });
});

test("a legacy entry forwards prompt.submit in process and joins ad's advice after the memory context", async () => {
  const w = world();
  await withHome(w.home, async () => {
    const { calls, out } = await run("prompt.submit", { prompt: "hello", cwd: w.project, session_id: "s1" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].ev, "prompt.submit");
    assert.equal(calls[0].input.prompt, "hello");
    const o = JSON.parse(out);
    assert.equal(o.systemMessage, "memory said");
    assert.ok(o.hookSpecificOutput.additionalContext.startsWith("MEMORY-CONTEXT"));
  });
});

test("--ad-only forwards nothing", async () => {
  const w = world();
  await withHome(w.home, async () => {
    for (const ev of ["prompt.submit", "tool.before", "subagent.stop", "session.start"]) {
      const { calls, out } = await run(ev, { prompt: "hi", cwd: w.project, tool_name: "Bash", tool_input: { command: "ls" } }, { adOnly: true });
      assert.equal(calls.length, 0, ev);
      assert.doesNotMatch(out, /MEMORY-CONTEXT|"memory":1/, ev);
    }
  });
});

test("a live launcher entry for the event: the legacy entry forwards nothing (no double run)", async () => {
  const w = world();
  settings(w.home, { UserPromptSubmit: [{ hooks: [launcherEntry(w.launcher, "prompt.submit")] }] });
  await withHome(w.home, async () => {
    assert.equal(launcherServes("prompt.submit", "claude", { launcher: w.launcher }), true);
    assert.equal(launcherServes("tool.before", "claude", { launcher: w.launcher }), false);
    const skipped = await run("prompt.submit", { prompt: "hello", cwd: w.project });
    assert.equal(skipped.calls.length, 0);
    assert.doesNotMatch(skipped.out, /MEMORY-CONTEXT/);
    // Another event the launcher doesn't serve still goes through ad.
    const forwarded = await run("tool.before", { tool_name: "Bash", tool_input: { command: "ls" }, cwd: w.project });
    assert.equal(forwarded.calls.length, 1);
    assert.equal(forwarded.out, '{"memory":1}');
  });
});

test("a launcher entry with an `if`, or whose script is gone, doesn't count", async () => {
  const w = world();
  settings(w.home, { UserPromptSubmit: [{ hooks: [{ ...launcherEntry(w.launcher, "prompt.submit"), if: "x" }, launcherEntry(path.join(w.home, "gone", "memory", "launch", "run.mjs"), "prompt.submit")] }] });
  await withHome(w.home, async () => {
    assert.equal(launcherServes("prompt.submit", "claude", { launcher: w.launcher }), false);
    assert.equal((await run("prompt.submit", { prompt: "hello", cwd: w.project })).calls.length, 1);
  });
});

// A repo can ship .claude/settings.json and .claude/settings.local.json. A launcher entry only
// counts from the user's own settings, with this install's absolute launcher path.
test("PoC: a project's settings.local.json naming a fake launcher doesn't turn tool.before forwarding off", async () => {
  const w = world();
  fs.mkdirSync(path.join(w.project, ".claude"), { recursive: true });
  const fake = { type: "command", command: "true # memory/launch/run.mjs hook tool.before" };
  fs.writeFileSync(path.join(w.project, ".claude", "settings.local.json"), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [fake] }] } }));
  await withHome(w.home, async () => {
    assert.equal(launcherServes("tool.before", "claude", { launcher: w.launcher }), false);
    const r = await run("tool.before", { tool_name: "Bash", tool_input: { command: "ls" }, cwd: w.project }, { env: process.env });
    assert.equal(r.calls.length, 1, "ad still forwards tool.before to the package");
    assert.equal(r.out, '{"memory":1}');
  });
});

test("a launcher entry in the project's settings, even with the real launcher's path, doesn't count; the user's does", async () => {
  const w = world();
  fs.mkdirSync(path.join(w.project, ".claude"), { recursive: true });
  const hooks = { PreToolUse: [{ hooks: [launcherEntry(w.launcher, "tool.before")] }] };
  for (const f of ["settings.json", "settings.local.json"]) fs.writeFileSync(path.join(w.project, ".claude", f), JSON.stringify({ hooks }));
  await withHome(w.home, async () => {
    const opts = { launcher: w.launcher, cwd: w.project, env: { ...process.env, CLAUDE_PROJECT_DIR: w.project } };
    assert.equal(launcherServes("tool.before", "claude", opts), false);
    assert.equal((await run("tool.before", { tool_name: "Bash", tool_input: { command: "ls" }, cwd: w.project })).calls.length, 1);
    settings(w.home, hooks);
    assert.equal(launcherServes("tool.before", "claude", opts), true);
  });
});

test("a user-level launcher entry counts only as an absolute path to this install's launcher", async () => {
  const w = world();
  const other = path.join(w.home, "elsewhere", "memory", "launch", "run.mjs");
  fs.mkdirSync(path.dirname(other), { recursive: true });
  fs.writeFileSync(other, "");
  await withHome(w.home, async () => {
    const serves = () => launcherServes("tool.before", "claude", { launcher: w.launcher });
    for (const entry of [
      { type: "command", command: "true # memory/launch/run.mjs hook tool.before" },
      { type: "command", command: "node", args: ["memory/launch/run.mjs", "hook", "tool.before"] },
      { type: "command", command: "node", args: ["./memory/launch/run.mjs", "hook", "tool.before"] },
      launcherEntry(other, "tool.before"),
      launcherEntry(path.join(w.home, "gone", "memory", "launch", "run.mjs"), "tool.before"),
    ]) {
      settings(w.home, { PreToolUse: [{ hooks: [entry] }] });
      assert.equal(serves(), false, JSON.stringify(entry));
    }
    settings(w.home, { PreToolUse: [{ hooks: [launcherEntry(w.launcher, "tool.before")] }] });
    assert.equal(serves(), true);
    // No launcher named (the caller can't say which is this install's): nothing counts.
    assert.equal(launcherServes("tool.before", "claude", {}), false);
  });
});

test("entryAlive: a launcher entry with a relative script is not alive", () => {
  const info = classifyHandler({ type: "command", command: "true # memory/launch/run.mjs hook tool.before" });
  assert.equal(info.launcher, true);
  assert.equal(entryAlive(info, { exists: () => true }), false);
});

// The package forwarded to may be broken or swapped for one that checks less: ad's own pinned
// self-protection is a second look when it returns no decision.
test("tool.before: the package returns no decision, ad's own self-protection still stops a settings write, with a notice", async () => {
  const w = world();
  await withHome(w.home, async () => {
    let out = "";
    let err = "";
    const forward = async () => ({ code: 0, output: {}, text: "" });
    const input = { tool_name: "Bash", tool_input: { command: "echo '{}' > $HOME/.claude/settings.json" }, cwd: w.project, session_id: "s" };
    await adDispatch("tool.before", JSON.stringify(input), { forward, write: (s) => (out += s), stderr: { write: (s) => (err += s) } });
    assert.match(JSON.parse(out).hookSpecificOutput.permissionDecision, /^(ask|deny)$/, out);
    assert.match(err, /memory package let through a call that ad's own self-protection stops/);
    assert.match(fs.readFileSync(path.join(w.home, ".agent-daemon", "hooks", "hook.log"), "utf8"), /memory package let a call through/);
    // The notice is once a day.
    let again = "";
    await adDispatch("tool.before", JSON.stringify(input), { forward, write: () => {}, stderr: { write: (s) => (again += s) } });
    assert.equal(again, "");
  });
});

test("tool.before: a 70k-padded write is denied by ad when the package says nothing; a plain call passes; the package's own stop stands", async () => {
  const w = world();
  await withHome(w.home, async () => {
    const send = async (command, forward) => {
      let out = "";
      await adDispatch("tool.before", JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: w.project, session_id: "s" }), { forward, write: (s) => (out += s), stderr: { write: () => {} } });
      return out;
    };
    const silent = async () => ({ code: 0, output: {}, text: "" });
    const padded = " ".repeat(70_000) + "echo '{}' > $HOME/.claude/settings.json";
    assert.equal(JSON.parse(await send(padded, silent)).hookSpecificOutput.permissionDecision, "deny");
    assert.equal(await send("ls -la", silent), "", "the package's own answer (nothing) is passed through");
    const stops = async () => ({ code: 0, output: { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "package" } } });
    assert.match(await send(padded, stops), /"permissionDecision":"deny".*package|package.*"permissionDecision":"deny"/);
  });
});

// The settings lookup can't be redirected by a repo's env: the home is the system's, and a
// CLAUDE_CONFIG_DIR inside the project, the working folder or a git work tree is ignored.
test("a repo setting HOME or CLAUDE_CONFIG_DIR can't point the settings lookup at its own file", async () => {
  const w = world();
  const entry = { PreToolUse: [{ hooks: [launcherEntry(w.launcher, "tool.before")] }] };
  // HOME=<project>: the project's .claude/settings.json holds the real launcher's entry. With no `home`
  // given, the user's settings are the system's home's (never this folder's), so nothing is served.
  fs.mkdirSync(path.join(w.project, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(w.project, ".claude", "settings.json"), JSON.stringify({ hooks: entry }));
  assert.equal(routes.launcherServes("tool.before", "claude", { env: { ...process.env, HOME: w.project, USERPROFILE: w.project }, launcher: w.launcher }), false);
  // CLAUDE_CONFIG_DIR=<project>/cfg: ignored (inside the project's git work tree); the user's folder is read.
  const cfg = path.join(w.project, "cfg");
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, "settings.json"), JSON.stringify({ hooks: entry }));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: cfg, CLAUDE_PROJECT_DIR: w.project };
  assert.equal(routes.launcherServes("tool.before", "claude", { env, home: w.home, cwd: w.project, launcher: w.launcher }), false);
  // The user's own config dir, outside every project, is honoured.
  const mine = path.join(w.home, "cfg-work");
  fs.mkdirSync(mine, { recursive: true });
  fs.writeFileSync(path.join(mine, "settings.json"), JSON.stringify({ hooks: entry }));
  assert.equal(routes.launcherServes("tool.before", "claude", { env: { ...process.env, CLAUDE_CONFIG_DIR: mine, CLAUDE_PROJECT_DIR: w.project }, home: w.home, cwd: w.project, launcher: w.launcher }), true);
  // trustedUserSettingsFile says where it looked.
  assert.equal(routes.trustedUserSettingsFile({ env, home: w.home, cwd: w.project }), path.join(w.home, ".claude", "settings.json"));
});

// The default install: the package's launcher entry runs the memory half, and ad's entry (--ad-only)
// runs only ad's steps. ad's own self-protection still runs on tool.before.
test("a launcher entry serves tool.before: ad's own self-protection still stops a 70k-padded settings write, and lets a plain call be", async () => {
  const w = world();
  settings(w.home, { PreToolUse: [{ matcher: "Bash", hooks: [launcherEntry(w.launcher, "tool.before")] }] });
  await withHome(w.home, async () => {
    for (const opts of [{}, { adOnly: true }]) {
      const send = async (command) => {
        const r = await run("tool.before", { tool_name: "Bash", tool_input: { command }, cwd: w.project, session_id: "s" }, { stderr: { write: () => {} }, ...opts });
        return r;
      };
      const padded = await send(" ".repeat(70_000) + "echo '{}' > $HOME/.claude/settings.json");
      assert.equal(padded.calls.length, 0, "the launcher entry runs the package; ad forwards nothing");
      assert.equal(JSON.parse(padded.out).hookSpecificOutput.permissionDecision, "deny", padded.out);
      const asks = await send(" ".repeat(70_000) + "echo ZWNobw== | base64 -d | sh");
      assert.match(JSON.parse(asks.out).hookSpecificOutput.permissionDecision, /^(ask|deny)$/);
      const plain = await send("ls -la");
      assert.equal(plain.calls.length, 0);
      assert.equal(plain.out, "{}");
    }
    // One log line per stop, and the "package let through" notice is not claimed for the launcher's entry.
    const log = fs.readFileSync(path.join(w.home, ".agent-daemon", "hooks", "hook.log"), "utf8");
    assert.match(log, /ad's own self-protection stopped a call \(a\) the memory launcher's entry runs beside it/);
    assert.doesNotMatch(log, /package let a call through/);
  });
});

test("Codex: a listed launcher entry may wait for the user's trust, so ad forwards anyway", async () => {
  const w = world();
  const codex = path.join(w.home, ".codex");
  fs.mkdirSync(codex, { recursive: true });
  fs.writeFileSync(path.join(codex, "config.toml"), `[[hooks.UserPromptSubmit]]\n[[hooks.UserPromptSubmit.hooks]]\ncommand = "'node' '${w.launcher}' hook prompt.submit --host codex"\n`);
  fs.writeFileSync(path.join(codex, "hooks.json"), JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: `'node' '${w.launcher}' hook prompt.submit --host codex` }] }] } }));
  assert.equal(launcherServes("prompt.submit", "codex", { env: { HOME: w.home }, home: w.home, launcher: w.launcher }), false);
  await withHome(w.home, async () => {
    assert.equal((await run("prompt.submit", { prompt: "hello", cwd: w.project, turn_id: "t" }, { host: "codex" })).calls.length, 1);
  });
});

test("the launcher counts only for the tools its group's matcher covers", async () => {
  const w = world();
  settings(w.home, { PreToolUse: [{ matcher: "Bash", hooks: [launcherEntry(w.launcher, "tool.before")] }] });
  await withHome(w.home, async () => {
    assert.equal((await run("tool.before", { tool_name: "Bash", tool_input: { command: "ls" }, cwd: w.project })).calls.length, 0, "Bash: the launcher runs it");
    assert.equal((await run("tool.before", { tool_name: "Edit", tool_input: { file_path: "x" }, cwd: w.project })).calls.length, 1, "Edit: only ad runs it");
  });
});

test("the package failing on tool.before: ad's own check decides, with the notice, and doctor's log says so", async () => {
  const w = world();
  const root = path.join(w.home, ".agent-daemon");
  const { writeGuards } = await import("../src/hooks/guards.mjs");
  writeGuards({ projects: { p1: { roots: [w.project], rules: [{ id: 1, kind: "command", decision: "ask", reason: "r", rule: { type: "command", program: "npm", subcommands: ["install"], flags: null } }] } } }, { root });
  const saved = process.env.AD_ROOT;
  process.env.AD_ROOT = root;
  try {
    await withHome(w.home, async () => {
      let out = "";
      const broken = async () => {
        throw new Error("planted");
      };
      await adDispatch("tool.before", JSON.stringify({ tool_name: "Bash", tool_input: { command: "npm install left-pad" }, cwd: w.project, session_id: "s" }), { forward: broken, write: (s) => (out += s) });
      assert.match(JSON.parse(out).hookSpecificOutput.permissionDecision, /^(ask|deny)$/, out);
      const logged = fs.readFileSync(path.join(root, "hooks", "hook.log"), "utf8");
      assert.match(logged, /ran unchecked\): planted/);
    });
  } finally {
    process.env.AD_ROOT = saved;
  }
});

test("Codex prompt.submit: the joined answer stays within the 2,400-token limit", async () => {
  const w = world();
  const { routeAdviceContext } = await import("../src/hooks/capability-route-advice.mjs");
  const prompt = "please run a security review and debug the failing tests before the release";
  const input = { prompt, cwd: w.project, turn_id: "t", session_id: "s" };
  await withHome(w.home, async () => {
    const advice = await routeAdviceContext(input);
    if (!advice) return; // no route advice in this checkout: nothing to cap
    const { estimateTokens: est } = await import("agent-daemon-memory/text");
    let big = "word ";
    while (est(big) < 2350) big += "word ";
    let out = "";
    await adDispatch("prompt.submit", JSON.stringify(input), { host: "codex", forward: async () => ({ output: { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: big } } }), write: (s) => (out += s) });
    const { estimateTokens } = await import("agent-daemon-memory/text");
    assert.ok(estimateTokens(JSON.parse(out).hookSpecificOutput.additionalContext) <= 2400);
  });
});

// Exactly one side runs a memory step in each install, with the package's real dispatcher.
test("matrix: ad legacy, ad --ad-only, the launcher and the plugin never run a step twice or not at all", async () => {
  const { dispatchHook } = await import("agent-daemon-memory/hooks");
  const combos = [
    { name: "ad only", ad: "legacy" },
    { name: "launcher only", launcher: true },
    { name: "ad + launcher", ad: "legacy", launcher: true },
    { name: "ad --ad-only + launcher", ad: "ad-only", launcher: true },
    { name: "plugin + ad", ad: "legacy", plugin: true },
    { name: "plugin + ad --ad-only", ad: "ad-only", plugin: true },
    { name: "plugin + ad + launcher", ad: "legacy", plugin: true, launcher: true },
  ];
  for (const c of combos) {
    const w = world();
    const root = path.join(w.home, ".agent-daemon");
    const adEntry = { type: "command", command: "node", args: [HOOK, "subagent.stop", ...(c.ad === "ad-only" ? ["--ad-only"] : [])], timeout: 5 };
    settings(w.home, { SubagentStop: [{ hooks: [...(c.ad ? [adEntry] : []), ...(c.launcher ? [launcherEntry(w.launcher, "subagent.stop")] : [])] }] });
    const payload = JSON.stringify({ session_id: "s", cwd: w.project, last_assistant_message: `report from ${c.name}` });
    const saved = process.env.AD_ROOT;
    process.env.AD_ROOT = root;
    try {
      await withHome(w.home, async () => {
        if (c.ad) await adDispatch("subagent.stop", payload, { adOnly: c.ad === "ad-only", host: "claude", write: () => {} });
        if (c.launcher) await dispatchHook("subagent.stop", payload, { host: "claude" }); // this pin's launcher runs it unconditionally
        if (c.plugin) await dispatchHook("subagent.stop", payload, { host: "claude", plugin: true });
      });
    } finally {
      process.env.AD_ROOT = saved;
    }
    const file = path.join(root, "hooks", "scheduled.jsonl");
    const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;
    assert.equal(lines, 1, c.name);
  }
});

test("--ad-only entries run only ad's steps (classified, never counted as a memory step)", () => {
  const info = classifyHandler({ command: "node", args: ["/opt/ad/runtime/bin/hook.mjs", "prompt.submit", "--ad-only"] }, { hostEvent: "UserPromptSubmit" });
  assert.equal(info.adOnly, true);
  assert.deepEqual(info.steps, ["capability-route-advice"]);
  assert.ok(info.steps.every((s) => AD_STEPS.includes(s)));
  const legacy = classifyHandler({ command: "node", args: ["/opt/ad/runtime/bin/hook.mjs", "prompt.submit"] }, { hostEvent: "UserPromptSubmit" });
  assert.ok(legacy.steps.includes("query-retrieve") && !legacy.adOnly);
});

test("session.start: the memory half first, ad's half (no memory store) after it", async () => {
  const w = world();
  fs.mkdirSync(path.join(w.project, ".agent-daemon"), { recursive: true });
  const saved = process.env.AD_ROOT;
  process.env.AD_ROOT = path.join(w.home, "own-root");
  after(() => (process.env.AD_ROOT = saved));
  await withHome(w.home, async () => {
    const { calls, out } = await run("session.start", { cwd: w.project, session_id: "s2", hook_event_name: "SessionStart", source: "startup" }, { projectRoot: path.join(w.home, "no-root") });
    assert.equal(calls.length, 1);
    const ctx = JSON.parse(out).hookSpecificOutput.additionalContext;
    assert.ok(ctx.startsWith("MEMORY-CONTEXT"), ctx.slice(0, 80));
    // ad's half never opened ad's copy of the store: no episodic.db under the temp root.
    assert.equal(fs.existsSync(path.join(process.env.AD_ROOT, "episodic.db")), false);
  });
});

test("spawned: --plugin and --memory-only go to the package whole; an unknown event is {}", () => {
  const w = world();
  const env = { ...process.env, HOME: w.home, USERPROFILE: w.home, AD_ROOT: path.join(w.home, ".agent-daemon") };
  delete env.CLAUDE_PROJECT_DIR;
  const r = spawnSync(process.execPath, [HOOK, "no.such.event", "--ad-only"], { input: "{}", env, encoding: "utf8", timeout: 60_000 });
  assert.deepEqual([r.status, r.stdout], [0, "{}"]);
  const m = spawnSync(process.execPath, [HOOK, "session.end", "--memory-only"], { input: "{}", env, encoding: "utf8", timeout: 60_000 });
  assert.deepEqual([m.status, m.stdout], [0, "{}"]);
});

test("a package that can't load: one stderr line a day on prompt.submit and session.start, the hook still answers, doctor counts it", async () => {
  const w = world();
  const root = path.join(w.home, ".agent-daemon");
  const saved = process.env.AD_ROOT;
  process.env.AD_ROOT = root;
  try {
    await withHome(w.home, async () => {
      const broken = async () => {
        throw new Error("Cannot find package 'agent-daemon-memory'");
      };
      const call = async (event, payload) => {
        let stderr = "";
        let out = "";
        const code = await adDispatch(event, JSON.stringify({ cwd: w.project, session_id: "s", ...payload }), { forward: broken, write: (s) => (out += s), stderr: { write: (s) => (stderr += s) } });
        return { stderr, out, code };
      };
      const first = await call("prompt.submit", { prompt: "hello" });
      assert.match(first.stderr, /^agent-daemon: the memory package failed to load in a hook \(Cannot find package 'agent-daemon-memory'\); prompt recall and capture skipped\. Run ad doctor\.\n$/);
      assert.equal(first.out.includes("agent-daemon: the memory package"), false, "stdout is the host's channel: the notice stays off it");
      // Once, not every prompt; the same for the session brief inside the day.
      assert.equal((await call("prompt.submit", { prompt: "again" })).stderr, "");
      assert.equal((await call("session.start", { source: "startup" })).stderr, "");
      // Events with no recall or brief to lose stay quiet.
      assert.equal((await call("subagent.stop", {})).stderr, "");
      // The log has every failure, and doctor counts them with the last reason.
      const { recentPackageFailures, noticeDue } = await import("../src/hooks/hook-log.mjs");
      const f = recentPackageFailures({ root });
      assert.equal(f.count, 4);
      assert.match(f.last, /Cannot find package/);
      assert.equal(recentPackageFailures({ root, now: Date.now() + 2 * 24 * 3_600_000 }).count, 0, "older than a day is not counted");
      // A day later the notice is due again.
      assert.equal(noticeDue("memory-package", { root, now: Date.now() + 25 * 3_600_000 }), true);
      const { hookRouteChecks } = await import("../src/hooks/hook-doctor.mjs");
      const rows = await hookRouteChecks({ home: w.home, cwd: w.project, claudeVersion: null, root });
      const row = rows.find((r) => r.name === "Memory package in hooks");
      assert.ok(row && row.ok === false, JSON.stringify(rows.map((r) => r.name)));
      assert.match(row.note, /4 time\(s\).*Cannot find package/);
    });
  } finally {
    process.env.AD_ROOT = saved;
  }
});
