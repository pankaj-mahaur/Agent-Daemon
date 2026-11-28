#!/usr/bin/env node
// Runs one flows F0 spike scenario: the real `claude` in print mode against the
// step-scripted mock (mock-anthropic.mjs), in a throwaway HOME and CLAUDE_CONFIG_DIR
// under SPIKE_ROOT (default /var/tmp/ad-flows-spikes), never the user's own.
//
//   node run.mjs <scenarios.mjs> <name|all>
//   node run.mjs <scenarios.mjs> <name> --owner   (owner checks: no print mode; writes
//       <dir>/launch.sh to start the interactive TUI against the same mock, waits for
//       Enter, then prints the scenario's check. No account, no usage, sandbox HOME.)
//
// A scenario: { prompt, rules, args, env, userSettings, projectFiles, pluginFiles,
// git, hookEvents, hookReply, cwd(ctx), before(ctx), check(ctx) → lines }.
// Output per scenario: <root>/<name>/{requests,hooks,stdout}.jsonl and stderr.txt.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startMock } from "./mock-anthropic.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.SPIKE_ROOT ?? "/var/tmp/ad-flows-spikes";
const CLAUDE = process.env.SPIKE_CLAUDE_BIN ?? "claude";
const HOOK = path.join(here, "hook-log.mjs");
const EVENTS = ["SessionStart", "UserPromptSubmit", "UserPromptExpansion", "PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest", "SubagentStart", "SubagentStop", "Notification", "Stop"];

function writeTree(base, files = {}) {
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(base, rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, typeof body === "string" ? body : JSON.stringify(body, null, 2));
  }
}

export const readJsonl = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

const OWNER = process.argv.includes("--owner");
const KEY = "sk-ant-spike-fake-key";
const PRINT_ONLY = new Set(["--permission-prompts", "--input-format"]);
const sh = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;

async function runOne(name, sc) {
  const dir = path.join(ROOT, name);
  rmSync(dir, { recursive: true, force: true });
  const home = path.join(dir, "home"), config = path.join(home, ".claude"), project = path.join(dir, "work", "proj"), plugin = path.join(dir, "plugin");
  mkdirSync(config, { recursive: true });
  mkdirSync(project, { recursive: true });
  const ctx = { dir, home, config, project, plugin, files: { requests: path.join(dir, "requests.jsonl"), hooks: path.join(dir, "hooks.jsonl"), stdout: path.join(dir, "stdout.jsonl") } };
  const hooks = Object.fromEntries((sc.hookEvents ?? EVENTS).map((e) => [e, [{ matcher: "", hooks: [{ type: "command", command: `node "${HOOK}" ${e}` }] }]]));
  for (const [e, cmds] of Object.entries(sc.extraHooks ?? {})) (hooks[e] ??= [{ matcher: "", hooks: [] }])[0].hooks.push(...cmds.map((command) => ({ type: "command", command, timeout: 30 })));
  writeTree(config, { "settings.json": { hooks, ...(sc.userSettings ?? {}) } });
  writeTree(home, { ".claude.json": { hasCompletedOnboarding: true, theme: "dark", customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] }, projects: { [project]: { hasTrustDialogAccepted: true } } } });
  if (sc.git) {
    const g = (...a) => execFileSync("git", a, { cwd: project, stdio: "pipe" });
    g("init", "-q", "-b", "main");
    g("-c", "user.name=spike", "-c", "user.email=spike@invalid", "commit", "-q", "--allow-empty", "-m", "init");
  }
  writeTree(project, typeof sc.projectFiles === "function" ? sc.projectFiles(ctx) : sc.projectFiles);
  if (sc.pluginFiles) writeTree(plugin, typeof sc.pluginFiles === "function" ? sc.pluginFiles(ctx) : sc.pluginFiles);
  await sc.before?.(ctx);
  const mock = await startMock({ rules: typeof sc.rules === "function" ? sc.rules(ctx) : sc.rules ?? [], logFile: ctx.files.requests });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|OPENAI|AD)_/i.test(k) && k !== "CLAUDECODE"));
  Object.assign(env, {
    HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: config, XDG_CONFIG_HOME: path.join(home, ".config"),
    ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-ant-spike-fake-key",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1",
    SPIKE_HOOK_LOG: ctx.files.hooks, SPIKE_HOOK_REPLY: JSON.stringify(sc.hookReply ?? {}),
    ...(sc.env ?? {}),
  });
  const args = typeof sc.args === "function" ? sc.args(ctx) : sc.args ?? [];
  const argv = ["-p", ...(sc.prompt != null ? [sc.prompt] : []), "--output-format", "stream-json", "--verbose", "--model", sc.model ?? "sonnet", ...(sc.pluginFiles ? ["--plugin-dir", plugin] : []), ...args];
  const cwd = sc.cwd ? sc.cwd(ctx) : project;
  const t0 = Date.now();
  if (OWNER) {
    const tui = ["--model", sc.model ?? "sonnet", ...(sc.pluginFiles ? ["--plugin-dir", plugin] : [])];
    for (let i = 0; i < args.length; i++) { if (PRINT_ONLY.has(args[i])) { i++; continue; } tui.push(args[i]); }
    const keep = ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "DISABLE_AUTOUPDATER", "SPIKE_HOOK_LOG", "SPIKE_HOOK_REPLY", ...Object.keys(sc.env ?? {})];
    const launch = path.join(dir, "launch.sh");
    writeFileSync(launch, `#!/usr/bin/env bash\n# Owner check for ${name}: the real TUI against the spike mock (fake key, sandbox HOME).\nunset $(compgen -e | grep -E '^(CLAUDE|ANTHROPIC|AD)_|^CLAUDECODE$')\n${keep.map((k) => `export ${k}=${sh(env[k])}`).join("\n")}\ncd ${sh(cwd)}\nexec ${sh(CLAUDE)} ${tui.map(sh).join(" ")}\n`, { mode: 0o755 });
    console.log(`\n[${name}] mock on ${mock.url}. In another terminal run:\n  bash ${sh(launch)}\nType this as the first prompt: ${sc.prompt ?? "(see the scenario)"}\nWhen done, quit claude (/exit) and press Enter here.`);
    await new Promise((ok) => process.stdin.once("data", ok));
    process.stdin.pause();
  }
  const code = OWNER ? "owner" : await new Promise((ok) => {
    const child = spawn(CLAUDE, argv, { cwd, env, stdio: [sc.stdin ? "pipe" : "ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    if (sc.stdin) { child.stdin.write(sc.stdin); setTimeout(() => child.stdin.end(), (sc.holdStdinS ?? 0) * 1000); }
    const timer = setTimeout(() => child.kill("SIGKILL"), (sc.timeoutS ?? 120) * 1000);
    child.on("close", (c) => { clearTimeout(timer); writeFileSync(ctx.files.stdout, out); writeFileSync(path.join(dir, "stderr.txt"), err); ok(c); });
  });
  await mock.close();
  ctx.requests = readJsonl(ctx.files.requests);
  ctx.hooks = readJsonl(ctx.files.hooks);
  ctx.events = readJsonl(ctx.files.stdout);
  const result = ctx.events.find((e) => e.type === "result");
  const lines = [`== ${name}: exit ${code}, ${((Date.now() - t0) / 1000).toFixed(1)} s, ${ctx.requests.length} requests, ${ctx.hooks.length} hook calls, result: ${String(result?.result ?? result?.subtype ?? "none").slice(0, 120)}`];
  for (const l of (await sc.check?.(ctx)) ?? []) lines.push("   " + l);
  return lines.join("\n");
}

const [file, which = "all"] = process.argv.slice(2);
const { scenarios } = await import(pathToFileURL(path.resolve(file)).href);
const names = which === "all" ? Object.keys(scenarios) : which.split(",");
if (OWNER && names.length !== 1) { console.error("--owner takes one scenario"); process.exit(2); }
for (const n of names) console.log(await runOne(n, scenarios[n]));
