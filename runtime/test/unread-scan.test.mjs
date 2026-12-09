// unreadTextVerdict decides what to do with a long or tangled command the shell parser did not read.
// It runs inside the hook, where a timeout lets the call run unchecked, so it must be linear in the
// text: a command that repeats a word (`env -a env -a ...`) once cost the square of its length
// (16 s at 9,000 repeats). These tests: the scan agrees with the plain regex form on short text
// (a differential fuzz), a 1 MB adversarial text for each rule is judged in under 200 ms, a
// budget answer is ask (never allow), and the decisions the self-protection tests rely on hold.

import { test } from "node:test";
import assert from "node:assert/strict";

const TB = await import("../src/hooks/tool-before.mjs");
const { unreadTextVerdict, unreadTextVerdictPlain, UNREAD_LIMITS, UNREAD_CHECKS, UNREAD_PARTS } = TB;

// ---- the scan equals the plain regexes ------------------------------------------------------

const FRAGMENTS = [
  "ls", "echo", "cat", "rm", "-rf", "mv", "cp", "sed", "-i", "-n", "-e", "s/a/b/w", "s/a/b/e", "5w", "w out", "curl", "-o", "-O", "wget", "-P", "sort", "-o", "openssl", "-out", "gpg", "--output",
  "vim", "-es", "emacs", "--batch", "env", "-S", "--split-string", "env -S", "printf", "'\\x41'", "\\x41", "$(", ")", "`", "rev", "$'", "'", "\"", "\\", "~", "~/", "~/x*", "$HOME", "$HOME/", "${HOME}/",
  "$env:USERPROFILE", "/", "C:\\", "git", "checkout", "-C", "config", "npm", "run", "-x", "tar", "xf", "find", "-delete", "-exec", "systemctl", "--user", "settings.json", "settings", ".json",
  "settings.local.json", ".claude", ".codex", "hooks.json", "config.toml", ".mcp.json", ".git", ".git/hooks", "agent-", "agent-x", "{", "}", "{a,agent-b}", "agent-{x}", ".agent-daemon", "ad", "review",
  "AD_TOOL_SHELL", "run.mjs", "base64", "-d", "sh", "bash", "eval", "xargs", "awk", "make", "npx", "nohup", ">", ">>", "2>&1", ">/dev/null", "->", "|", ";", "&", "&&", "\n", " ", "  ", "\t", ".", ". ", "ln", "-s",
  "windows", "appdata", "crontab", ".bashrc", "/node", "/ad ", "python3", "node", "-c", "x.py", "a-b", "a.sh", "--in-place", "w", "e", "/g", "/w", "install", "teachonce", "agent-daemon-memory",
  "\r\n", "\n\n", "printf -v", "-x.git", "-/npm", "yarn", "bun", "pnpm", "-c x", "--no-pager", "pull", "reset", "dlx", "x", "\u00a0", "$(rev)", "view", "-Es", "gpg2", "7z",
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
  for (let i = 0; i < k; i++) {
    t += FRAGMENTS[rnd(FRAGMENTS.length)] + (rnd(4) === 0 ? "" : " ");
    // (A filler: the plain regexes' distances are 256, 64 and 200 characters, so cross them either way.)
    if (rnd(9) === 0) t += "q".repeat([5, 60, 62, 63, 64, 65, 66, 150, 198, 199, 200, 201, 202, 250, 254, 255, 256, 257, 258, 300][rnd(20)]);
  }
  return t;
};

test("the scan agrees with the plain regexes on random commands, fillers across the distance limits included (30,000)", () => {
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
  assert.ok(UNREAD_LIMITS.maxChars >= MB && UNREAD_LIMITS.budgetMs >= 1000 && UNREAD_LIMITS.budgetMs <= 3000);
  assert.equal(unreadTextVerdict(" ".repeat(UNREAD_LIMITS.maxChars + 1)), "ask");
});

test("the scan agrees with the plain regexes at the edges of each distance (rm/find 256, systemctl 64, printf 200), with a newline in the way, and with printf's own prefix", () => {
  const q = (n) => "q".repeat(n);
  const cases = [];
  for (const gap of [0, 1, 254, 255, 256, 257, 258, 300]) {
    cases.push(`rm${q(gap)} ~ x`, `rm ${q(gap)} / x`, `rm${q(gap)}\n ~`, `find ${q(gap)} -delete`, `find${q(gap)} -exec x`, `rm a;${q(gap)} ~`, `rm ${q(gap)};  /`);
  }
  for (const gap of [0, 1, 62, 63, 64, 65, 66, 100]) cases.push(`systemctl ${q(gap)}--user`, `systemctl${q(gap)}\n--user`, `systemctl ${q(gap)}; --user`);
  for (const gap of [0, 1, 198, 199, 200, 201, 202, 300]) {
    cases.push(`printf ${q(gap)}\\x41`, `printf '${q(gap)}\\x41`, `printf -v ${q(gap)}\\x41`, `printf ${q(gap)}\n\\x41`, `printf ${q(gap)};\\x41`, `printf -v\n${q(gap)}\\x41`);
  }
  cases.push("printf -v\n\\x41", "printf printf\n\n $HOME/\\x41", "printf\n\\x41", "printf -printf \\x41", "printf '\n\\x41", "printf -v x\n\n  \\x41", "echo\nprintf  \\u00e9", "printf | printf \\x41");
  const differ = cases.filter((t) => unreadTextVerdict(t) !== unreadTextVerdictPlain(t)).map((t) => JSON.stringify(t.slice(0, 60)));
  assert.deepEqual(differ, []);
  // and the distances really do count: just inside is a hit, just outside is not
  assert.equal(unreadTextVerdict(`rm ${q(255)} ~ x`), "deny", "256 characters between the verb and the target");
  assert.equal(unreadTextVerdict(`rm ${q(256)} ~ x`), unreadTextVerdictPlain(`rm ${q(256)} ~ x`), "257");
  assert.equal(unreadTextVerdictPlain(`rm ${q(256)} ~ x`), "ask", "(one past the distance: no deny, but rm is a run word: ask)");
  assert.equal(unreadTextVerdict(`systemctl ${q(63)}--user`), "deny");
  assert.equal(unreadTextVerdict(`systemctl ${q(65)}--user`), unreadTextVerdictPlain(`systemctl ${q(65)}--user`));
  assert.equal(unreadTextVerdict("printf -v\n\\x41"), "ask");
  assert.equal(unreadTextVerdict("printf printf\n\n $HOME/\\x41"), "ask");
});

test("git and the package managers: an option chain whose tokens repeat the word is walked once", () => {
  const MBn = 1024 * 1024;
  const chain = (head, tok) => head + repeat(tok, MBn);
  for (const [text, want] of [
    [chain("npm ", "-/npm "), null],
    [chain("yarn ", "-/yarn "), null],
    [chain("pnpm ", "-/pnpm "), null],
    [chain("bun ", "-/bun "), "ask"], // (bun is a run word on its own)
    [chain("git ", "-x.git "), null],
    [chain("git ", "-a "), null],
    [chain("git ", "-/.git "), "deny"], // (.git is a protected name)
    [repeat(".git -a "), "deny"],
    [chain("git ", "-x.git ") + " checkout f", "ask"],
    [chain("npm ", "-/npm ") + " run x", "ask"],
    [`git foo ${chain("git ", "-x.git ")} reset`, "ask"],
    [`${repeat("git foo ", 200_000)} git -f checkout f`, "ask"],
  ]) {
    let ms = Infinity;
    let got;
    for (let k = 0; k < 3 && ms >= 200; k++) {
      const t0 = performance.now();
      got = unreadTextVerdict(text);
      ms = Math.min(ms, performance.now() - t0);
    }
    assert.equal(got, want, text.slice(0, 40));
    assert.ok(ms < 200, `${JSON.stringify(text.slice(0, 24))}: ${ms.toFixed(0)} ms`);
  }
  // the same decisions on short text
  for (const t of ["git -c x checkout f", "git -x.git -x.git checkout", "npm -/npm run x", "npm --silent run build", "yarn dlx x", "git status", "git - checkout", "npm -a;b run x"]) assert.equal(unreadTextVerdict(t), unreadTextVerdictPlain(t), t);
});

// ---- every whole-text check, on hostile repeats ---------------------------------------------

const WORDS = ["sed", "git", "npm", "env", "printf", "rm", "find", "systemctl", "settings", "agent-", "tar", "curl", "vim", "cd", "reg", "sort", "gpg", "emacs", "openssl", "wget", "ad", "run", "x", "w", "rev"];
const hostile = () => {
  const units = new Set(["`a", "$'a", "$(", "{a", "~/", "$HOME", ";  cd  ", "-C  =", "\\x", "\n", "  ", " ", "a", "-", "- ", "-- ", ".", "/", "'", "\"", "\\", ">", ". ", "; ", "| ", "\r\n"]);
  for (const w of WORDS) {
    for (const u of [`${w} `, `-/${w} `, `-x.${w} `, `${w}-`, `${w}.`, `${w}\n`, `${w};`, `${w}  \n  `, `${w} -a `, `${w} -x.${w} `, `${w}\\ `]) units.add(u);
  }
  return [...units];
};
const AUDIT_BYTES = 256 * 1024;
test("every check the scan runs is linear: each, on 256 KB of each hostile repeat (word, word inside an option token, separators, quotes), under 100 ms", () => {
  const slow = [];
  const checks = [...UNREAD_CHECKS];
  // each whole-text regex part on its own too (an alternation hides which part is slow)
  for (const [group, parts] of Object.entries(UNREAD_PARTS)) parts.forEach((src, i) => checks.push([`${group}-part-${i}`, (t) => new RegExp(src, "im").test(t)]));
  for (const unit of hostile()) {
    const text = repeat(unit, AUDIT_BYTES);
    for (const [name, run] of checks) {
      let ms = Infinity;
      for (let k = 0; k < 2 && ms >= 100; k++) {
        const t0 = performance.now();
        run(text);
        ms = Math.min(ms, performance.now() - t0);
      }
      if (ms >= 100) slow.push(`${name} on ${JSON.stringify(unit)}: ${ms.toFixed(0)} ms`);
    }
  }
  assert.deepEqual(slow, []);
});

// ---- over the budget: ask, or deny for a protected name at either end -----------------------

test("past the budget the answer is ask, but a protected name in the first or last 64 KB is still a deny", () => {
  const big = { maxChars: 100_000 };
  const pad = "echo hi ".repeat(20_000);
  assert.equal(unreadTextVerdict(pad, big), "ask");
  assert.equal(unreadTextVerdict(`cat ~/.claude/settings.json; ${pad}`, big), "deny", "at the start");
  assert.equal(unreadTextVerdict(`${pad}; ad review --accept-all`, big), "deny", "at the end");
  assert.equal(unreadTextVerdict(`${pad}; rm -rf ~/ `, big), "deny", "a state rule at the end");
  assert.equal(unreadTextVerdict(`${pad}${".".repeat(70_000)}${pad}`, big), "ask", "names nowhere near an end are not found: ask");
  // a time overrun is the same
  assert.equal(unreadTextVerdict(`${pad}; cat ~/.codex/config.toml`, { budgetMs: -1 }), "deny");
  assert.equal(unreadTextVerdict(`${pad}; echo hi`, { budgetMs: -1 }), "ask");
});

test("a throw anywhere in the check answers ask", () => {
  const evil = { toString() { throw new Error("boom"); } };
  assert.equal(unreadTextVerdict(evil), "ask");
  assert.equal(unreadTextVerdict({ toString: () => "echo hi" }), null);
});

test("a benign 3 MB text is judged within the budget, not asked about for being long", () => {
  const t0 = performance.now();
  const v = unreadTextVerdict("echo hello world ".repeat(Math.ceil((3 * 1024 * 1024) / 17)), { budgetMs: 20_000 });
  assert.equal(v, null);
  assert.ok(performance.now() - t0 < UNREAD_LIMITS.budgetMs, `${(performance.now() - t0).toFixed(0)} ms against a ${UNREAD_LIMITS.budgetMs} ms budget`);
  assert.ok(UNREAD_LIMITS.budgetMs >= 1000 && UNREAD_LIMITS.budgetMs <= 3000);
});
