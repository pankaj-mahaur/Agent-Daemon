// F1c, the flows CLI (plugin-skills-workflows 05 §F1c, 03 §9, 02 §CLI): status, profile
// [set], caps [set], helpers, context. Done-when: `status` runs no git write and prints
// clean-up commands only; the set verbs are refused without the gate (F1s); saved settings
// appear in `context` with dates. Everything runs in temp folders: no real home or ad root.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { flowsMain, readConfig, configPath, PROFILES } from "../src/flows/cli.mjs";
import { gitRunner, READ_ONLY_GIT } from "../src/flows/context.mjs";
import { flowsHits } from "../scripts/release-flows-check.mjs";

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ad-flows-cli-")));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }));
let n = 0;
const fresh = () => {
  const dir = path.join(TMP, `t${++n}`);
  const home = path.join(dir, "home");
  const root = path.join(home, ".agent-daemon");
  fs.mkdirSync(root, { recursive: true });
  return { dir, home, root, env: { HOME: home, USERPROFILE: home, AD_ROOT: root, PATH: process.env.PATH } };
};
const NOW = new Date("2026-11-28T10:00:00Z");
const TOKEN = async () => ({ token: { test: true } });
const isTok = (t) => Boolean(t?.test);
/** Run the CLI in-process; → { code, out }. */
async function run(argv, t, o = {}) {
  const lines = [];
  const code = await flowsMain(argv, { out: (l) => lines.push(String(l)), env: t.env, home: t.home, root: t.root, isTTY: () => true, now: NOW, cwd: o.project ?? t.dir, isToken: isTok, ...o });
  return { code, out: lines.join("\n") };
}
const gitBin = (args, cwd) => spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(TMP, "no-global-gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@invalid" } });
function repo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  gitBin(["init", "-q", "-b", "main", "--template="], dir);
  fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
  gitBin(["add", "a.txt"], dir);
  gitBin(["commit", "-q", "-m", "a"], dir);
  return gitBin(["rev-parse", "HEAD"], dir).stdout.trim();
}
/** Every byte under a folder, hashed (the .git folder before and after a read). */
function treeHash(dir) {
  const h = crypto.createHash("sha256");
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      h.update(p);
      if (e.isDirectory()) walk(p);
      else h.update(fs.readFileSync(p));
    }
  };
  walk(dir);
  return h.digest("hex");
}

test("profile and caps read the saved values; nothing saved reads as the defaults", async () => {
  const t = fresh();
  assert.match((await run(["profile"], t)).out, /profile: default \(not saved\)/);
  assert.match((await run(["caps"], t)).out, /caps: wave=3 \(not saved\)/);
  assert.equal(fs.existsSync(configPath(t.root)), false, "a read writes nothing");
  assert.deepEqual(PROFILES, ["default", "quality", "budget", "inherit"]);
});

test("set verbs with the gate: saved with the date, other keys kept, shown in context", async () => {
  const t = fresh();
  fs.mkdirSync(path.join(t.root, "flows"));
  fs.writeFileSync(configPath(t.root), JSON.stringify({ checks: { items: ["npm test"], saved: "2026-11-01T00:00:00Z" } }));
  let r = await run(["profile", "set", "quality"], t, { token: TOKEN });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /profile: quality \(saved 2026-11-28\)/);
  r = await run(["caps", "set", "wave", "2"], t, { token: TOKEN });
  assert.equal(r.code, 0, r.out);
  const c = readConfig(t.root).value;
  assert.deepEqual(c.profile, { value: "quality", saved: NOW.toISOString() });
  assert.deepEqual(c.caps, { wave: 2, saved: NOW.toISOString() });
  assert.deepEqual(c.checks, { items: ["npm test"], saved: "2026-11-01T00:00:00Z" }, "other keys kept");
  // the other spellings of caps set
  assert.equal((await run(["caps", "set", "--wave", "1"], t, { token: TOKEN })).code, 0);
  assert.equal(readConfig(t.root).value.caps.wave, 1);
  assert.equal((await run(["caps", "set", "3"], t, { token: TOKEN })).code, 0);
  // context shows them with dates (F1a's grammar)
  const ctx = (await run(["context", "--project", t.dir], t)).out;
  assert.match(ctx, /^profile: quality saved=2026-11-28$/m);
  assert.match(ctx, /^caps: wave=3 saved=2026-11-28$/m);
  assert.match(ctx, /^checks: count=1 sha=[0-9a-f]{12} saved=2026-11-01$/m);
});

test("set verbs refuse bad values and an unreadable config, and change nothing", async () => {
  const t = fresh();
  for (const argv of [["profile", "set", "fast"], ["profile", "set"], ["caps", "set", "wave", "4"], ["caps", "set", "0"], ["caps", "set", "wave", "two"], ["caps", "set"], ["profile", "set", "quality", "extra"]]) {
    const r = await run(argv, t, { token: TOKEN });
    assert.equal(r.code, 1, argv.join(" "));
  }
  assert.equal(fs.existsSync(configPath(t.root)), false);
  fs.mkdirSync(path.join(t.root, "flows"));
  fs.writeFileSync(configPath(t.root), "{not json");
  const r = await run(["profile", "set", "quality"], t, { token: TOKEN });
  assert.equal(r.code, 1);
  assert.match(r.out, /can't be read/);
  assert.equal(fs.readFileSync(configPath(t.root), "utf8"), "{not json", "left as it was");
});

test("F1s gate: every set verb is refused from the agent's shell, with or without the marker", async () => {
  const VERBS = [["profile", "set", "quality"], ["caps", "set", "wave", "2"]];
  for (const argv of VERBS) {
    // the marker
    let t = fresh();
    let r = await run(argv, t, { env: { ...t.env, AD_TOOL_SHELL: "1" } });
    assert.equal(r.code, 1, `${argv.join(" ")} marker`);
    assert.match(r.out, /own terminal\. Nothing changed\./);
    assert.doesNotMatch(r.out, /npx|agent-daemon-memory flows/, "names no command to the agent");
    assert.equal(fs.existsSync(configPath(t.root)), false);
    // no marker, no terminal (a pipe)
    t = fresh();
    r = await run(argv, t, { isTTY: () => false });
    assert.equal(r.code, 1, `${argv.join(" ")} no tty`);
    assert.equal(fs.existsSync(configPath(t.root)), false);
    // no marker, a terminal, but an agent above it: the real review token refuses
    t = fresh();
    r = await run(argv, t, { isToken: undefined, ancestry: () => ({ verdict: "agent", agent: "claude" }), ask: async () => "" });
    assert.equal(r.code, 1, `${argv.join(" ")} agent above`);
    assert.match(r.out, /nothing changed: this needs your own terminal/);
    assert.equal(fs.existsSync(configPath(t.root)), false);
    // no marker, an editor's terminal, a wrong dialog code: refused
    t = fresh();
    r = await run(argv, t, { isToken: undefined, ancestry: () => ({ verdict: "unknown" }), dialog: async () => ({ ok: false, text: "wrong code" }) });
    assert.equal(r.code, 1, `${argv.join(" ")} wrong code`);
    assert.equal(fs.existsSync(configPath(t.root)), false);
    // the user's own terminal: the real review token is issued and the write lands
    t = fresh();
    r = await run(argv, t, { isToken: undefined, ancestry: () => ({ verdict: "terminal" }) });
    assert.equal(r.code, 0, `${argv.join(" ")} own terminal: ${r.out}`);
    assert.ok(fs.existsSync(configPath(t.root)));
  }
});

test("helpers: at most 3 suggestions from the fixed list, never an install", async () => {
  const t = fresh();
  const r = await run(["helpers"], t, { which: () => false });
  assert.equal(r.code, 0);
  const lines = r.out.split("\n").filter((l) => /^ {2}- /.test(l));
  assert.ok(lines.length >= 1 && lines.length <= 3, r.out);
  for (const l of lines) assert.match(l, /gh|Playwright|Context7|Serena|Chrome DevTools/);
  assert.match(r.out, /installs nothing/);
  // all present: nothing to suggest
  const all = await run(["helpers"], t, { which: () => true, mcpNames: () => ["context7", "serena", "chrome-devtools"] });
  assert.match(all.out, /nothing to suggest/);
});

test("status: read-only git, the .git folder byte-identical, clean-up commands printed only", async () => {
  const t = fresh();
  const T = path.join(t.dir, "proj");
  const sha = repo(T);
  // a leftover run worktree and kept undo points, as F1b would leave them
  const W = path.join(T, ".claude", "worktrees", "flows-r1");
  gitBin(["worktree", "add", "-q", "--detach", W, sha], T);
  for (const name of ["base", "end-1", "pre-apply-1", "applied-1"]) gitBin(["update-ref", "--create-reflog", `refs/flows/r1/${name}`, sha, ""], T);
  // the run's state under the ad root (F1b's format, read defensively)
  fs.mkdirSync(path.join(t.root, "flows", "runs", "repo1"), { recursive: true });
  fs.writeFileSync(path.join(t.root, "flows", "runs", "repo1", "r1.json"), JSON.stringify({ runId: "r1", state: "applied", updated: "2026-11-01T00:00:00Z" }));
  const before = treeHash(path.join(T, ".git"));
  const calls = [];
  const real = gitRunner(T, { env: t.env });
  const git = (args) => {
    calls.push(args[0]);
    return real(args);
  };
  const old = new Date(Date.now() + 20 * 86400e3); // 20 days after the refs: past the 14-day reminder
  const r = await run(["status"], t, { project: T, git, now: old });
  assert.equal(r.code, 0, r.out);
  assert.equal(treeHash(path.join(T, ".git")), before, "status changed nothing under .git");
  assert.ok(calls.length >= 1 && calls.every((c) => READ_ONLY_GIT.includes(c)), calls.join(","));
  assert.match(r.out, /r1 applied/);
  assert.match(r.out, /run these yourself/i);
  // the worktree removal and the non-undo refs are offered; pre-apply and applied refs aren't deleted by the 14-day line
  const cmdLines = r.out.split("\n").filter((l) => /^\s+git -C /.test(l));
  assert.ok(cmdLines.some((l) => l.includes("worktree remove --force") && l.includes("flows-r1")), r.out);
  assert.ok(cmdLines.some((l) => /update-ref -d refs\/flows\/r1\/base$/.test(l)), r.out);
  assert.ok(cmdLines.some((l) => /update-ref -d refs\/flows\/r1\/end-1$/.test(l)), r.out);
  assert.ok(!cmdLines.some((l) => /pre-apply-1|applied-1/.test(l)), r.out);
  // the worktree is still there; the refs too
  assert.ok(fs.existsSync(W));
  assert.equal(gitBin(["rev-parse", "refs/flows/r1/base"], T).stdout.trim(), sha);
});

test("status: settings with dates, setup gaps, a deny rule covering node, no git", async () => {
  const t = fresh();
  fs.mkdirSync(path.join(t.root, "flows"));
  fs.writeFileSync(configPath(t.root), JSON.stringify({ profile: { value: "budget", saved: "2026-11-20T00:00:00Z" }, bindings: { items: { test: "npm test" }, saved: "2026-11-21" } }));
  fs.mkdirSync(path.join(t.home, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(t.home, ".claude", "settings.json"), JSON.stringify({ permissions: { deny: ["Bash(node:*)"] } }));
  const r = await run(["status"], t, { git: () => ({ status: 128, out: Buffer.alloc(0) }) });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /profile: budget \(saved 2026-11-20\)/);
  assert.match(r.out, /bindings: 1 saved \(2026-11-21\)/);
  assert.match(r.out, /deny rule covers node/);
  assert.match(r.out, /not a git repository|no git/);
});

test("status never prints a path or ref with shell characters as a command", async () => {
  const t = fresh();
  const T = path.join(t.dir, "we$ird`p");
  const sha = repo(T);
  gitBin(["update-ref", "--create-reflog", "refs/flows/r2/base", sha, ""], T);
  const r = await run(["status"], t, { project: T, git: gitRunner(T, { env: t.env }), now: new Date(Date.now() + 30 * 86400e3) });
  assert.equal(r.code, 0, r.out);
  for (const l of r.out.split("\n").filter((x) => /^\s+git -C /.test(x))) assert.doesNotMatch(l, /[$`]/, l);
  assert.match(r.out, /by hand/);
});

test("usage: unknown verbs and options exit 1; F1-full verbs say so", async () => {
  const t = fresh();
  assert.equal((await run(["frob"], t)).code, 1);
  assert.equal((await run(["status", "--bogus"], t)).code, 1);
  const r = await run(["checks", "set", "npm test"], t, { token: TOKEN });
  assert.equal(r.code, 1);
  assert.match(r.out, /not in this preview/);
  assert.equal((await run(["--help"], t)).code, 0);
});

test("the package CLI routes `flows` (held branch only), and the release check flags it", async () => {
  const src = fs.readFileSync(path.join(RUNTIME, "src/memory-install/cli.mjs"), "utf8");
  assert.ok(flowsHits("cli.mjs", src).some((h) => h.why === "a flows CLI verb"), "the release check sees the verb");
  // the memory package's closure on this branch pulls the flows CLI in, so the release check's path rule fires too
  const { closure } = await import("../scripts/build-memory-package.mjs");
  const c = closure();
  assert.deepEqual(c.problems, []);
  const files = c.files;
  assert.ok(files.some((f) => /src\/flows\/cli\.mjs$/.test(f)), "closure includes the flows CLI");
  assert.ok(files.filter((f) => /src\/flows\//.test(f)).some((f) => flowsHits(f, "").length), "path rule");
});

test("the package bin: `flows profile set` from a pipe is refused end to end", () => {
  const t = fresh();
  const r = spawnSync(process.execPath, [path.join(RUNTIME, "src/memory-install/cli.mjs"), "flows", "profile", "set", "quality"], { env: { ...t.env, AD_SQLITE_DRIVER: "node:sqlite" }, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /Nothing changed/);
  assert.equal(fs.existsSync(configPath(t.root)), false);
  const s = spawnSync(process.execPath, [path.join(RUNTIME, "src/memory-install/cli.mjs"), "flows", "profile"], { env: { ...t.env, AD_SQLITE_DRIVER: "node:sqlite" }, encoding: "utf8" });
  assert.equal(s.status, 0, s.stdout + s.stderr);
  assert.match(s.stdout, /profile: default/);
});

// ---------------------------------------------------------------- F1d gaps (F1b, 28 Nov 2026)

/** Install a fake <flows> plugin at `version` and memory's Claude Code entry at `memory`. */
function installs(t, { version, memory }) {
  const cfg = path.join(t.home, ".claude");
  const installPath = path.join(cfg, "plugins", "cache", "agent-daemon-flows-preview", "flow", version);
  fs.mkdirSync(path.join(installPath, "skills", "build"), { recursive: true });
  fs.mkdirSync(path.join(installPath, ".claude-plugin"), { recursive: true });
  fs.mkdirSync(path.join(installPath, "server"), { recursive: true });
  fs.writeFileSync(path.join(installPath, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "flow", version }));
  fs.writeFileSync(path.join(installPath, "skills", "build", "SKILL.md"), "x");
  fs.mkdirSync(path.join(cfg, "plugins"), { recursive: true });
  fs.writeFileSync(path.join(cfg, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "flow@agent-daemon-flows-preview": [{ scope: "user", installPath, version }] } }));
  fs.mkdirSync(path.join(t.root, "memory"), { recursive: true });
  fs.writeFileSync(path.join(t.root, "memory", "install-ledger.json"), JSON.stringify({ hosts: { "claude-code": { version: memory } } }));
}

test("status --allow prints the v15.2 paste block (the hint's command works)", async () => {
  const t = fresh();
  const project = path.join(t.dir, "proj");
  repo(project);
  const r = await run(["status", "--allow"], t, { project });
  assert.equal(r.code, 0, r.out);
  const rules = JSON.parse(r.out.slice(r.out.indexOf("{"))).permissions.allow;
  assert.ok(rules.includes("Workflow(flow:iterate-run)"));
  assert.ok(rules.some((x) => /^Bash\(git -C "[^"]*\/\.claude\/worktrees\/flows-\*" status --porcelain\)$/.test(x)), JSON.stringify(rules));
  assert.ok(rules.some((x) => /^Edit\(\/\/.*\/\.claude\/worktrees\/\*\*\)$/.test(x)));
  const ae = await run(["status", "--allow", "--mode", "acceptEdits"], t, { project });
  assert.doesNotMatch(ae.out, /"Edit\(/);
  assert.equal((await run(["status", "--allow", "--mode", "yolo"], t, { project })).code, 1);
  const s = await run(["status"], t, { project });
  assert.match(s.out, /flows status --allow prints them/);
});

test("the deny-over-node gap says to narrow the deny rule, not to add an exception", async () => {
  const t = fresh();
  fs.mkdirSync(path.join(t.home, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(t.home, ".claude", "settings.json"), JSON.stringify({ permissions: { deny: ["Bash(node:*)"] } }));
  const r = await run(["status"], t);
  assert.match(r.out, /narrow that deny rule/);
  assert.doesNotMatch(r.out, /exception/);
});

test("prove auto|typed: shown, gated like the set verbs, saved with a date, shown in context", async () => {
  const t = fresh();
  assert.match((await run(["prove"], t)).out, /^prove: typed \(not saved\)$/);
  assert.equal((await run(["prove", "maybe"], t, { token: TOKEN })).code, 1);
  const agent = await run(["prove", "auto"], { ...t, env: { ...t.env, AD_TOOL_SHELL: "1" } }, { token: TOKEN });
  assert.equal(agent.code, 1);
  assert.doesNotMatch(agent.out, /flows prove|npx/, "no command named to the agent");
  assert.equal((await run(["prove", "auto"], t, { isTTY: () => false, token: TOKEN })).code, 1);
  assert.equal((await run(["prove", "auto"], t, { token: async () => ({ refused: "no" }) })).code, 1);
  assert.equal(readConfig(t.root).state, "none", "nothing saved without the gate");
  const ok = await run(["prove", "auto"], t, { token: TOKEN });
  assert.equal(ok.code, 0, ok.out);
  assert.equal(readConfig(t.root).value.prove.value, "auto");
  assert.equal(readConfig(t.root).value.prove.saved, NOW.toISOString());
  const ctx = await run(["context", "--section", "prove"], t);
  assert.match(ctx.out, /^prove: auto saved=2026-11-28$/m);
  await run(["prove", "typed"], t, { token: TOKEN });
  assert.match((await run(["prove"], t)).out, /^prove: typed \(saved 2026-11-28\)$/);
});

test("versions differ: profile set, caps set and prove refuse with the one command that fixes it", async () => {
  for (const [plugin, memory, fix] of [["3.3.0", "3.4.0", /claude plugin update flow@agent-daemon-flows-preview/], ["3.4.0", "3.3.0", /npx -y agent-daemon-memory@3\.4\.0 install --host claude-code/]]) {
    const t = fresh();
    installs(t, { version: plugin, memory });
    for (const argv of [["profile", "set", "quality"], ["caps", "set", "wave", "2"], ["prove", "auto"]]) {
      const r = await run(argv, t, { token: TOKEN });
      assert.equal(r.code, 1, argv.join(" "));
      assert.match(r.out, fix, argv.join(" "));
      assert.match(r.out, /Nothing changed/);
    }
    assert.equal(readConfig(t.root).state, "none");
  }
  const same = fresh();
  installs(same, { version: "3.4.0", memory: "3.4.0" });
  assert.equal((await run(["prove", "auto"], same, { token: TOKEN })).code, 0);
});
