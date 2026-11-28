// The FC3 live script (docs/manual-test.md, section 6), automated: the REAL
// `ad tui` in a real pseudo-terminal (ConPTY on Windows, as Windows Terminal
// uses), the REAL pinned engine, and a mock model (testkit/mock-responses.mjs).
// The screen is xterm.js (headless), which also answers the TUI's queries.
//
// Opt-in: AD_REAL_ENGINE=1. Everything runs in throwaway folders: a fake
// HOME / USERPROFILE (so ad's memory, state and locks are temp ones), a temp
// CODEX_HOME (AD_CODEX_HOME) with only the mock provider, and a scratch git
// repo as the working folder. Never the user's ~/.codex or ~/.agent-daemon.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import xtermHeadless from "@xterm/headless";
import unicode11 from "@xterm/addon-unicode11";
import { defaultScript, ev, lastUserText, startMockResponses, writeMockCodexHome } from "../testkit/mock-responses.mjs";
import { resolveCodexCommand } from "../src/engine/codex/app-server.mjs";
import { MANAGED_MARKER } from "../src/engine/codex/home.mjs";
import { screenHits } from "../scripts/check-brand.mjs";
import { brandPatterns, ENGINE } from "../src/engine/attribution.mjs";

const { Terminal } = xtermHeadless;
const { Unicode11Addon } = unicode11;
const CLI = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
const wanted = process.env.AD_REAL_ENGINE === "1";
const skip = !wanted ? "set AD_REAL_ENGINE=1 to run ad tui on the real engine binary" : resolveCodexCommand({}).source !== "pinned" ? "the pinned engine binary isn't installed" : false;
const STEP_MS = 90_000; // a first engine start can be slow while antivirus scans the binary

// The process tree under `pid` (name, pid, CPU seconds), for a timeout message:
// which helper is alive when a step stalls (P0.6). Read-only and best effort.
function processTree(pid) {
  if (!pid) return "";
  try {
    if (process.platform === "win32") {
      const ps = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const script = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,KernelModeTime,UserModeTime; $out = @(); $q = @(${Number(pid)}); while ($q.Count) { $p = $q[0]; $q = @($q | Select-Object -Skip 1); foreach ($c in $all | Where-Object ParentProcessId -eq $p) { $out += "$($c.Name) pid=$($c.ProcessId) parent=$p cpu=$([math]::Round(($c.KernelModeTime + $c.UserModeTime) / 1e7, 1))s"; $q += $c.ProcessId } }; $out -join [Environment]::NewLine`;
      return `\n--- processes under the pty (pid ${pid}) ---\n${execFileSync(ps, ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", timeout: 15000, windowsHide: true }).trim()}`;
    }
    return `\n--- processes ---\n${execFileSync("/bin/ps", ["-A", "-o", "pid,ppid,time,comm"], { encoding: "utf8", timeout: 15000 }).split("\n").filter((l) => new RegExp(`node|${ENGINE.processName}|bwrap|sandbox|git|sh\\b`).test(l)).join("\n")}`;
  } catch (err) {
    return `\n--- process tree unavailable: ${err.message} ---`;
  }
}

// AD_LIVE_KEEP=1 keeps every test's temp world for inspection (P0.6).
async function removeWithRetry(dir) {
  if (process.env.AD_LIVE_KEEP === "1") {
    process.stderr.write(`[tui-live] kept ${dir}\n`);
    return;
  }
  for (let i = 0; i < 40; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

// The scratch world: user home, engine home, a git project.
function world(mockUrl) {
  const root = mkdtempSync(join(tmpdir(), "ad-live-"));
  const home = join(root, "home");
  const codexHome = join(root, "codex-home");
  const cwd = join(root, "project");
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeMockCodexHome(codexHome, { url: mockUrl });
  // Already set up: the no-admin Windows sandbox, as `ad` would configure it.
  writeFileSync(join(codexHome, "config.toml"), `${readFileSync(join(codexHome, "config.toml"), "utf8")}\n[windows]\nsandbox = "unelevated"\n`);
  // ad-managed, as its own home is: ad writes its hooks, memory server and skills into it.
  writeFileSync(join(codexHome, MANAGED_MARKER), "");
  const git = (...a) => execFileSync("git", a, { cwd, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(cwd, "math.js"), "export const add = (a, b) => a + b;\n");
  git("add", ".");
  git("commit", "-qm", "init");
  const env = { ...process.env, HOME: home, USERPROFILE: home, AD_CODEX_HOME: codexHome, AD_TUI: "1" };
  for (const k of Object.keys(env)) if (new RegExp(`^${ENGINE.name.toUpperCase()}_`).test(k) || k === "AD_CODEX_BIN") delete env[k];
  delete env.CI; // the TUI is interactive here
  // ad's store lives under this home (journalTextOf reads it there), never a developer's own.
  for (const k of ["AD_ROOT", "AD_MEMORY_DB", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) delete env[k];
  return { root, home, codexHome, cwd, env, git };
}

// Every learning journal of the world's project, as one text. Capture files sit in
// the project's own .agent-daemon after `ad init`, else in ad's root
// (projects/<name>, P5.2): read every journal (and draining copy) in both.
function journalTextOf(w) {
  const projects = join(w.home, ".agent-daemon", "projects");
  const dirs = [join(w.cwd, ".agent-daemon"), ...(existsSync(projects) ? readdirSync(projects).map((n) => join(projects, n)) : [])];
  const journals = dirs
    .filter((d) => existsSync(d))
    .flatMap((d) => readdirSync(d).filter((n) => n.startsWith("learning-journal")).map((n) => readFileSync(join(d, n), "utf8")));
  // A prompt's capture goes straight to a current store (L5 decision 3): its notes count too.
  const dbPath = join(w.home, ".agent-daemon", "episodic.db");
  if (existsSync(dbPath)) {
    let db;
    try {
      db = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 5000 });
      // Unflagged notes only: a held-back capture isn't "captured" for these checks.
      journals.push(...db.prepare("SELECT text FROM learnings WHERE status <> 'quarantined' AND COALESCE(applied_to, '') NOT LIKE 'quarantined%'").all().map((r) => r.text));
    } catch (e) {
      // A store still being created has no learnings table yet: the journals alone this time.
      // Anything else (busy past the timeout, damaged) fails the check rather than passing it unseen.
      if (!/no such table/i.test(String(e?.message))) throw e;
    } finally {
      db?.close();
    }
  }
  return journals.join("\n");
}

// Every pty started, so a test can close them all (an open ConPTY keeps node alive).
const launched = [];

// `ad tui` in a pseudo-terminal, shown on xterm.js.
// Inline unless a case asks for fullscreen (P2.5): these cases read the terminal's scrollback.
async function launch(w, args = [], { cols = 100, rows = 30, fullscreen = false } = {}) {
  if (!fullscreen && !args.includes("--no-alt-screen")) args = ["--no-alt-screen", ...args];
  const pty = (await import("@lydell/node-pty")).default ?? (await import("@lydell/node-pty"));
  const term = new Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
  const child = pty.spawn(process.execPath, [CLI, "tui", ...args], { name: "xterm-256color", cols, rows, cwd: w.cwd, env: w.env });
  let exited = null;
  const exit = new Promise((resolve) => child.onExit((e) => resolve((exited = e))));
  let raw = "";
  child.onData((d) => {
    raw += d;
    term.write(d);
  });
  term.onData((d) => exited || child.write(d)); // the terminal's answers (cursor position, …)
  const text = () => {
    const b = term.buffer.active;
    const out = [];
    for (let i = 0; i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? "");
    return out.join("\n");
  };
  const screen = () => {
    const b = term.buffer.active;
    const out = [];
    for (let i = 0; i < term.rows; i++) out.push(b.getLine(b.viewportY + i)?.translateToString(true) ?? "");
    return out.join("\n");
  };
  const until = async (pred, what, ms = STEP_MS) => {
    const end = Date.now() + ms;
    for (;;) {
      await new Promise((r) => term.write("", r));
      const t = text();
      if (typeof pred === "function" ? pred(t) : pred.test(t)) return t;
      if (exited && !(typeof pred === "function")) throw new Error(`ad tui exited (${JSON.stringify(exited)}) waiting for ${what}\n--- screen ---\n${t.slice(-3000)}`);
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}\n--- screen ---\n${t.slice(-3000)}${processTree(child.pid)}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  const type = (s) => child.write(s);
  const count = (re, s = text()) => (s.match(re) ?? []).length;
  // Idle: the footer offers shortcuts (a running turn offers steer instead).
  const idle = () => /\? shortcuts/.test(screen()) && !/esc to interrupt/.test(screen());
  const kill = () => {
    try {
      child.kill();
    } catch {
      // gone already
    }
    term.dispose();
  };
  launched.push(kill);
  return { term, child, exit, text, screen, until, type, count, idle, kill, raw: () => raw, get exited() { return exited; } };
}

// Starts ad tui and answers the first-run trust question; resolves at the composer.
async function start(w, args, opts) {
  const t = await launch(w, args, opts);
  await t.until(/Do you trust|>_ Agent Daemon/, "the trust question or the header");
  if (/Do you trust/.test(t.text())) t.type("\r");
  await t.until(/>_ Agent Daemon[\s\S]*\? for shortcuts/, "the header card and the composer");
  return t;
}

const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

// The default mock script, plus answers for a steer and a queued prompt.
function liveScript(body) {
  const text = lastUserText(body);
  const input = Array.isArray(body?.input) ? body.input : [];
  // A tool's result after the prompt (engine may add items after it, e.g. once a command was approved).
  const lastUser = input.findLastIndex((i) => i?.type === "message" && i.role === "user");
  const output = input.slice(lastUser + 1).findLast((i) => i?.type === "function_call_output");  if (output) return [ev.created(), ev.message(`done after ${output.call_id}`), ev.completed()];
  {
    // Part 10: the engine's recap prompt answers in its schema; a parent spawns a real subagent.
    if (text.startsWith("Write a brief catch-up")) return [ev.created(), ev.message(JSON.stringify({ summary: "Live recap: the first turn answered pong.", next_action: null })), ev.completed()];
    if (text.includes("CHILDTASK")) return [ev.created(), ev.message("child read math.js"), ev.completed()];
    if (text.includes("SPAWNONE")) return [ev.created(), ev.functionCall("call-spawn", "spawn_agent", { message: "CHILDTASK read math.js" }, "multi_agent_v1"), ev.completed()];
    if (text.includes("STEERED")) return [ev.created(), ev.message("steer received"), ev.completed()];
    if (text.includes("QUEUED")) return [ev.created(), ev.message("queue ran"), ev.completed()];
    if (text.includes("EDITMATH")) {
      // An Update File patch: the engine's own diff of it must match git's line counts.
      const patch = "*** Begin Patch\n*** Update File: math.js\n@@\n export const add = (a, b) => a + b;\n+export const sub = (a, b) => a - b;\n*** End Patch";
      return [ev.created(), ev.functionCall("call-patch", "exec_command", { cmd: `apply_patch <<'EOF'\n${patch}\nEOF\n` }), ev.completed()];
    }
  }
  return defaultScript(body);
}

test("FC3 live script: ad tui on the real engine binary, end to end", { skip, timeout: 15 * 60_000 }, async () => {
  const mock = await startMockResponses({ script: liveScript });
  const w = world(mock.url);
  let t;
  // A patch turn in Auto. Where the engine's sandbox can't run the edit (GitHub's
  // Windows runners), engine asks to retry without it: that's approved too.
  // The first sandboxed action in a fresh engine home sets up the Windows sandbox (~35 s, once).
  const patchTurn = async (prompt, what) => {
    const done = () => t.count(/done after call-patch/g);
    const retries = () => t.count(/retry without sandbox\?/g);
    const [n0, r0] = [done(), retries()];
    t.type(`${prompt}\r`);
    // Up to 3 min: the sandbox setup takes longer on a busy machine.
    await t.until(() => done() > n0 || (retries() > r0 && /No, and stop/.test(t.screen())), what, 180_000);
    if (done() === n0) {
      await settle(600);
      t.type("y");
      await t.until(() => done() > n0, `${what}, outside the sandbox`);
    }
    await t.until(() => t.idle(), `${what}: its end`);
  };
  try {
    // 1. First run: trust, then the header card.
    t = await start(w);
    const head = t.text();
    assert.match(head, />_ Agent Daemon \(v[\d.]+\)/);
    assert.doesNotMatch(head, new RegExp(`on ${ENGINE.name}`));
    assert.match(head, /directory: .*git: (main|master)/);
    assert.match(head, /sandbox: +workspace-write/);

    // 2. Ask: a streamed answer, "Worked for".
    t.type("PING please\r");
    await t.until(/pong/, "the streamed answer");
    await t.until(/Worked for/, "the turn summary");

    // 3. Exec approval: the full command in a box. `y` right as it opens does
    // nothing (the 400 ms guard); Esc is "No, and stop": the turn ends.
    let n = t.count(/Run command\?/g);
    t.type("ESCALATE please\r");
    await t.until((s) => t.count(/Run command\?/g, s) > n, "the exec approval");
    await t.until(/1\. Yes +\(y\)/, "the approval choices");
    t.type("y");
    await settle(150);
    assert.match(t.screen(), /1\. Yes +\(y\)/, "y within 400 ms of opening does nothing");
    t.type("\x1b");
    await t.until(() => !/No, and stop/.test(t.screen()) && t.idle(), "the modal closed and the turn stopped");
    let ran = t.count(/done after call-escalate/g);
    assert.equal(ran, 0, "the declined command's turn didn't carry on");
    // Again, approved once the guard has passed: it runs and the agent carries on.
    n = t.count(/Run command\?/g);
    t.type("ESCALATE again\r");
    await t.until((s) => t.count(/Run command\?/g, s) > n, "the second exec approval");
    await settle(600);
    t.type("y");
    await t.until((s) => t.count(/done after call-escalate/g, s) > ran, "the agent carrying on after the approval");
    await t.until(() => t.idle(), "the turn's end");

    // 4a. A patch in Auto (workspace-write) applies without asking; /undo puts it back.
    await patchTurn("PATCH please", "the patch turn");
    await t.until(() => existsSync(join(w.cwd, "hello.txt")), "hello.txt written");
    t.type("/undo\r");
    await t.until(/Undid the last turn: 1 file put back/, "the undo");
    assert.ok(!existsSync(join(w.cwd, "hello.txt")), "the agent's file is gone again");
    await t.until(/PATCH please\s*$/m, "the prompt back in the composer");
    t.type("\x7f".repeat(20));

    // 4a'. An edit of a committed file: /undo puts it back (the engine's diff counts match git's).
    const math = readFileSync(join(w.cwd, "math.js"), "utf8");
    await patchTurn("EDITMATH please", "the math.js edit");
    assert.match(readFileSync(join(w.cwd, "math.js"), "utf8"), /export const sub/);
    const undone0 = t.count(/Undid the last turn: 1 file put back/g);
    t.type("/undo\r");
    await t.until((s) => t.count(/Undid the last turn: 1 file put back/g, s) > undone0 || /Not undone: math\.js/.test(s), "the undo of the edit");
    assert.equal(readFileSync(join(w.cwd, "math.js"), "utf8"), math, "math.js is back, byte for byte");
    await t.until(/EDITMATH please\s*$/m, "the prompt back in the composer");
    t.type("\x7f".repeat(20));

    // 4b. Read only: the patch asks first; `y` approves and the file changes.
    t.type("/permissions\r");
    await t.until(/Read only/, "the permissions picker");
    t.type("\r"); // Read only is first
    await settle();
    n = t.count(/done after call-patch/g);
    const asks = t.count(/Apply file changes\?/g);
    t.type("PATCH again\r");
    await t.until((s) => t.count(/Apply file changes\?/g, s) > asks && /4\. No, and stop/.test(t.screen()), "the patch approval");
    assert.match(t.screen(), /hello\.txt\s+\(\+1 -0\)[\s\S]*\+ hello from the mock/, "the diff in the box");
    await settle(600);
    t.type("y");
    await t.until((s) => t.count(/done after call-patch/g, s) > n, "the approved patch turn");
    await t.until(() => t.idle(), "the turn's end");
    assert.equal(readFileSync(join(w.cwd, "hello.txt"), "utf8").trim(), "hello from the mock");
    t.type("/permissions\r");
    await t.until(/Auto/, "the permissions picker again");
    t.type("\x1b[B\r"); // Auto
    await settle();

    // 5. Steer: text sent while a turn runs joins it.
    t.type("HOLD a long answer\r");
    await mock.held();
    await t.until(/enter steer/, "the steer hint");
    t.type("STEERED make it short\r");
    await settle(500);
    mock.release();
    await t.until(/steer received/, "the answer following the steer");
    await t.until(() => t.idle(), "the turn's end");

    // 6. Queue: Tab while a turn runs queues it; it runs after.
    await t.until(() => t.idle(), "idle again");
    t.type("HOLD another\r");
    await mock.held();
    t.type("QUEUED next\t");
    await t.until(/queued: QUEUED next/, "the queued row");
    mock.release();
    await t.until(/queue ran/, "the queued prompt's answer");
    await t.until(() => t.idle(), "the turn's end");

    // 7. Interrupt: Esc on a running turn.
    const hangups = mock.hangups;
    t.type("HOLD third\r");
    await mock.held();
    await settle(300);
    t.type("\x1b");
    await t.until(/Interrupting/, "Interrupting…");
    await t.until(() => mock.hangups > hangups, "engine hanging up the model request");
    await t.until(() => t.idle(), "idle after the interrupt");

    // Esc Esc while idle: the rewind picker; Esc closes it.
    await settle(300);
    t.type("\x1b");
    await t.until(/Esc again to rewind/, "the rewind hint");
    t.type("\x1b");
    await t.until(/Rewind to/, "the rewind picker");
    t.type("\x1b");
    await settle();

    // /undo refuses a file the user changed after the turn; force puts it back.
    rmSync(join(w.cwd, "hello.txt"));
    await patchTurn("PATCH once more", "the third patch");
    writeFileSync(join(w.cwd, "hello.txt"), "the user's own words\n");
    t.type("/undo\r");
    await t.until(/Not undone: hello\.txt \(changed since the agent's edit\)/, "the refusal");
    assert.equal(readFileSync(join(w.cwd, "hello.txt"), "utf8"), "the user's own words\n");
    const undone = t.count(/Undid the last turn: 1 file put back/g);
    t.type("/undo force\r");
    await t.until((s) => t.count(/Undid the last turn: 1 file put back/g, s) > undone, "the forced undo");
    assert.ok(!existsSync(join(w.cwd, "hello.txt")));
    await settle();
    t.type("\x7f".repeat(30));

    // Ctrl+T: the transcript in a pager; Esc closes it.
    t.type("\x14");
    await t.until(() => /Transcript \d+.\d+ of \d+/.test(t.screen()), "the pager");
    t.type("\x1b");
    await t.until(() => !/Transcript \d+.\d+ of \d+/.test(t.screen()) && t.idle(), "the pager closed");

    // Narrower, then wider: no ghost copies of the footer on screen.
    t.child.resize(70, 30);
    t.term.resize(70, 30);
    await settle(800);
    t.child.resize(100, 30);
    t.term.resize(100, 30);
    await settle(800);
    assert.equal((t.screen().match(/\? shortcuts/g) ?? []).length, 1, `one footer after resizing:\n${t.screen()}`);

    // G2: nothing on ad's screen names the engine, except the attribution texts and model names.
    const shown = screenHits(t.text(), { allow: brandPatterns() });
    assert.deepEqual(shown.map((h) => h.text), [], "ad's screen names the engine");
    // …nor the files ad writes: /export, and the managed instructions block.
    t.type("/export brand-check.md\r");
    await t.until(() => existsSync(join(w.cwd, "brand-check.md")), "the export");
    const written = readFileSync(join(w.cwd, "brand-check.md"), "utf8") + "\n" + readFileSync(join(w.codexHome, "AGENTS.md"), "utf8");
    assert.deepEqual(screenHits(written, { allow: brandPatterns() }).map((h) => h.text), [], "a file ad wrote names the engine");

    // 9. Quit: Ctrl+C twice on an empty prompt.
    t.type("\x03");
    await t.until(/Ctrl\+C again/, "the quit arming hint");
    t.type("\x03");
    const e = await t.exit;
    assert.equal(e.exitCode, 0, t.text().slice(-2000));
    const thread = /ad tui --resume (\S+)/.exec(t.text())?.[1];
    assert.ok(thread, "the resume hint");

    // 10. ad tui --last: the same conversation, and it carries on.
    t = await launch(w, ["--last"]);
    await t.until(/queue ran/, "the earlier turns, resumed");
    await t.until(() => t.idle(), "the composer");
    n = t.count(/pong/g);
    t.type("PING after resume\r");
    await t.until((s) => t.count(/pong/g, s) > n, "an answer in the resumed conversation");
    t.type("\x03");
    await settle(200);
    t.type("\x03");
    const e2 = await t.exit;
    assert.equal(e2.exitCode, 0);
    assert.match(t.text(), new RegExp(`ad tui --resume ${thread.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), "the same thread");
  } catch (err) {
    err.message += `\n--- model requests ---\n${mock.requests.map((r) => JSON.stringify(r)).join("\n")}`;
    throw err;
  } finally {
    for (const k of launched.splice(0)) k();
    await mock.close();
    await removeWithRetry(w.root);
  }
});

test("FC4 live: ad's own features in ad tui on the real engine binary", { skip, timeout: 10 * 60_000 }, async () => {
  const mock = await startMockResponses({ script: liveScript });
  const w = world(mock.url);
  let t;
  const run = async (cmd, expect, what) => {
    t.type(`${cmd}\r`);
    await t.until(expect, what);
    await t.until(() => t.idle(), `idle after ${cmd}`);
  };
  try {
    t = await start(w);
    await run("/memory", /ad memory: 0 learnings/, "the memory summary");

    // /private: the model gets the wrapper; the transcript shows the prompt as typed.
    await run("/private", /Private: your prompts are wrapped/, "private on");
    await run("PING privately", /pong/, "the private turn");
    assert.ok(mock.requests.some((r) => r.text === "<private>PING privately</private>"), "the model got the wrapped prompt");
    assert.match(t.text(), /› PING privately {2}\(private\)/);
    await run("/private", /Private is off/, "private off");

    // A correction: captured by ad's hooks during the turn, shown right after it.
    await run("actually we use pnpm, not npm", /Learned: we use pnpm, not npm/, "the learned row");
    await run("/memory recent", /\[correction\] we use pnpm, not npm/, "the captured learning");
    await run("/schedule", /No scheduled jobs/, "schedules");
    await run("/team", /No teams/, "teams");
    await run("/proposals", /No skill proposals waiting/, "proposals");

    // /loop: a real `ad loop` in the background, a row per iteration; /loop stop ends it.
    t.type('/loop "PING loop objective"\r');
    await t.until(/Loop: started/, "the loop start");
    await t.until(/Loop: iteration 1 completed/, "the first iteration", 120_000);
    t.type("/loop stop\r");
    await t.until(/Loop: finished after \d+ iterations?/, "the loop's end", 120_000);
    assert.ok(mock.requests.some((r) => /Objective:\s*PING loop objective/.test(r.text)), "the loop prompted the model");

    // /clear (the engine's): the screen and the scrollback go; a new, named conversation starts.
    await run("/clear tidy", /New conversation: tidy\./, "cleared");
    assert.doesNotMatch(t.text(), /Learned: pnpm/, "the scrollback from before /clear is gone (ED3 reached the terminal)");
    // /archive asks first; /resume archived brings it back.
    await run("PING archive me", /pong/, "a turn to archive");
    t.type("/archive\r");
    await t.until(/Archive this conversation\?/, "the question");
    await settle(600); // past the arm delay
    t.type("y");
    await t.until(/Archived\. \/resume archived brings it back\./, "archived");
    await t.until(() => t.idle(), "idle after /archive");
    t.type("/resume archived\r");
    await t.until(/Resume an archived conversation/, "the archived list");
    t.type("\r");
    await t.until(/Unarchived and resumed\./, "unarchived and resumed");

    t.type("\x03");
    await settle(200);
    t.type("\x03");
    assert.equal((await t.exit).exitCode, 0);
  } catch (err) {
    err.message += `\n--- model requests ---\n${mock.requests.map((r) => JSON.stringify(r.text)).join("\n")}`;
    throw err;
  } finally {
    for (const k of launched.splice(0)) k();
    await mock.close();
    await removeWithRetry(w.root);
  }
});

// terminal UI plan Part 4: the engine's plan mode in ad tui, on the real engine.
const PLAN_BODY = ["# Add hello", "", "- write hello.txt"].join("\n");
function planScript(body) {
  const text = lastUserText(body);
  const input = Array.isArray(body?.input) ? body.input : [];
  const lastUser = input.findLastIndex((i) => i?.type === "message" && i.role === "user");
  const output = input.slice(lastUser + 1).findLast((i) => i?.type === "function_call_output");
  if (output) return [ev.created(), ev.message(`done after ${output.call_id}`), ev.completed()];
  if (text.includes("PLANME")) {
    const reply = ["Looked around.", "<proposed_plan>", PLAN_BODY, "</proposed_plan>", ""].join("\n");
    return [ev.created(), ev.messageAdded(), ev.textDelta(reply.slice(0, 30)), ev.textDelta(reply.slice(30)), ev.message(reply), ev.completed()];
  }
  if (text === "Implement the plan.") {
    const patch = ["*** Begin Patch", "*** Add File: hello.txt", "+hello from the plan", "*** End Patch"].join("\n");
    return [ev.created(), ev.functionCall("call-patch", "exec_command", { cmd: `apply_patch <<'EOF'\n${patch}\nEOF\n` }), ev.completed()];
  }
  return defaultScript(body);
}

test("Part 4 live: /plan, a proposed plan, and 'Yes, implement this plan' on the real engine binary", { skip, timeout: 10 * 60_000 }, async () => {
  const mock = await startMockResponses({ script: planScript });
  const w = world(mock.url);
  let t;
  try {
    t = await start(w);
    t.type("/plan PLANME\r");
    await t.until(/Plan mode \(shift\+tab to cycle\)/, "the plan chip");
    await t.until(/Proposed Plan[\s\S]*Add hello[\s\S]*write hello\.txt/, "the proposed plan cell");
    await t.until(/Implement this plan\?/, "the choice");
    const asked = mock.requests.find((r) => r.text === "PLANME");
    assert.equal(asked?.mode, "plan", "the model was in engine's Plan mode");
    await settle(600); // past the arm delay
    // Where the engine's sandbox can't run the edit (GitHub's Windows runners), engine asks to retry without it.
    const done = () => t.count(/done after call-patch/g);
    const retries = () => t.count(/retry without sandbox\?/g);
    t.type("1");
    await t.until(() => done() > 0 || (retries() > 0 && /No, and stop/.test(t.screen())), "the implement turn", 180_000);
    if (done() === 0) {
      await settle(600);
      t.type("y");
      await t.until(() => done() > 0, "the patch, outside the sandbox");
    }
    await t.until(() => t.idle(), "idle after the implement turn");
    assert.ok(existsSync(join(w.cwd, "hello.txt")), "the plan was implemented");
    const implement = mock.requests.find((r) => r.text === "Implement the plan.");
    assert.ok(implement, "engine's message was sent");
    assert.notEqual(implement.mode, "plan", "implemented in Default mode");
    assert.doesNotMatch(t.screen(), /Plan mode/, "the chip is gone");

    t.type("\x03");
    await settle(200);
    t.type("\x03");
    assert.equal((await t.exit).exitCode, 0);
  } catch (err) {
    err.message += `\n--- model requests ---\n${mock.requests.map((r) => JSON.stringify([r.text, r.mode])).join("\n")}`;
    throw err;
  } finally {
    for (const k of launched.splice(0)) k();
    await mock.close();
    await removeWithRetry(w.root);
  }
});

// terminal UI plan Part 5: background terminals in ad tui, on the real engine.
function bgScript(body) {
  const text = lastUserText(body);
  const input = Array.isArray(body?.input) ? body.input : [];
  const lastUser = input.findLastIndex((i) => i?.type === "message" && i.role === "user");
  const output = input.slice(lastUser + 1).findLast((i) => i?.type === "function_call_output");
  // The command's output goes into the reply: on a CI runner whose sandbox refuses it, the screen says why.
  const said = (o) => String(typeof o?.output === "string" ? o.output : JSON.stringify(o?.output ?? "")).replace(/\s+/g, " ").slice(0, 160);
  if (output) return [ev.created(), ev.message(`server is up (${output.call_id}): ${said(output)}`), ev.completed()];
  if (text.includes("BGSTART")) return [ev.created(), ev.functionCall("call-bg", "exec_command", { cmd: "node bg.js", yield_time_ms: 1500 }), ev.completed()];
  return defaultScript(body);
}

test("Part 5 live: a background terminal outlives the turn; /ps lists it and /stop ends the process", { skip, timeout: 10 * 60_000 }, async (ctx) => {
  const mock = await startMockResponses({ script: bgScript });
  const w = world(mock.url);
  const pidFile = join(w.cwd, "bg.pid");
  const logFile = join(w.cwd, "bg.log");
  // It ticks into a file: "running" is the file growing. (A pid isn't enough: on
  // Linux the engine's sandbox gives the command its own PID namespace.)
  writeFileSync(
    join(w.cwd, "bg.js"),
    `const fs = require("fs");\nfs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nconsole.log("listening");\nsetInterval(() => { fs.appendFileSync(${JSON.stringify(logFile)}, "t"); console.log("tick " + Date.now()); }, 300);\n`,
  );
  const size = () => (existsSync(logFile) ? statSync(logFile).size : 0);
  const running = async () => {
    const before = size();
    await settle(1200);
    return size() > before;
  };
  // Only where the pid is the host's (not Linux, see above): a last-resort kill in `finally`.
  const alive = (pid) => {
    if (process.platform === "linux") return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  // The engine's Linux sandbox once left an empty /tmp/.git here (a writable /tmp
  // root); the mock home now excludes /tmp, and this run must not make one.
  const strayGit = "/tmp/.git";
  const strayBefore = process.platform === "linux" && existsSync(strayGit);
  let t;
  let pid = null;
  try {
    t = await start(w);
    t.type("BGSTART\r");
    // Approvals (or a retry outside the sandbox on CI's Windows runners) are approved.
    // Up to 5 min: a fresh engine home sets up the Windows sandbox first (2+ min seen on a busy machine).
    const end = Date.now() + 300_000;
    while (!/server is up/.test(t.text())) {
      if (Date.now() > end) throw new Error(`no answer after the background start\n${t.text().slice(-2000)}`);
      if (/Run command\?|retry without sandbox\?/.test(t.screen()) && /\(y\)|No, and stop/.test(t.screen())) {
        await settle(600);
        t.type("y");
      }
      await settle(300);
    }
    await t.until(() => t.idle(), "the turn's end");
    // GitHub's Windows runner: engine 0.160's non-admin sandbox refuses the
    // command outright (no "retry without sandbox?"), so there is nothing to
    // test there. Any other failure still fails.
    const refused = /cannot enforce split writable root sets/.test(t.text().replace(/\s+/g, " "));
    if (refused) return void ctx.skip("The engine's unelevated Windows sandbox refused the command on this machine (\"cannot enforce split writable root sets\")");
    await t.until(() => existsSync(pidFile) && existsSync(logFile), "the script running");
    pid = Number(readFileSync(pidFile, "utf8"));
    assert.ok(await running(), "the background process outlives the turn");
    await t.until(/1 background terminal running · \/ps to view · \/stop to close/, "the footer");
    t.type("/ps\r");
    await t.until(/Background terminals[\s\S]*node bg\.js[\s\S]*↳ /, "/ps");
    t.type("/stop\r");
    await t.until(/Stopping all background terminals\./, "/stop");
    const gone = Date.now() + 15_000;
    let still = await running();
    while (still && Date.now() < gone) still = await running();
    assert.equal(still, false, "the process ended");
    await t.until(() => !/background terminal running/.test(t.screen()), "the footer cleared");

    t.type("\x03");
    await settle(200);
    t.type("\x03");
    assert.equal((await t.exit).exitCode, 0);
    if (process.platform === "linux" && !strayBefore) assert.equal(existsSync(strayGit), false, "the run left a stray /tmp/.git");
  } catch (err) {
    err.message += `\n--- model requests ---\n${mock.requests.map((r) => JSON.stringify(r.text)).join("\n")}`;
    throw err;
  } finally {
    if (pid && alive(pid)) process.kill(pid);
    for (const k of launched.splice(0)) k();
    await mock.close();
    await removeWithRetry(w.root);
  }
});

// terminal UI plan Part 6: /cd on the real engine.
test("Part 6 live: /cd forks the conversation into another folder, and the next edit lands there", { skip, timeout: 10 * 60_000 }, async () => {
  const mock = await startMockResponses({ script: liveScript });
  const w = world(mock.url);
  const sub = join(w.cwd, "sub");
  mkdirSync(sub);
  let t;
  try {
    t = await start(w);
    t.type("PING first\r");
    await t.until(/pong/, "a first turn");
    await t.until(() => t.idle(), "idle");
    t.type("/cd sub\r");
    await t.until(/Do you trust[\s\S]*sub\?/, "the trust question");
    await settle(600);
    t.type("1");
    await t.until(/Working directory changed to:\s+\S*sub/, "changed"); // a long temp path wraps (macOS: /private/var/…)
    // The patch turn; outside the sandbox where CI's Windows runners need it.
    const done = () => t.count(/done after call-patch/g);
    t.type("PATCH please\r");
    const end = Date.now() + 180_000;
    while (done() === 0) {
      if (Date.now() > end) throw new Error(`no patch\n${t.text().slice(-2000)}`);
      if (/retry without sandbox\?|Apply file changes\?/.test(t.screen()) && /\(y\)|No, and stop/.test(t.screen())) {
        await settle(600);
        t.type("y");
      }
      await settle(300);
    }
    await t.until(() => t.idle(), "idle after the patch");
    assert.ok(existsSync(join(sub, "hello.txt")), "the edit landed in the new folder");
    assert.ok(!existsSync(join(w.cwd, "hello.txt")), "not in the old one");
    t.type("/pwd\r");
    await t.until(/Current working directory:\s+\S*sub/, "/pwd");

    t.type("\x03");
    await settle(200);
    t.type("\x03");
    assert.equal((await t.exit).exitCode, 0);
  } catch (err) {
    err.message += `\n--- model requests ---\n${mock.requests.map((r) => JSON.stringify(r.text)).join("\n")}`;
    throw err;
  } finally {
    for (const k of launched.splice(0)) k();
    await mock.close();
    await removeWithRetry(w.root);
  }
});

// terminal UI plan Part 7: /side on the real engine, while a main turn runs.
test("Part 7 live: a side question while the main turn runs; the side runs without ad's hooks; nothing merges back", { skip, timeout: 10 * 60_000 }, async () => {
  const mock = await startMockResponses({ script: liveScript });
  const w = world(mock.url);
  const journalText = () => journalTextOf(w);
  let t;
  try {
    t = await start(w);
    t.type("PING first\r");
    await t.until(/pong/, "a first turn");
    await t.until(() => t.idle(), "idle");
    t.type("HOLD main\r");
    await t.until(/waiting/, "the main turn, held");
    t.type("/side Actually, we use pnpm here, not npm.\r");
    await t.until(/Side from main thread/, "the panel");
    await t.until(() => mock.requests.some((r) => r.text === "Actually, we use pnpm here, not npm."), "the side question at the model");
    const asked = mock.requests.find((r) => r.text === "Actually, we use pnpm here, not npm.");
    assert.ok(asked.userTexts.includes("PING first"), "the side sees the main history");
    assert.ok(asked.userTexts.some((x) => x.startsWith("Side conversation boundary.")), "engine's boundary");
    assert.ok(asked.developerTexts.some((x) => x.includes("You are in a side conversation, not the main thread.")), "engine's side instructions");
    await t.until((s) => (s.match(/pong/g) ?? []).length >= 2, "the side answer");
    mock.release();
    await t.until(/waiting, released/, "the main turn going on");
    t.type("\x03"); // empty prompt in the side: closes it
    await t.until((s) => /Side conversation/.test(s) && !/Side from main thread/.test(t.screen()), "closed into the scrollback");
    await settle(2000); // hooks run after a prompt; give them time
    assert.doesNotMatch(journalText(), /pnpm/, "the side ran without ad's hooks");
    // The same words in the main conversation are captured (the hooks work there).
    await t.until(() => t.idle(), "idle");
    t.type("Actually, we use pnpm here, not npm.\r");
    await t.until(() => /pnpm/.test(journalText()), "captured in the main conversation", 60_000);

    t.type("\x03");
    await settle(200);
    t.type("\x03");
    assert.equal((await t.exit).exitCode, 0);
  } catch (err) {
    err.message += `\n--- model requests ---\n${mock.requests.map((r) => JSON.stringify(r.text)).join("\n")}`;
    throw err;
  } finally {
    for (const k of launched.splice(0)) k();
    await mock.close();
    await removeWithRetry(w.root);
  }
});

// terminal UI plan Part 8: the engine's Vim mode in the real terminal.
test("Part 8 live: /vim, editing in Normal and Insert, and the prompt that reaches the model", { skip, timeout: 10 * 60_000 }, async () => {
  const mock = await startMockResponses({ script: liveScript });
  const w = world(mock.url);
  let t;
  try {
    t = await start(w);
    t.type("/vim\r");
    await t.until(/Vim mode enabled\./, "on");
    await t.until(/Vim: Normal/, "Normal");
    t.type("iPING vim mode");
    await t.until(/Vim: Insert/, "Insert");
    await settle(200);
    t.type("\x1b"); // alone, so it isn't read as Alt+key
    await t.until(/Vim: Normal/, "back to Normal");
    t.type("0wd$"); // line start, next word, delete to the end: "PING " is left
    await settle(300);
    t.type("\r");
    await t.until(/pong/, "the model's answer");
    const sent = mock.requests.find((r) => r.text?.startsWith("PING"));
    assert.ok(sent, "the edited prompt reached the model");
    assert.doesNotMatch(sent.text, /vim|mode/, "the words removed in Normal mode stayed out");
    await t.until(/Vim: Insert/, "a new draft starts in Insert");

    t.type("\x03");
    await settle(200);
    t.type("\x03");
    assert.equal((await t.exit).exitCode, 0);
  } catch (err) {
    err.message += `\n--- model requests ---\n${mock.requests.map((r) => JSON.stringify(r.text)).join("\n")}`;
    throw err;
  } finally {
    for (const k of launched.splice(0)) k();
    await mock.close();
    await removeWithRetry(w.root);
  }
});

// terminal UI plan Part 9: syntax highlighting and /theme in the real terminal.
test("Part 9 live: /theme saves tui.theme through the real engine, and code is coloured", { skip, timeout: 10 * 60_000 }, async () => {
  const mock = await startMockResponses({ script: liveScript });
  const w = world(mock.url);
  // This assertion needs a colour-capable terminal, independent of the runner.
  delete w.env.NO_COLOR;
  w.env.TERM = "xterm-256color";
  let t;
  try {
    t = await start(w);
    t.type("/theme\r");
    await t.until(/Select Syntax Theme/, "the picker");
    await t.until(/Move up\/down to live preview themes/, "the preview");
    t.type("\x1b[B"); // catppuccin-mocha
    await settle(200);
    t.type("\r");
    await t.until(/Syntax theme: catppuccin-mocha\. Saved\./, "saved");
    const config = readFileSync(join(w.codexHome, "config.toml"), "utf8");
    assert.match(config, /theme\s*=\s*"catppuccin-mocha"/, "engine wrote it to ad's engine home");
    // A truecolor keyword colour reaches the terminal (#cba6f7 → 203;166;247, or its 256-colour cube index).
    t.type("/theme\r");
    await t.until(() => /Select Syntax Theme/.test(t.screen()), "the picker again");
    assert.ok(/\x1b\[(?:[0-9;]*;)?38;(?:2;203;166;247|5;\d+)m/.test(t.raw()), "the preview's code is coloured by the theme");
    t.type("\x1b");
    await settle(200);

    t.type("\x03");
    await settle(200);
    t.type("\x03");
    assert.equal((await t.exit).exitCode, 0);
  } finally {
    for (const k of launched.splice(0)) k();
    await mock.close();
    await removeWithRetry(w.root);
  }
});

// terminal UI plan Part 10: /recap and /subagents on the real engine.
test("Part 10 live: /recap from a temporary thread with no tools or hooks; /subagents watches a real subagent", { skip, timeout: 10 * 60_000 }, async () => {
  const mock = await startMockResponses({ script: liveScript });
  const w = world(mock.url);
  const journalText = () => journalTextOf(w);
  let t;
  try {
    t = await start(w);
    t.type("PING first\r");
    await t.until(/pong/, "a first turn");
    await t.until(() => t.idle(), "idle");
    t.type("/recap\r");
    await t.until(/Recap: Live recap: the first turn answered pong\./, "the recap");
    const asked = mock.requests.find((r) => r.text.startsWith("Write a brief catch-up"));
    assert.ok(asked, "engine's recap prompt reached the model");
    assert.match(asked.text, /Conversation:\nUser: PING first\n\nAssistant: pong/);
    assert.doesNotMatch(journalText(), /Write a brief catch-up/, "ad's hooks never saw the recap's thread");

    // A real subagent: the parent calls the engine's spawn_agent; the child runs its own turn.
    t.type("SPAWNONE\r");
    assert.deepEqual(mock.requests.find((r) => r.text.startsWith("Write a brief catch-up")).tools, [], "the recap's thread offers the model no tool");
    await t.until(/done after call-spawn/, "the parent's turn");
    await t.until(() => mock.requests.some((r) => r.text.includes("CHILDTASK")), "the child's turn at the model");
    await t.until(() => t.idle(), "idle");
    t.type("/subagents\r");
    await t.until(/Main \[default\]/, "the picker, the main conversation first");
    t.type("\x1b[B");
    await settle(200);
    t.type("\r");
    await t.until(/child read math\.js/, "the subagent's own transcript");
    t.type("\x1b");
    await settle(300);

    t.type("\x03");
    await settle(200);
    t.type("\x03");
    assert.equal((await t.exit).exitCode, 0);
  } finally {
    for (const k of launched.splice(0)) k();
    await mock.close();
    await removeWithRetry(w.root);
  }
});


test("error paths live: signed-out first run has a clean sign-in picker", { skip, timeout: 60_000 }, async () => {
  const mock = await startMockResponses();
  const w = world(mock.url);
  let t;
  try {
    // Only files in this test's throwaway home; no real provider or login.
    writeFileSync(join(w.codexHome, "config.toml"), 'cli_auth_credentials_store = "file"\n');
    for (const k of ["OPENAI_API_KEY", "OPENROUTER_API_KEY", "AD_ENGINE_DIR", "AD_ENGINE_BIN"]) delete w.env[k];
    t = await launch(w);
    await t.until(/Sign in[\s\S]*OpenAI API key[\s\S]*OpenRouter[\s\S]*ChatGPT/, "the sign-in picker");
    assert.deepEqual(screenHits(t.text(), { allow: brandPatterns() }), []);
    t.type("\x1b");
    await t.exit;
  } finally {
    t?.kill();
    await mock.close();
    await removeWithRetry(w.root);
  }
});

test("error paths live: a model rejection is mapped with raw details in /warnings", { skip, timeout: 90_000 }, async () => {
  const raw = `${ENGINE.name}: model nope does not exist`;
  const mock = await startMockResponses({ script: () => [ev.created(), ev.failed("missing-model", raw)] });
  const w = world(mock.url);
  let t;
  try {
    writeMockCodexHome(w.codexHome, { url: mock.url, model: "nope" });
    t = await start(w);
    t.type("PING missing model\r");
    await t.until(/The engine sent a notice|The engine reported a problem/, "mapped model rejection");
    await t.until(() => t.idle(), "idle after the failure");
    assert.ok(mock.requests.some((req) => req.model === "nope"), "the backend saw the unknown model");
    assert.deepEqual(screenHits(t.text(), { allow: brandPatterns() }), []);
    t.type("/warnings\r");
    await t.until(/details:.*model nope does not exist/, "raw model rejection");
    t.type("/quit\r");
    await t.exit;
  } finally {
    t?.kill();
    await mock.close();
    await removeWithRetry(w.root);
  }
});

test("prompt at the bottom live: the composer starts on the last rows and stays there; prompt.atBottom false keeps it under the header", { skip, timeout: 5 * 60_000 }, async () => {
  const mock = await startMockResponses({ script: liveScript });
  const w = world(mock.url);
  let t;
  const lastRow = () => t.screen().split("\n").at(-1);
  try {
    t = await start(w);
    await t.until(() => t.idle(), "idle at the start");
    assert.match(lastRow(), /\? shortcuts/, "the footer is on the screen's last row from the start");
    t.type("PING please\r");
    await t.until(/pong/, "the answer");
    await t.until(() => t.idle(), "idle after the turn");
    assert.match(lastRow(), /\? shortcuts/, "still on the last row after a turn");
    const shown = t.text();
    assert.ok(shown.indexOf("pong") > shown.indexOf(">_ Agent Daemon"), `the answer below the header (pong at ${shown.indexOf("pong")}, header at ${shown.indexOf(">_ Agent Daemon")})\n--- screen ---\n${shown.slice(-3000)}`);
    t.type("/quit\r");
    await t.exit;
    t.kill();

    mkdirSync(join(w.home, ".agent-daemon", "tui"), { recursive: true });
    writeFileSync(join(w.home, ".agent-daemon", "tui", "prefs.json"), JSON.stringify({ "prompt.atBottom": false }));
    t = await start(w);
    await t.until(() => t.idle(), "idle with the preference off");
    assert.doesNotMatch(lastRow(), /\? shortcuts/, "off: the composer follows the transcript, like the engine's inline mode");
    t.type("/quit\r");
    await t.exit;
  } finally {
    t?.kill();
    await mock.close();
    await removeWithRetry(w.root);
  }
});

// P4.1 Done-when: one ad tui conversation with a command and a patch is recorded, and
// `ad sessions show --last --json` reads it back; the record holds no reasoning or key.
test("P4.1 live: a command and a patch in ad tui are in the session record; ad sessions show --last --json", { skip, timeout: 10 * 60_000 }, async (ctx) => {
  const mock = await startMockResponses({ script: liveScript });
  const w = world(mock.url);
  const key = ["sk", "test", "LIVEKEY0123456789abcdefghij"].join("-");
  let t;
  try {
    t = await start(w);
    const answer = async (doneRe, what) => {
      const end = Date.now() + 180_000;
      while (!doneRe.test(t.text())) {
        if (Date.now() > end) throw new Error(`no ${what}\n${t.text().slice(-2000)}`);
        if (/retry without sandbox\?|Apply file changes\?|Run this command\?|Allow command\?/i.test(t.screen()) && /\(y\)|No, and stop/.test(t.screen())) {
          await settle(600);
          t.type("y");
        }
        await settle(300);
      }
      await t.until(() => t.idle(), `idle after ${what}`);
    };
    t.type(`SHELL with ${key}\r`);
    await answer(/done after call-shell/, "the command");
    // GitHub's Windows runner refuses the command outright (as in Part 5): no exec to record.
    if (/cannot enforce split writable root sets/.test(t.text().replace(/\s+/g, " "))) {
      return void ctx.skip("The engine's unelevated Windows sandbox refused the command on this machine (\"cannot enforce split writable root sets\")");
    }
    // Or the engine rejected it before it started: no command cell at all, only a warning.
    const shellTurn = t.text().slice(t.text().lastIndexOf("SHELL with"), t.text().lastIndexOf("done after call-shell"));
    if (process.platform === "win32" && !/\b(Ran|Running|Failed|Declined|Stopped)\b/.test(shellTurn)) {
      return void ctx.skip("The engine rejected the command before it started on this machine (no command cell; the Windows sandbox isn't set up here)");
    }
    t.type("PATCH please\r");
    await answer(/done after call-patch/, "the patch");
    t.type("/status\r");
    await t.until(/session\s+ses_\w+ \u{b7} binding 1/u, "the session row in /status");
    t.type("\x03");
    await settle(200);
    t.type("\x03");
    assert.equal((await t.exit).exitCode, 0);

    const shown = execFileSync(process.execPath, [CLI, "sessions", "show", "--last", "--json"], { cwd: w.cwd, env: w.env, encoding: "utf8" });
    const s = JSON.parse(shown);
    assert.equal(s.origin, "tui");
    assert.equal(s.state, "closed");
    assert.equal(s.bindings.length, 1, JSON.stringify(s.bindings));
    assert.ok(s.bindings[0].target?.key, "the binding's target");
    const tools = s.turns.flatMap((x) => x.tools);
    assert.ok(tools.some((x) => x.effect === "exec" && x.status === "succeeded"), JSON.stringify(tools));
    assert.ok(tools.some((x) => x.effect === "write" && x.status === "succeeded"), JSON.stringify(tools));
    assert.deepEqual([...new Set(s.turns.map((x) => x.trigger))], ["user"]);
    const dir = join(w.home, ".agent-daemon", "sessions");
    const raw = readdirSync(dir).filter((n) => n.endsWith(".jsonl")).map((n) => readFileSync(join(dir, n), "utf8")).join("\n");
    for (const bad of ["encrypted_content", "summaryText", key, "sk-test-"]) assert.ok(!raw.includes(bad), `the record holds ${bad}`);
  } catch (err) {
    err.message += `\n--- model requests ---\n${mock.requests.map((r) => JSON.stringify(r.text)).join("\n")}`;
    // What the command did on screen (the Windows runner's sandbox has refused commands in more than one way).
    if (t) err.message += `\n--- screen (last 3000 chars) ---\n${t.text().slice(-3000)}`;
    throw err;
  } finally {
    for (const k of launched.splice(0)) k();
    await mock.close();
    await removeWithRetry(w.root);
  }
});

test("fullscreen live (P2.5): the alternate screen on the real engine; PageUp, Ctrl+End, F3 and a drag that copies; quit gives the shell its screen back", { skip, timeout: 5 * 60_000 }, async () => {
  const mock = await startMockResponses({ script: liveScript });
  const w = world(mock.url);
  writeFileSync(join(w.codexHome, "config.toml"), `${readFileSync(join(w.codexHome, "config.toml"), "utf8")}\n[tui]\nfullscreen_transcript = true\n`);
  // Over SSH a copy also goes to the terminal (OSC 52), which the raw stream shows; copy-on-select stays on.
  w.env.SSH_CONNECTION = "10.0.0.1 1 10.0.0.2 22";
  delete w.env.WT_SESSION;
  delete w.env.TERM_PROGRAM;
  let t;
  try {
    t = await start(w, [], { fullscreen: true });
    assert.equal(t.term.buffer.active.type, "alternate", "fullscreen: ad's own screen");
    for (let i = 0; i < 3; i++) {
      t.type(`PING ${i}\r`);
      await t.until((x) => (x.match(/pong/g) ?? []).length > i, `answer ${i}`);
      await t.until(() => t.idle(), `idle after turn ${i}`);
    }
    t.type("\x1b[5~"); // PageUp
    await t.until(/Back to bottom/, "the follow control after PageUp");
    t.type("\x1b[1;5F"); // Ctrl+End
    await t.until((x) => !/Back to bottom/.test(x), "back at the bottom");
    t.type("\x1bOR"); // F3
    t.type("pong");
    await t.until(/Find: pong/, "Find's footer");
    t.type("\x1b");
    await t.until((x) => !/Find: pong/.test(x), "Find closed");
    // Drag over the row that shows "PING 1", then let go: copy-on-select copies it.
    const y = t.screen().split("\n").findIndex((l) => l.includes("PING 1")) + 1; // SGR rows are 1-based
    assert.ok(y > 0, t.screen());
    t.type(`\x1b[<0;1;${y}M\x1b[<32;20;${y}M\x1b[<0;20;${y}m`);
    await t.until(() => t.raw().includes("\x1b]52;c;"), "the copy reaching the terminal (OSC 52 over SSH)");
    const b64 = /\x1b\]52;c;([A-Za-z0-9+/=]+)\x07/.exec(t.raw())?.[1];
    assert.match(Buffer.from(b64 ?? "", "base64").toString("utf8"), /PING 1/, "the copied text is the selected row");
    t.type("\x1b"); // the selection stays after a copy; Esc clears it (else Ctrl+C would copy it again)
    await settle(300);
    t.type("\x03");
    await settle(200);
    t.type("\x03");
    const exit = await t.exit;
    assert.equal(exit.exitCode, 0);
    await new Promise((r) => t.term.write("", r));
    assert.equal(t.term.buffer.active.type, "normal", "the shell's screen back");
    assert.equal(t.term.modes.mouseTrackingMode, "none", "mouse reporting off after quit");
  } finally {
    t?.kill();
    await mock.close();
    await removeWithRetry(w.root);
  }
});
