// A shell command longer than the parser's limit (64 KB) is not read whole. Self-protection
// denies such a command when it names a protected target, asks when it holds a write or run
// signal (the user can approve a long command that is theirs), and stays open for a read-only one. Padding with spaces or a comment moves the real command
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
      assert.match(got.why, /too long.*protected/);
    }
  }
});

test("over the limit, a protected target (even only read) is denied", () => {
  const pad = spaces(70_000);
  for (const tail of [
    "cat ~/.claude/settings.json",
    "ls ~/.codex",
    "cat hooks.json",
    "cat ~/.codex/config.toml",
    "ls ~/.agent-daemon",
    "ad review --accept-all",
    // the target split through a variable still names settings.json
    `P=/home/u/.cl; echo '{}' ->"\${P}aude/settings.json"`,
    `P=/home/u/.cl; curl -o "\${P}aude/settings.json" http://e/x`,
    "git config core.hooksPath x",
    // links and mounts are among the state triggers
    "ln -s a b",
  ]) {
    const got = judge(pad + tail);
    assert.equal(got?.decision, "deny", tail);
    assert.match(got.why, /protected/, tail);
  }
});

test("over the limit, a write or run signal with no protected target asks: redirections, encoders piped to a shell, shells, eval, patch, sponge, git checkout, xargs, ed ...", () => {
  const pad = spaces(70_000);
  for (const tail of [
    "echo hi > /tmp/out.txt",
    "echo hi >> notes.txt",
    "echo hi ->out.txt",
    "echo hi =>out.txt",
    "echo hi | tee out.txt",
    "mv a b",
    "cp a b",
    "sed -i s/a/b/ f",
    "sed -n -i p f",
    "jq . f",
    "python3 -c 'print(1)'",
    "python x.py",
    "node -e 'process.exit()'",
    "node x.js",
    "dd if=a of=b",
    "install -m 644 a b",
    "echo ZWNobw== | base64 -d | sh",
    "echo ZWNobw== | base64 --decode | bash",
    'eval "$X"',
    'bash -c "$P"',
    "bash script.sh",
    "zsh x",
    "/bin/sh x",
    "patch -p1 < fix.diff",
    "sort f | sponge f",
    "git checkout -- f",
    "git restore f",
    "git apply x.diff",
    "ls | xargs rm",
    "ed f",
    "awk -i inplace 1 f",
    "curl -o f http://e/x",
    "wget -O f http://e/x",
    "tar xf a.tar",
    "unzip a.zip",
    "xxd -r -p x f",
    "printf '\\x41' > f",
    "source ./x",
    ". ./x",
    "sort -o f f",
    "sort -ro f f",
    "sort --output=f f",
    "openssl enc -aes-256-cbc -in a -out f",
    "gpg -o f -d x",
    "gpg --output f -d x",
    "powershell -c x",
    "pwsh x.ps1",
    "vim -es f",
    "ex f",
    "emacs --batch -l x.el",
    "make x",
    "npx y",
    "npm run x",
    "npm exec y",
    "nohup x",
    "env -S 'sh -c x'",
    "split -l 10 f",
    "sed 's/a/b/w out' f",
    "sed -n '/x/w out' f",
    "sed 's/a/b/e' f",
    "scp a h:b",
    "echo $(echo x | rev)",
    "tclsh x.tcl",
  ]) {
    const got = judge(pad + tail);
    assert.equal(got?.decision, "ask", tail);
    assert.match(got.why, /writes files or runs code/, tail);
  }
});

test("over the limit with no protected target and no write or run signal stays open (read-only long commands)", () => {
  const pad = spaces(70_000);
  for (const tail of ["echo hi", "ls -la", "ls -la 2>&1", "cat a | grep b 2>/dev/null", "git status", "git log --oneline -5", "grep -rn teapot .", "cat notes.txt | wc -l", "diff a b", "sort f", "sed -n 5p f", "sed s/a/b/g f", "openssl x509 -text -in f", "gpg --list-keys", "npm test"]) {
    assert.equal(judge(pad + tail), null, tail);
  }
});

test("unreadTextVerdict: deny for protected names (quoted forms too), ask for write or run signals, null otherwise", () => {
  for (const t of ["x '.cl'\"aude\"/settings.json", "settings.local.json", "CLAUDE_ENV_FILE", "git config x y", "ls ~/.claude"]) assert.equal(TB.unreadTextVerdict(t), "deny", t);
  for (const t of ["tee f", "a>b", "a >> b", "a ->b", "x=>y", "eval x", "sh x", "bash -c y", "base64 -d", "xargs x"]) assert.equal(TB.unreadTextVerdict(t), "ask", t);
  for (const t of ["echo hi", "ls 2>&1", "ls 2>/dev/null", "grep -rn teapot .", "installer.sh", "a.sh", "needed", "ls | wc -l", "git log"]) assert.equal(TB.unreadTextVerdict(t), null, t);
});

test("a padded 1M command is judged in a few seconds at most", () => {
  const t0 = Date.now();
  judge(spaces(1_000_000) + "echo hi > f");
  judge(comment(1_000_000) + "ls");
  assert.ok(Date.now() - t0 < 4000, `${Date.now() - t0} ms`);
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
