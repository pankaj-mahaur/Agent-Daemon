// unreadTextVerdict decides what to do with a long or tangled command the shell parser did not read.
// It runs inside the hook, where a timeout lets the call run unchecked, so it must be linear in the
// text: a command that repeats a word (`env -a env -a ...`) once cost the square of its length
// (16 s at 9,000 repeats). These tests: the scan agrees with the plain regex form on short text
// (a differential fuzz), a 1 MB adversarial text for each rule is judged in under 200 ms, a
// budget answer is ask (never allow), and the decisions the self-protection tests rely on hold.

import { test } from "node:test";
import assert from "node:assert/strict";

const TB = await import("../src/hooks/tool-before.mjs");
const { unreadTextVerdict, unreadTextVerdictPlain, UNREAD_LIMITS } = TB;

// ---- the scan equals the plain regexes ------------------------------------------------------

const FRAGMENTS = [
  "ls", "echo", "cat", "rm", "-rf", "mv", "cp", "sed", "-i", "-n", "-e", "s/a/b/w", "s/a/b/e", "5w", "w out", "curl", "-o", "-O", "wget", "-P", "sort", "-o", "openssl", "-out", "gpg", "--output",
  "vim", "-es", "emacs", "--batch", "env", "-S", "--split-string", "env -S", "printf", "'\\x41'", "\\x41", "$(", ")", "`", "rev", "$'", "'", "\"", "\\", "~", "~/", "~/x*", "$HOME", "$HOME/", "${HOME}/",
  "$env:USERPROFILE", "/", "C:\\", "git", "checkout", "-C", "config", "npm", "run", "-x", "tar", "xf", "find", "-delete", "-exec", "systemctl", "--user", "settings.json", "settings", ".json",
  "settings.local.json", ".claude", ".codex", "hooks.json", "config.toml", ".mcp.json", ".git", ".git/hooks", "agent-", "agent-x", "{", "}", "{a,agent-b}", "agent-{x}", ".agent-daemon", "ad", "review",
  "AD_TOOL_SHELL", "run.mjs", "base64", "-d", "sh", "bash", "eval", "xargs", "awk", "make", "npx", "nohup", ">", ">>", "2>&1", ">/dev/null", "->", "|", ";", "&", "&&", "\n", " ", "  ", "\t", ".", ". ", "ln", "-s",
  "windows", "appdata", "crontab", ".bashrc", "/node", "/ad ", "python3", "node", "-c", "x.py", "a-b", "a.sh", "--in-place", "w", "e", "/g", "/w", "install", "teachonce", "agent-daemon-memory",
];
let seed = 0x9e3779b9;
const rnd = (n) => {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5; seed >>>= 0;
  return seed % n;
};
const sample = () => {
  const k = 1 + rnd(14);
  let t = "";
  for (let i = 0; i < k; i++) t += FRAGMENTS[rnd(FRAGMENTS.length)] + (rnd(4) === 0 ? "" : " ");
  return t.slice(0, 220);
};

test("the scan agrees with the plain regexes on short text (30,000 random commands)", () => {
  const differ = [];
  const seen = new Set();
  for (let i = 0; i < 30_000; i++) {
    const t = sample();
    const a = unreadTextVerdict(t);
    const b = unreadTextVerdictPlain(t);
    seen.add(b);
    if (a !== b && differ.length < 8) differ.push(`${JSON.stringify(t)}: scan ${a}, plain ${b}`);
  }
  assert.deepEqual(differ, []);
  assert.deepEqual([...seen].sort(), ["ask", "deny", null].sort(), "the fuzz reaches every verdict");
});

test("the scan agrees with the plain regexes on the commands the tests and docs name", () => {
  const cases = [
    "echo '{}' > $HOME/.claude/settings.json", "cat ~/.codex/config.toml", "ad review --accept-all", "ls | xargs rm", "sed -i s/a/b/ f", "sed 's/a/b/w out' f", "env -S 'sh -c x'", "echo $(echo x | rev)",
    "printf '\\x41' > f", "tar xf a.tar", "git -c x=y checkout -- f", "npm --silent run build", "rm -rf ~", "rm -rf ~/", "rm -rf /", "find . -delete", "ls ~/x*", "systemctl --user enable x",
    "echo hi", "ls -la 2>&1", "git status", "grep -rn foo .", "sort f", "openssl x509 -text -in f", "agent-x {a}", "cd ~",
  ];
  for (const t of cases) assert.equal(unreadTextVerdict(t), unreadTextVerdictPlain(t), t);
});

// ---- linear: a 1 MB adversarial text for each rule ------------------------------------------

const MB = 1024 * 1024;
const repeat = (unit, bytes = MB) => unit.repeat(Math.ceil(bytes / unit.length)).slice(0, bytes);
// One repeated unit for each regex with a span after a word, each word list and each light regex.
const ADVERSARIAL = [
  "env -a ", "sed ", "curl ", "wget ", "sort ", "openssl ", "gpg ", "vim ", "emacs ", "$(", "`", "$'", "printf ", "git -a ", "npm -x ", "tar ", "rm ", "find ", "systemctl ", "settings", "agent-", "~/", "{a", "cd ",
  "-C ", "  ", " ", "a", ";", "; ", "|", "\n", "'", "\"", "\\", ">", ". ", "sh ", "ad ", "/", "w ", "/g", "\\x", ".agent-", "$HOME", "$HOME/ ", "agent-{", "settingssettings", "sed -n 's/a/b/g' ", "env env env ",
];
test("a 1 MB adversarial text for each rule is judged in under 200 ms", () => {
  const slow = [];
  for (const unit of ADVERSARIAL) {
    const t = repeat(unit);
    // (The best of three: a loaded runner can stall one run; a quadratic rule is slow in all of them.)
    let ms = Infinity;
    let v;
    for (let k = 0; k < 3 && ms >= 200; k++) {
      const t0 = performance.now();
      v = unreadTextVerdict(t);
      ms = Math.min(ms, performance.now() - t0);
    }
    if (ms >= 200) slow.push(`${JSON.stringify(unit)}: ${ms.toFixed(0)} ms (${v})`);
  }
  assert.deepEqual(slow, []);
});

test("the report's line (AD_X=1; env -a env -a ...) is fast at 9,000 and at 100,000 repeats", () => {
  for (const n of [9_000, 100_000]) {
    let ms = Infinity;
    let v;
    for (let k = 0; k < 3 && ms >= 200; k++) {
      const t0 = performance.now();
      v = unreadTextVerdict(`AD_X=1; ${"env -a ".repeat(n)}`);
      ms = Math.min(ms, performance.now() - t0);
    }
    assert.ok(ms < 200, `${n}: ${ms.toFixed(0)} ms`);
    assert.equal(v, null);
  }
});

test("a write signal or a protected name past 1 MB of padding is still found, fast", () => {
  const pad = " ".repeat(MB);
  for (const [tail, want] of [["echo hi > f", "ask"], ["cat ~/.claude/settings.json", "deny"], ["ad review", "deny"], ["echo ZWNobw== | base64 -d | sh", "ask"], ["ls", null]]) {
    let ms = Infinity;
    for (let k = 0; k < 3 && ms >= 200; k++) {
      const t0 = performance.now();
      assert.equal(unreadTextVerdict(pad + tail), want, tail);
      ms = Math.min(ms, performance.now() - t0);
    }
    assert.ok(ms < 200, `${tail}: ${ms.toFixed(0)} ms`);
  }
  // after a long run of one rule's word, too: the rule must still see the tail of a later segment
  assert.equal(unreadTextVerdict("sed ".repeat(100_000) + "; sed -i s/a/b/ f"), "ask");
  assert.equal(unreadTextVerdict("agent-".repeat(100_000) + " agent-{x}"), "deny");
  assert.equal(unreadTextVerdict("rm ".repeat(100_000) + "; rm -rf ~"), "deny");
  assert.equal(unreadTextVerdict("env ".repeat(100_000) + " -S x"), "ask");
});

// ---- the budget answer is ask ---------------------------------------------------------------

test("past the size or time budget the answer is ask, not allow", () => {
  assert.equal(unreadTextVerdict(" ".repeat(2000), { maxChars: 1000 }), "ask", "over the size limit");
  assert.equal(unreadTextVerdict("echo hi", { maxChars: 1000 }), null, "under it");
  // a budget of 0 ms is spent before the first rule finishes
  assert.equal(unreadTextVerdict(`${"a ".repeat(50_000)}`, { budgetMs: -1 }), "ask", "over the time limit");
  assert.ok(UNREAD_LIMITS.maxChars >= MB && UNREAD_LIMITS.budgetMs <= 1000);
  assert.equal(unreadTextVerdict(" ".repeat(UNREAD_LIMITS.maxChars + 1)), "ask");
});
