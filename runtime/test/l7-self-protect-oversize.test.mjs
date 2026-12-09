// A shell command longer than the parser's limit (64 KB) is not read whole. Self-protection
// denies such a command when it names a protected target or holds a write signal, and stays
// open for a long one with neither. Padding with spaces or a comment moves the real command
// past the limit: that must not switch the check off, here or through the dispatcher.
// Temp HOME only; the real ~/.claude, ~/.codex and ~/.agent-daemon are never touched.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ad-oversize-")));
process.env.HOME = TMP;
process.env.USERPROFILE = TMP;
for (const k of ["AD_ROOT", "AD_MEMORY_DB", "CLAUDE_PROJECT_DIR", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "AD_TOOL_SHELL", "AD_HOOK_HOST"]) delete process.env[k];
fs.mkdirSync(path.join(TMP, ".claude"), { recursive: true });
fs.mkdirSync(path.join(TMP, "proj"), { recursive: true });
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }));

const SP = await import("../src/hooks/self-protect.mjs");
const TB = await import("../src/hooks/tool-before.mjs");
const HOOK = fileURLToPath(new URL("../bin/hook.mjs", import.meta.url));

const WRITE = "echo '{}' > $HOME/.claude/settings.json";
const spaces = (n) => " ".repeat(n);
const comment = (n) => `# ${"a".repeat(n)}\n`;
const judge = (command) => SP.selfProtect({ tool_name: "Bash", tool_input: { command }, cwd: path.join(TMP, "proj"), session_id: "s" }, { host: "claude", home: TMP, env: {}, folders: [] });

test("under the limit the write to a host's settings is asked about, at any padding", () => {
  for (const pad of [0, 1000, 60_000]) {
    for (const [name, make] of [["spaces", spaces], ["comment", comment]]) {
      const got = judge(make(pad) + WRITE);
      assert.equal(got?.decision, "ask", `${name} ${pad}`);
      assert.equal(got?.class, "d", `${name} ${pad}`);
    }
  }
});

test("over the limit (70k, 1M) the same write is denied, padded with spaces or a comment", () => {
  for (const pad of [70_000, 1_000_000]) {
    for (const [name, make] of [["spaces", spaces], ["comment", comment]]) {
      const got = judge(make(pad) + WRITE);
      assert.equal(got?.decision, "deny", `${name} ${pad}`);
      assert.equal(got?.class, "a", `${name} ${pad}`);
      assert.match(got.why, /too long/);
    }
  }
});

test("over the limit, a protected target alone (a read of it) denies; so does any write signal", () => {
  const pad = spaces(70_000);
  for (const tail of [
    "cat ~/.claude/settings.json",
    "ls ~/.codex",
    "cat hooks.json",
    "cat ~/.codex/config.toml",
    "ls ~/.agent-daemon",
    "ad review --accept-all",
    "echo hi > /tmp/out.txt",
    "echo hi >> notes.txt",
    "echo hi | tee out.txt",
    "mv a b",
    "cp a b",
    "ln -s a b",
    "sed -i s/a/b/ f",
    "sed -n -i p f",
    "jq . f",
    "python3 -c 'print(1)'",
    "python x.py",
    "node -e 'process.exit()'",
    "node --eval 1",
    "dd if=a of=b",
    "install -m 644 a b",
  ]) {
    const got = judge(pad + tail);
    assert.equal(got?.decision, "deny", tail);
  }
});

test("over the limit with no protected target and no write signal stays open", () => {
  const pad = spaces(70_000);
  for (const tail of ["echo hi", "ls -la", "ls -la 2>&1", "cat a | grep b 2>/dev/null", "git status", "npm test"]) {
    assert.equal(judge(pad + tail), null, tail);
  }
});

test("unreadTextDenied: the protected targets and write operators, the quoted forms too", () => {
  for (const t of ["x '.cl'\"aude\"/settings.json", "tee f", "a>b", "a >> b", "settings.local.json", "CLAUDE_ENV_FILE", "git config x y"]) assert.equal(TB.unreadTextDenied(t), true, t);
  for (const t of ["echo hi", "ls 2>&1", "ls 2>/dev/null", "a -> b", "x=>y", "grep -rn teapot .", "installer.sh"]) assert.equal(TB.unreadTextDenied(t), false, t);
});

function hook(command) {
  const input = JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: path.join(TMP, "proj"), session_id: "s" });
  const env = { ...process.env, HOME: TMP, USERPROFILE: TMP, AGENT_DAEMON_DISABLE_SWEEP: "1" };
  const p = spawnSync(process.execPath, [HOOK, "tool.before"], { input, env, encoding: "utf8", timeout: 60_000, cwd: TMP });
  assert.equal(p.status, 0, `${p.stderr}`);
  return { out: p.stdout, err: p.stderr };
}

test("through bin/hook.mjs: the 70k-padded write to the settings is denied", () => {
  const { out } = hook(spaces(70_000) + WRITE);
  const o = JSON.parse(out);
  assert.equal(o.hookSpecificOutput.permissionDecision, "deny", out);
  assert.equal(fs.existsSync(path.join(TMP, ".claude", "settings.json")), false, "the file was not written (the hook only decides)");
});

test("through bin/hook.mjs: a long harmless command is let through (no output)", () => {
  const { out } = hook(spaces(70_000) + "echo hi");
  assert.equal(out.trim(), "");
});
