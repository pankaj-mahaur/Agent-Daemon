// The memory package's own hook routes (Stop, the SessionEnd marker, PreCompact, and the verify
// recorder when it is on) are not ad's routes: only the package's launcher (`ad memory setup`) or
// its plugin runs them. ad init plans and offers that setup, doctor flags the routes when they are
// missing, and ad's own routes never run what the launcher runs. Temp HOME and AD_ROOT only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const R = await import("../src/hooks/routes.mjs");
const S = await import("../src/memory-hooks-state.mjs");
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.mjs");
const HOOK = R.HOOK_PATH; // a script that exists, so ad's entries count as live

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-pkgroutes-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}
function launcherAt(root) {
  const file = path.join(root, "memory", "launch", "run.mjs");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "");
  return file;
}
const lh = (launcher, event, timeout = 5) => ({ type: "command", command: "node", args: [launcher, "hook", event, "--host", "claude-code"], timeout });
const adEntry = (event) => ({ type: "command", command: "node", args: [HOOK, event], timeout: 10 });
const packageRoutes = (L) => ({
  Stop: [{ hooks: [lh(L, "stop")] }],
  SessionEnd: [{ hooks: [lh(L, "session.mark", 3)] }],
  PreCompact: [{ hooks: [lh(L, "pre.compact")] }],
});
// The package's own reading of a settings file (it knows its Stop, SessionEnd marker and PreCompact routes; ad's table doesn't).
const { createMemory } = await import("agent-daemon-memory/api");
function entriesOf(t, hooks) {
  const home = tmp(t);
  const root = path.join(home, ".agent-daemon");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ hooks }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, AD_ROOT: root };
  delete env.CLAUDE_CONFIG_DIR;
  return createMemory({ appId: "ad", root, home, env }).install.entries({ host: "claude-code" });
}

function run(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code, out }));
  });
}
function world(t, hooks) {
  const home = tmp(t);
  const root = path.join(home, ".agent-daemon");
  const project = path.join(home, "project");
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  const L = launcherAt(root);
  if (hooks) fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ hooks: hooks(L) }, null, 2));
  const env = { ...process.env, HOME: home, USERPROFILE: home, AD_ROOT: root, AD_TOOL_SHELL: "", AGENT_DAEMON_DISABLE_SWEEP: "1" };
  for (const k of ["CLAUDE_CONFIG_DIR", "AD_VERIFY_RECORDER", "CLAUDE_PROJECT_DIR"]) delete env[k];
  return { home, root, project, L, env };
}

test("packageRoutes: what ad's entries leave missing, what the launcher's entries serve, and the opt-in recorder", (t) => {
  const adOnly = { UserPromptSubmit: [{ hooks: [adEntry("prompt.submit")] }] };
  const none = S.packageRoutes(entriesOf(t, adOnly));
  assert.equal(none.installed, true);
  assert.deepEqual(none.missing.map((m) => m.hostEvent), ["Stop", "SessionEnd", "PreCompact"], "the recorder is opt-in: not missing while it is off");
  assert.deepEqual(S.packageRoutes(entriesOf(t, adOnly), { recorder: true }).missing.map((m) => m.hostEvent), ["Stop", "SessionEnd", "PreCompact", "PostToolUse"]);
  // With a launcher: its script must exist under the home the entries are read from.
  const home = tmp(t);
  const L2 = launcherAt(path.join(home, ".agent-daemon"));
  const read = (hooks, opts) => {
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ hooks }));
    const env = { ...process.env, HOME: home, USERPROFILE: home, AD_ROOT: path.join(home, ".agent-daemon") };
    delete env.CLAUDE_CONFIG_DIR;
    return S.packageRoutes(createMemory({ appId: "ad", root: path.join(home, ".agent-daemon"), home, env }).install.entries({ host: "claude-code" }), opts);
  };
  assert.deepEqual(read({ ...adOnly, ...packageRoutes(L2) }).missing, []);
  const withRecorder = { ...adOnly, ...packageRoutes(L2), PostToolUse: [{ matcher: "Bash", hooks: [lh(L2, "tool.after")] }] };
  assert.deepEqual(read(withRecorder, { recorder: true }).missing, []);
  assert.deepEqual(read({ ...adOnly, ...packageRoutes(L2) }, { recorder: true }).missing.map((m) => m.hostEvent), ["PostToolUse"]);
  assert.equal(read({}).installed, false, "no hooks at all: other rows say so, nothing to flag here");
  const dead = { Stop: [{ hooks: [lh(path.join(os.tmpdir(), "ad-no-such-launcher", "run.mjs"), "stop")] }], ...adOnly };
  assert.equal(read(dead).missing.some((m) => m.hostEvent === "Stop"), true, "a launcher entry whose script is gone doesn't count");
});

test("packageRouteRows: a not-OK row naming the events and the commands, for Claude Code only", () => {
  const state = { host: "claude-code", routes: { installed: true, missing: S.PACKAGE_ROUTES.slice(0, 3) } };
  const rows = S.packageRouteRows(state, { hostName: "Claude Code" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ok, false);
  assert.match(rows[0].note, /Stop .*SessionEnd .*PreCompact .*ad init.*ad memory setup/);
  assert.deepEqual(S.packageRouteRows({ ...state, host: "codex" }, { hostName: "Codex" }), []);
  assert.deepEqual(S.packageRouteRows({ host: "claude-code", routes: { installed: true, missing: [] } }, { hostName: "Claude Code" }), []);
  assert.deepEqual(S.packageRouteRows({ host: "claude-code", routes: { installed: false, missing: S.PACKAGE_ROUTES } }, { hostName: "Claude Code" }), []);
});

test("nothing runs twice: ad's routes leave the package's routes alone, and a re-run changes nothing", (t) => {
  const L = launcherAt(tmp(t));
  const steps = ["session-start", "session-end", "user-prompt-extract", "capability-route-advice", "query-retrieve", "bash-pre-guard"];
  const first = R.planClaudeHooks({}, { steps, hookPath: HOOK });
  assert.ok(first.changed);
  assert.equal(first.routes.some((r) => ["stop", "session.mark", "pre.compact"].includes(r.event)), false, "ad has no route of its own for them");
  // What `ad memory setup` adds next to ad's entries: the three package routes (the rest it skips, ad runs them).
  const hooks = { ...first.hooks };
  for (const [ev, groups] of Object.entries(packageRoutes(L))) hooks[ev] = [...(hooks[ev] ?? []), ...groups];
  const again = R.planClaudeHooks(hooks, { steps, hookPath: HOOK });
  const ours = R.ourHandlers(again.hooks);
  for (const ev of ["Stop", "SessionEnd", "PreCompact"]) {
    assert.ok(again.hooks[ev].some((g) => g.hooks.some((h) => h.args?.[0] === L)), `the launcher's ${ev} entry stays`);
  }
  const adMemory = again.routes.filter((r) => r.steps.some((s) => !R.AD_STEPS.includes(s)));
  assert.ok(adMemory.length > 0 && adMemory.every((r) => !r.adOnly), "memory steps nobody else runs stay forwarded by ad, once");
  const second = R.planClaudeHooks(again.hooks, { steps, hookPath: HOOK });
  assert.equal(second.changed, false, "ad init again changes nothing");
  const events = ours.filter((o) => !o.info.launcher).map((o) => `${o.hostEvent}/${o.info.event}`);
  assert.equal(new Set(events).size, events.length, "no route of ad's twice");
  assert.equal(again.hooks.Stop.length, 1, "one Stop entry: the launcher's");
  assert.equal(again.hooks.PreCompact.length, 1);
  assert.equal(again.hooks.SessionEnd.length, 2, "ad's own session-end digest and the launcher's marker, each once");
});

test("ad init --dry-run plans the package's routes, and not when its launcher already runs them", async (t) => {
  const bare = world(t, null);
  const base = (w) => ["init", "--cwd", w.project, "--profile", "minimal", "--skills-mode", "manual", "--dry-run"];
  const dry = await run(base(bare), bare.env);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /the memory package's own hooks, through its launcher \(ad memory setup, offered at the end\): Stop \(.*\); SessionEnd \(.*\); PreCompact \(/, dry.out);
  assert.doesNotMatch(dry.out, /verify's command recorder/, "the recorder is opt-in");
  const rec = await run(base(bare), { ...bare.env, AD_VERIFY_RECORDER: "on" });
  assert.match(rec.out, /PostToolUse \(verify's command recorder/, rec.out);
  const done = world(t, (L) => packageRoutes(L));
  const dry2 = await run(base(done), done.env);
  assert.doesNotMatch(dry2.out, /the memory package's own hooks, through its launcher/, dry2.out);
});

test("ad init without a terminal only says how to get them; the settings stay as they were", async (t) => {
  const w = world(t, () => ({ UserPromptSubmit: [{ hooks: [adEntry("prompt.submit")] }] }));
  const settings = path.join(w.home, ".claude", "settings.json");
  const before = fs.readFileSync(settings);
  const real = await run(["init", "--cwd", w.project, "--profile", "minimal", "--skills-mode", "manual"], w.env);
  assert.equal(real.code, 0, real.out);
  assert.match(real.out, /The memory package's own hooks \(Stop, SessionEnd, PreCompact\) aren't installed.*ad memory setup --host claude-code/, real.out);
  assert.equal(fs.existsSync(path.join(w.home, ".claude.json")), false);
  assert.ok(fs.readFileSync(settings).equals(before), "no terminal: the hooks stay byte-identical");
});

test("ad doctor flags the missing package routes, and goes quiet once they are there", async (t) => {
  const missing = world(t, () => ({ UserPromptSubmit: [{ hooks: [adEntry("prompt.submit")] }] }));
  const d1 = await run(["doctor", "--cwd", missing.project], missing.env);
  assert.match(d1.out, /memory\.hooks\.routes \(Claude Code\)\s+not installed: Stop \(.*SessionEnd \(.*PreCompact \(.*ad init.*ad memory setup --host claude-code/s, d1.out);
  const ok = world(t, (L) => ({ UserPromptSubmit: [{ hooks: [adEntry("prompt.submit")] }], ...packageRoutes(L) }));
  const d2 = await run(["doctor", "--cwd", ok.project], ok.env);
  assert.doesNotMatch(d2.out, /memory\.hooks\.routes/, d2.out);
  assert.match(d2.out, /memory\.hooks \(Claude Code\)/);
  const rec = await run(["doctor", "--cwd", ok.project], { ...ok.env, AD_VERIFY_RECORDER: "on" });
  assert.match(rec.out, /memory\.hooks\.routes \(Claude Code\)\s+not installed: PostToolUse \(verify's command recorder/, rec.out);
});
