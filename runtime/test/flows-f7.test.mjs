// F7: cross-vendor review. `flows second-opinion on|off` is the user's (gated like the other
// flows write verbs, off by default); `second-opinion run` asks the other vendor's CLI read-only
// with secrets masked, labels its findings, and falls back (missing, not signed in, failed,
// timed out, over budget) without failing critique. No real CLI runs: stub executables on PATH.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ad-flows-f7-"));
process.env.HOME = ROOT;
process.env.USERPROFILE = ROOT;
for (const k of ["AD_ROOT", "AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "CLAUDE_CONFIG_DIR", "AD_TOOL_SHELL", "AD_WORKER", "AD_CODEX_BIN", "AD_CLAUDE_BIN"]) delete process.env[k];
after(() => fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const { flowsMain } = await import("../src/flows/cli.mjs");
const { main: serverMain } = await import("../src/flows/server.mjs");
const SO = await import("../src/flows/second-opinion.mjs");

const posix = process.platform !== "win32";
let n = 0;
function home({ on = false } = {}) {
  const h = path.join(ROOT, `h${++n}`);
  const root = path.join(h, ".agent-daemon");
  fs.mkdirSync(path.join(root, "flows"), { recursive: true });
  if (on) fs.writeFileSync(path.join(root, "flows", "config.json"), JSON.stringify({ secondOpinion: { value: "on", saved: "2026-12-06T00:00:00.000Z" } }));
  const bin = path.join(h, "bin");
  fs.mkdirSync(bin);
  const diff = path.join(h, "run.diff");
  // A diff that carries a secret: it must never reach the other CLI.
  fs.writeFileSync(diff, "diff --git a/x.js b/x.js\n+const key = \"ghp_" + "a".repeat(36) + "\";\n+if (a = b) go();\n");
  const lens = path.join(h, "lens.md");
  fs.writeFileSync(lens, "correctness: assignments in conditions\n");
  return { h, root, bin, diff, lens };
}

// A stub CLI: logs its argv, cwd and stdin, then behaves as STUB_MODE says.
function stub(H, name) {
  const log = path.join(H.h, `${name}.log`);
  fs.writeFileSync(
    path.join(H.bin, name),
    `#!/bin/sh
printf '%s\\n' "$@" > "${log}.argv"
pwd > "${log}.cwd"
cat > "${log}.stdin"
case "$STUB_MODE" in
  signin) echo "Error: not logged in. Please run login." >&2; exit 1 ;;
  fail) echo "boom" >&2; exit 2 ;;
  slow) sleep 5; echo late ;;
  *) printf 'high x.js:2 assignment in condition\\n\\033[31mred\\033[0m ghp_${"b".repeat(36)}\\n' ;;
esac
`,
    { mode: 0o755 },
  );
  return { argv: () => fs.readFileSync(`${log}.argv`, "utf8").trim().split("\n"), stdin: () => fs.readFileSync(`${log}.stdin`, "utf8"), cwd: () => fs.readFileSync(`${log}.cwd`, "utf8").trim(), ran: () => fs.existsSync(`${log}.argv`) };
}

const envFor = (H, extra = {}) => ({ PATH: `${H.bin}:/usr/bin:/bin`, HOME: H.h, ...extra });
const TOKEN = async () => ({ token: { test: true } });
async function cli(H, argv, o = {}) {
  const lines = [];
  const code = await flowsMain(argv, { out: (l) => lines.push(String(l)), env: {}, home: H.h, root: H.root, isTTY: () => true, now: new Date("2026-12-06T00:00:00Z"), cwd: H.h, isToken: (t) => Boolean(t?.test), token: TOKEN, ...o });
  return { code, lines, text: lines.join("\n") };
}
const run = (H, from, env, o = {}) => cli(H, ["second-opinion", "run", "--from", from, "--diff", H.diff, "--lens", H.lens], { env, ...o });

test("off by default; on|off is gated like the other flows write verbs; refused from the agent's shell", async () => {
  const H = home();
  assert.match((await cli(H, ["second-opinion"])).text, /^second-opinion: off \(not saved\)/);
  const agent = await cli(H, ["second-opinion", "on"], { env: { AD_TOOL_SHELL: "1" } });
  assert.equal(agent.code, 1);
  assert.match(agent.text, /changed by the user, in their own terminal\. Nothing changed/);
  const noTty = await cli(H, ["second-opinion", "on"], { isTTY: () => false });
  assert.equal(noTty.code, 1);
  const noToken = await cli(H, ["second-opinion", "on"], { token: async () => ({ refused: "not your own terminal" }) });
  assert.equal(noToken.code, 1);
  assert.equal(fs.existsSync(path.join(H.root, "flows", "config.json")), false);
  assert.equal((await cli(H, ["second-opinion", "maybe"])).code, 1);
  const on = await cli(H, ["second-opinion", "on"]);
  assert.equal(on.code, 0, on.text);
  assert.match((await cli(H, ["second-opinion"])).text, /^second-opinion: on \(saved 2026-12-06\)/);
  assert.equal((await cli(H, ["second-opinion", "off"])).code, 0);
  assert.match((await cli(H, ["second-opinion"])).text, /^second-opinion: off \(saved/);
});

test("run while off: asks nothing and says critique continues", { skip: !posix }, async () => {
  const H = home();
  const s = stub(H, "codex");
  const r = await run(H, "claude", envFor(H));
  assert.equal(r.code, 0);
  assert.match(r.text, /second opinion: skipped, it is off.*critique continues without it/);
  assert.equal(s.ran(), false);
});

test("from a Claude Code run: codex exec in a read-only sandbox, in an empty folder, secrets masked, findings labelled", { skip: !posix }, async () => {
  const H = home({ on: true });
  const s = stub(H, "codex");
  const r = await run(H, "claude", envFor(H));
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(s.argv(), ["exec", "--sandbox", "read-only", "--skip-git-repo-check", "--color", "never", "-"]);
  const sent = s.stdin();
  assert.match(sent, /if \(a = b\) go\(\);/);
  assert.match(sent, /assignments in conditions/);
  assert.doesNotMatch(sent, /ghp_a{36}/);
  assert.match(sent, /\[redacted:/);
  assert.notEqual(s.cwd(), H.h);
  assert.deepEqual(fs.existsSync(s.cwd()) ? fs.readdirSync(s.cwd()) : [], []);
  assert.match(r.lines[0], /^second opinion from Codex \(read-only; .*never apply them\):$/);
  assert.match(r.text, /secrets masked before sending: /);
  assert.ok(r.lines.includes("[Codex] high x.js:2 assignment in condition"));
  assert.doesNotMatch(r.text, /\u001b/);
  assert.doesNotMatch(r.text, /ghp_b{36}/);
});

test("from a Codex run: claude -p with every tool denied, no Edit, Write or Bash", { skip: !posix }, async () => {
  const H = home({ on: true });
  const s = stub(H, "claude");
  const r = await run(H, "codex", envFor(H));
  assert.equal(r.code, 0, r.text);
  const argv = s.argv();
  assert.equal(argv[0], "-p");
  assert.equal(argv.includes("--allowedTools"), false);
  for (const t of ["Bash", "Edit", "Write", "Read"]) assert.ok(argv[argv.indexOf("--disallowedTools") + 1].split(",").includes(t));
  assert.doesNotMatch(argv.join(" "), /dangerously|bypassPermissions|acceptEdits/);
  assert.ok(r.lines.some((l) => l.startsWith("[Claude Code] high x.js:2")));
});

test("fallbacks: missing, not signed in, failed, timed out, over budget, unknown host: exit 0, says why", { skip: !posix }, async () => {
  const H = home({ on: true });
  let r = await run(H, "claude", envFor(H));
  assert.equal(r.code, 0);
  assert.match(r.text, /skipped, Codex isn't installed.*critique continues without it/);
  stub(H, "codex");
  r = await run(H, "claude", envFor(H, { STUB_MODE: "signin" }));
  assert.match(r.text, /skipped, Codex isn't signed in/);
  r = await run(H, "claude", envFor(H, { STUB_MODE: "fail" }));
  assert.match(r.text, /skipped, Codex failed \(exit 2: boom\)/);
  const t0 = Date.now();
  r = await run(H, "claude", envFor(H, { STUB_MODE: "slow" }), { limits2: { ...SO.SECOND_OPINION_LIMITS, timeoutMs: 300 } });
  assert.equal(r.code, 0);
  assert.match(r.text, /skipped, Codex took longer than 1s/);
  assert.ok(Date.now() - t0 < 4000);
  r = await run(H, "claude", envFor(H), { limits2: { ...SO.SECOND_OPINION_LIMITS, diffBytes: 10 } });
  assert.match(r.text, /skipped, the diff file is \d+ bytes, over the 10-byte budget/);
  const key = path.join(H.h, "id_key");
  fs.writeFileSync(key, "-----BEGIN KEY-----\nabc\n");
  r = await cli(H, ["second-opinion", "run", "--from", "claude", "--diff", key], { env: envFor(H) });
  assert.match(r.text, /skipped, the diff file doesn't read as a diff/);
  const link = path.join(H.h, "link.diff");
  fs.symlinkSync(H.diff, link);
  r = await cli(H, ["second-opinion", "run", "--from", "claude", "--diff", link], { env: envFor(H) });
  assert.match(r.text, /skipped, the diff file isn't a file/);
  r = await run(H, "cursor", envFor(H));
  assert.match(r.text, /skipped, there is no second vendor set for a cursor run/);
  assert.equal((await cli(H, ["second-opinion", "run", "--from", "claude"])).code, 1);
});

test("the plugin's server hands `second-opinion run` to the memory package's launcher; none: skipped", async () => {
  const H = home({ on: true });
  let text = "";
  let code = await serverMain(["second-opinion", "run", "--from", "claude", "--diff", H.diff], { write: (s) => (text += s), env: { ...process.env, AD_ROOT: H.root } });
  assert.equal(code, 0);
  assert.match(text, /^second opinion: skipped, the memory package's launcher isn't installed\. critique continues without it\./);
  const launch = path.join(H.root, "memory", "launch");
  fs.mkdirSync(launch, { recursive: true });
  fs.writeFileSync(path.join(launch, "run.mjs"), "process.stdout.write(JSON.stringify(process.argv.slice(2)) + '\\n');\n");
  text = "";
  code = await serverMain(["second-opinion", "run", "--from", "claude", "--diff", H.diff], { write: (s) => (text += s), env: { ...process.env, AD_ROOT: H.root } });
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(text), ["flows", "second-opinion", "run", "--from", "claude", "--diff", H.diff]);
});

test("the critique preset names the second opinion on each host, never as a memory verb", async () => {
  const { loadSources } = await import("../src/flows/sources.mjs");
  const { renderClaude } = await import("../src/flows/render-claude.mjs");
  const { renderCodex } = await import("../src/flows/render-codex.mjs");
  const src = loadSources();
  const c = Object.entries(renderClaude(src)).find(([p]) => p.endsWith("critique/SKILL.md"))[1];
  assert.match(c, /`node "\$\{CLAUDE_PLUGIN_ROOT\}\/server\/flows\.mjs" second-opinion run --from claude --diff "<diff file>" --lens "<lens file>"`/);
  assert.match(c, /never apply them/);
  const x = Object.entries(renderCodex(src)).find(([p]) => p.endsWith("flow-critique/SKILL.md"))[1];
  assert.match(x, /`<flows-cli> second-opinion run --from codex --diff/);
});

test("flows status --allow carries one narrow rule for the second opinion: run meta files only", async () => {
  const { pasteBlock } = await import("../src/flows/paste-block.mjs");
  const { rules } = pasteBlock({ T: "/p/repo" });
  const so = rules.filter((r) => r.includes("second-opinion"));
  assert.equal(so.length, 1);
  assert.match(so[0], /^Bash\(node "\*\/server\/flows\.mjs" second-opinion run --from claude --diff "\/p\/repo\/\.claude\/worktrees\/flows-\*\/[^"]+\/\*" --lens "\/p\/repo\/\.claude\/worktrees\/flows-\*\/[^"]+\/\*"\)$/);
});
