// Phase D G4.1c: every blocking host, the rule audit, opt-in native mirrors.
//   - per-host fixtures: a stop rule denies through the spawned dispatcher in each blocking
//     host's own shape (Claude Code, Codex, Cursor, Copilot, Gemini CLI, Devin Local), and the
//     audit records host, decision and rule id, never the command;
//   - the audit: opt-in, 180-day retention (reads and whole months), refused from the agent's shell;
//   - native mirrors: the formats; ledger v2 round trip (install → uninstall byte-identical);
//     a user's own entry kept; refused from the agent's shell; rules writes keep them in line.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ad-g41c-"));
process.env.HOME = TMP;
process.env.USERPROFILE = TMP;
for (const k of ["AD_ROOT", "AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "AD_TOOL_SHELL", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) delete process.env[k];

const { open } = await import("../src/memory/sqlite.mjs");
const review = await import("../src/memory/review-service.mjs");
const { rulesMain } = await import("../src/memory/rules-cli.mjs");
const { testReviewToken } = await import("../testkit/memory-trust.mjs");
const nm = await import("../src/rules/native-mirrors.mjs");
const audit = await import("../src/rules/audit.mjs");
const { readLedger2 } = await import("../src/memory-install/ledger2.mjs");
const { writeGuards } = await import("../src/hooks/guards.mjs");

const opened = [];
after(async () => {
  for (const h of opened) {
    try {
      h.close();
    } catch {
      // closed already
    }
  }
  (await import("../src/memory/episodic.mjs")).closeDb();
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const PID = "prj_0000000000000000000000G41C";
const NOW = new Date("2026-12-05T10:00:00Z");
let n = 0;
async function store() {
  const dir = path.join(TMP, `s-${++n}`);
  const home = path.join(dir, "home");
  fs.mkdirSync(home, { recursive: true });
  const h = await open({ dbPath: path.join(dir, "episodic.db") });
  opened.push(h);
  return { h, root: path.join(dir, "ad"), home, env: { HOME: home } };
}
function note(h, text) {
  const id = Number(h.run(
    "INSERT INTO learnings (project_slug, project_id, category, text, confidence, status, content_hash, origin, provenance) VALUES ('-g', ?, 'correction', ?, 0.8, 'pending', ?, 'user', 'prompt')",
    [PID, text, `h-${++n}-${text}`]
  ).lastInsertRowid);
  review.acceptLearning(h, testReviewToken(), id);
  return id;
}
function cli(s, argv, o = {}) {
  const lines = [];
  return rulesMain(argv, {
    handle: s.h,
    root: s.root,
    projectId: PID,
    out: (l) => lines.push(l),
    env: o.env ?? s.env,
    isTTY: () => o.tty ?? true,
    now: o.now ?? NOW,
    command: (v) => `ad ${v}`,
    token: o.token ?? (async () => ({ token: testReviewToken() })),
    confirm: async () => ({ ok: true }),
    ask: async () => "",
  }).then((code) => ({ code, out: lines.join("\n") }));
}
const claudeFile = (s) => path.join(s.home, ".claude", "settings.json");
const codexFile = (s) => path.join(s.home, ".codex", "rules", "agent-daemon.rules");

// ---- formats --------------------------------------------------------------------------------

test("entriesFor: Claude Code permissions and Codex prefix_rule; what isn't mirrored says why", () => {
  const cmd = (o) => ({ id: 4, scope: "all", kind: "command", decision: "deny", pattern: { type: "command", program: "git", subcommands: ["push", "reset"], flags: null, ...o } });
  assert.deepEqual(nm.entriesFor(cmd(), "claude-code"), { list: "deny", entries: ["Bash(git push:*)", "Bash(git reset:*)"] });
  assert.deepEqual(nm.entriesFor({ ...cmd({ subcommands: null }), decision: "ask" }, "claude-code"), { list: "ask", entries: ["Bash(git:*)"] });
  assert.deepEqual(nm.entriesFor(cmd({ subcommands: ["push"] }), "codex").entries, ['prefix_rule(pattern = ["git", "push"], decision = "forbidden", justification = "agent-daemon rule 4")']);
  assert.match(nm.entriesFor({ ...cmd(), decision: "ask" }, "codex").entries[0], /decision = "prompt"/);
  const write = { id: 5, scope: "all", kind: "write", decision: "deny", pattern: { type: "write", globs: ["migrations/**", "/etc/hosts"] } };
  assert.deepEqual(nm.entriesFor(write, "claude-code").entries, ["Edit(migrations/**)", "Edit(//etc/hosts)"]);
  assert.match(nm.entriesFor(write, "codex").skip, /no file rules/);
  assert.match(nm.entriesFor({ ...cmd(), scope: "project" }, "claude-code").skip, /one project/);
  assert.match(nm.entriesFor(cmd({ branches: ["main"] }), "claude-code").skip, /branch/);
  assert.match(nm.entriesFor(cmd({ flags: ["--force"] }), "claude-code").skip, /flags/);
  assert.match(nm.entriesFor(cmd({ subcommands: ["a(b)"] }), "claude-code").skip, /can't spell/);
  assert.deepEqual(nm.desiredEntries([{ ...cmd(), decision: "ask" }, cmd()], "claude-code").entries.map((e) => e.list), ["deny", "deny"], "a deny wins over an ask for the same entry");
  assert.deepEqual(nm.desiredEntries([cmd()], "claude-code", { pausedAll: true }).entries, [], "rules pause --all lifts every mirror");
});

// ---- native mirrors through the CLI ---------------------------------------------------------

test("mirror: refused from the agent's shell and without the review token; nothing written", async () => {
  const s = await store();
  await cli(s, ["add", String(note(s.h, "never use yarn add")), "--block", "--all-projects"]);
  const agent = await cli(s, ["mirror", "on", "--host", "claude-code"], { env: { ...s.env, AD_TOOL_SHELL: "1" }, tty: false });
  assert.equal(agent.code, 1);
  assert.match(agent.out, /changed by the user, in their own terminal/);
  assert.doesNotMatch(agent.out, /ad rules mirror/, "names no command there");
  const noTok = await cli(s, ["mirror", "on", "--host", "claude-code"], { token: async () => ({ refused: "not your own terminal" }) });
  assert.equal(noTok.code, 1);
  assert.equal(fs.existsSync(claudeFile(s)), false);
  assert.deepEqual(nm.mirrorHosts(s.root), []);
  assert.equal((await cli(s, ["audit", "on"], { env: { ...s.env, AD_TOOL_SHELL: "1" }, tty: false })).code, 1);
  assert.equal(audit.auditOn(s.root), false);
  assert.equal((await cli(s, ["mirror"], { env: { ...s.env, AD_TOOL_SHELL: "1" }, tty: false })).code, 0, "status reads from anywhere");
});

test("ledger round trip, Claude Code: on → rules change → off leaves settings.json byte-identical; the user's own entry stays", async () => {
  const s = await store();
  const before = JSON.stringify({ model: "x", permissions: { allow: ["Bash(ls:*)"], deny: ["Bash(yarn add:*)"] }, hooks: {} }, null, 2) + "\n";
  fs.mkdirSync(path.dirname(claudeFile(s)), { recursive: true });
  fs.writeFileSync(claudeFile(s), before);
  await cli(s, ["add", String(note(s.h, "never use yarn add")), "--block", "--all-projects"]);
  await cli(s, ["add", String(note(s.h, "use pnpm, not npm")), "--all-projects"]);
  await cli(s, ["add", String(note(s.h, "never use git push")), "--block"]); // one project: not mirrored
  const on = await cli(s, ["mirror", "on", "--host", "claude-code"]);
  assert.equal(on.code, 0, on.out);
  let j = JSON.parse(fs.readFileSync(claudeFile(s), "utf8"));
  assert.deepEqual(j.permissions.deny, ["Bash(yarn add:*)"], "the user already had it: not added twice");
  assert.ok(j.permissions.ask.includes("Bash(npm install:*)") && j.permissions.ask.includes("Bash(npm ci:*)"), "an ask rule goes to permissions.ask");
  assert.equal(j.model, "x");
  const items = readLedger2(s.root).items.filter((i) => i.kind === "native-rule");
  assert.ok(items.find((i) => i.value === "Bash(yarn add:*)").preExisted);
  // A later all-projects rule follows on the next write; removing it takes its entry out.
  await cli(s, ["add", String(note(s.h, "never use docker prune")), "--block", "--all-projects", "--pattern", "docker prune"]);
  j = JSON.parse(fs.readFileSync(claudeFile(s), "utf8"));
  assert.ok(j.permissions.deny.includes("Bash(docker prune:*)"));
  const id = s.h.get("SELECT id FROM rules WHERE pattern LIKE '%docker%'").id;
  await cli(s, ["rm", String(id)]);
  assert.ok(!JSON.parse(fs.readFileSync(claudeFile(s), "utf8")).permissions.deny.includes("Bash(docker prune:*)"));
  // allow-once warns that the native entry may still stop the call.
  const st = await cli(s, ["mirror"]);
  assert.match(st.out, /claude-code native mirror on: \d+ entr/);
  const off = await cli(s, ["mirror", "off"]);
  assert.equal(off.code, 0, off.out);
  assert.equal(fs.readFileSync(claudeFile(s), "utf8"), before, "byte-identical after off");
  assert.deepEqual(readLedger2(s.root).items.filter((i) => i.kind === "native-rule"), []);
});

test("ledger round trip, created file and containers: off removes them; an entry the user added after stays", async () => {
  const s = await store();
  await cli(s, ["add", String(note(s.h, "never use yarn add")), "--block", "--all-projects"]);
  await cli(s, ["mirror", "on", "--host", "claude-code"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(claudeFile(s), "utf8")), { permissions: { deny: ["Bash(yarn add:*)"] } });
  await nm.mirrorOff(s.root, "claude-code", { env: s.env });
  assert.equal(fs.existsSync(claudeFile(s)), false, "ad created the file: gone again");
  await cli(s, ["mirror", "on", "--host", "claude-code"]);
  const j = JSON.parse(fs.readFileSync(claudeFile(s), "utf8"));
  j.permissions.deny.push("Bash(rm -rf:*)");
  fs.writeFileSync(claudeFile(s), JSON.stringify(j, null, 2) + "\n");
  await cli(s, ["mirror", "off"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(claudeFile(s), "utf8")), { permissions: { deny: ["Bash(rm -rf:*)"] } }, "the user's entry kept, ad's taken out");
});

test("ledger round trip, Codex: ad's own rules file, written and removed; a file of that name that is yours is left alone", async () => {
  const s = await store();
  await cli(s, ["add", String(note(s.h, "never use yarn add")), "--block", "--all-projects"]);
  await cli(s, ["add", String(note(s.h, "keep migrations")), "--block", "--all-projects", "--pattern", "write migrations/**"]);
  const on = await cli(s, ["mirror", "on", "--host", "codex"]);
  assert.equal(on.code, 0, on.out);
  assert.match(on.out, /Not mirrored: rule 2 \(Codex has no file rules\)/);
  const text = fs.readFileSync(codexFile(s), "utf8");
  assert.match(text, /^# Written by agent-daemon/);
  assert.match(text, /prefix_rule\(pattern = \["yarn", "add"\], decision = "forbidden", justification = "agent-daemon rule 1"\)/);
  await cli(s, ["mirror", "off", "--host", "codex"]);
  assert.equal(fs.existsSync(path.dirname(codexFile(s))), false, "ad made the rules folder: removed once empty");
  fs.mkdirSync(path.dirname(codexFile(s)), { recursive: true });
  fs.writeFileSync(codexFile(s), "prefix_rule(pattern = [\"ls\"], decision = \"allow\")\n");
  const mine = await cli(s, ["mirror", "on", "--host", "codex"]);
  assert.equal(mine.code, 1);
  assert.match(mine.out, /is yours/);
  assert.equal(fs.readFileSync(codexFile(s), "utf8"), "prefix_rule(pattern = [\"ls\"], decision = \"allow\")\n");
});

test("uninstall: removes exactly ad's mirrors (byte-identical settings), keeps the rest", async () => {
  const s = await store();
  const before = JSON.stringify({ permissions: { deny: ["Read(.env)"] } }, null, 4).replace(/\n/g, "\r\n") + "\r\n";
  fs.mkdirSync(path.dirname(claudeFile(s)), { recursive: true });
  fs.writeFileSync(claudeFile(s), before);
  await cli(s, ["add", String(note(s.h, "never use yarn add")), "--block", "--all-projects"]);
  await cli(s, ["mirror", "on", "--host", "claude-code"]);
  await cli(s, ["mirror", "on", "--host", "codex"]);
  assert.match(fs.readFileSync(claudeFile(s), "utf8"), /\r\n {12}"Bash\(yarn add:\*\)"/, "the file's own indent and line ends");
  const res = await nm.uninstallMirrors(s.root, { env: s.env });
  assert.deepEqual(res.map((r) => r.action).sort(), ["removed", "removed"]);
  assert.equal(fs.readFileSync(claudeFile(s), "utf8"), before);
  assert.equal(fs.existsSync(codexFile(s)), false);
  assert.deepEqual(nm.mirrorHosts(s.root), []);
});

test("rules pause --all lifts the mirrors; resume puts them back", async () => {
  const s = await store();
  await cli(s, ["add", String(note(s.h, "never use yarn add")), "--block", "--all-projects"]);
  await cli(s, ["mirror", "on", "--host", "claude-code"]);
  await cli(s, ["pause", "--all", "--until-resume"]);
  assert.equal(fs.existsSync(claudeFile(s)), false);
  await cli(s, ["resume", "--all"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(claudeFile(s), "utf8")).permissions.deny, ["Bash(yarn add:*)"]);
});

test("review fixes: a compact file comes back byte-identical; an entry removed by hand is written again on sync; a timed pause keeps the mirrors", async () => {
  const s = await store();
  const before = '{"model":"x","permissions":{"allow":["A"]}}';
  fs.mkdirSync(path.dirname(claudeFile(s)), { recursive: true });
  fs.writeFileSync(claudeFile(s), before);
  await cli(s, ["add", String(note(s.h, "never use yarn add")), "--block", "--all-projects"]);
  await cli(s, ["mirror", "on", "--host", "claude-code"]);
  const j = JSON.parse(fs.readFileSync(claudeFile(s), "utf8"));
  j.permissions.deny = [];
  fs.writeFileSync(claudeFile(s), JSON.stringify(j));
  await cli(s, ["mirror", "sync"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(claudeFile(s), "utf8")).permissions.deny, ["Bash(yarn add:*)"]);
  await cli(s, ["pause", "--all", "--for", "1h"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(claudeFile(s), "utf8")).permissions.deny, ["Bash(yarn add:*)"], "a timed pause doesn't lift them");
  await cli(s, ["mirror", "off"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(claudeFile(s), "utf8")), { model: "x", permissions: { allow: ["A"] } }, "ad created the deny list: it goes once empty");
  const s2 = await store();
  fs.mkdirSync(path.dirname(claudeFile(s2)), { recursive: true });
  fs.writeFileSync(claudeFile(s2), before);
  await cli(s2, ["add", String(note(s2.h, "never use yarn add")), "--block", "--all-projects"]);
  await cli(s2, ["mirror", "on", "--host", "claude-code"]);
  await cli(s2, ["mirror", "off"]);
  assert.equal(fs.readFileSync(claudeFile(s2), "utf8"), before, "compact bytes put back");
});

// ---- the audit ------------------------------------------------------------------------------

test("audit: off by default; on keeps time, host, decision and rule ids, never the command; 180-day retention", async () => {
  const s = await store();
  const ev = { project: PID, rules: [{ id: 3, matched: ["secret-cmd"] }], decision: "stopped", host: "gemini", mode: null, callId: "abcdef", callHash: "f".repeat(64), call: "secret-cmd --token x" };
  audit.appendAudit(ev, { root: s.root, now: NOW.getTime() });
  assert.deepEqual(audit.readAudit({ root: s.root, now: NOW.getTime() }), [], "off: nothing kept");
  assert.equal((await cli(s, ["audit", "on"])).code, 0);
  const old = Date.parse("2026-04-20T10:00:00Z");
  audit.appendAudit(ev, { root: s.root, now: old });
  audit.appendAudit(ev, { root: s.root, now: NOW.getTime() });
  audit.appendAudit({ decision: "self-protect", outcome: "deny", class: "settings-edit", host: "codex" }, { root: s.root, now: NOW.getTime() });
  const dir = path.join(s.root, "hooks", "rule-audit");
  const raw = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("");
  assert.doesNotMatch(raw, /secret-cmd|abcdef|ffff|prj_/, "no command, call id, hash or project");
  const lines = audit.readAudit({ root: s.root, now: NOW.getTime() });
  assert.deepEqual(lines.map((l) => [l.host, l.decision, l.rules]), [["gemini", "stopped", ["3"]], ["codex", "self-protect:deny", ["self-protect:settings-edit"]]], "the April line is past 180 days");
  assert.deepEqual(fs.readdirSync(dir), ["2026-12.jsonl"], "a whole month past retention is deleted when a new month starts");
  const shown = await cli(s, ["audit", "--json"]);
  assert.equal(JSON.parse(shown.out).entries.length, 2);
  await cli(s, ["audit", "off", "--purge"]);
  assert.equal(fs.existsSync(dir), false);
});

// ---- every blocking host, through the spawned dispatcher -----------------------------------

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "hosts");
const HOOK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "hook.mjs");
const HROOT = path.join(TMP, "hosts-root");
const PROJECT = path.join(TMP, "work", "app");
fs.mkdirSync(path.join(PROJECT, ".agent-daemon", "memory"), { recursive: true });
spawnSync("git", ["init", "-q"], { cwd: PROJECT, windowsHide: true });
writeGuards({ projects: { p1: { roots: [PROJECT], rules: [{ id: 7, kind: "command", decision: "deny", reason: "tool0 run is off limits", rule: { type: "command", program: "tool0", subcommands: ["run"], flags: null } }] } } }, { root: HROOT });
audit.setAudit(HROOT, true);
const HENV = { ...process.env, HOME: TMP, USERPROFILE: TMP, AD_ROOT: HROOT };
for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "CLAUDE_PROJECT_DIR", "CLAUDE_CODE_ENTRYPOINT", "AD_HOOK_HOST", "AD_MEMORY_DB", "AD_TOOL_SHELL"]) delete HENV[k];

const DENY = {
  claude: (o) => o.hookSpecificOutput?.permissionDecision === "deny" && /rule 7/.test(o.hookSpecificOutput.permissionDecisionReason),
  codex: (o) => o.hookSpecificOutput?.permissionDecision === "deny" && /rule 7/.test(o.hookSpecificOutput.permissionDecisionReason),
  cursor: (o) => o.permission === "deny" && /rule 7/.test(o.agent_message),
  copilot: (o) => o.permissionDecision === "deny" && /rule 7/.test(o.permissionDecisionReason),
  gemini: (o) => o.decision === "deny" && /rule 7/.test(o.reason),
  devin: (o) => o.decision === "block" && /rule 7/.test(o.reason),
};
const canonical = (extra) => ({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "tool0 run" }, cwd: PROJECT, permission_mode: "default", ...extra });
const payloads = (host) => {
  if (host === "claude") return [canonical({})];
  if (host === "codex") return [canonical({ turn_id: "t1" })];
  const fx = JSON.parse(fs.readFileSync(path.join(FIX, host, "doc-payloads.json"), "utf8").replaceAll("<PROJECT>", PROJECT.replaceAll("\\", "\\\\")));
  return fx.hooks.filter((h) => h.event === "tool.before" && /matches a rule/.test(h.label)).map((h) => h.payload);
};

for (const host of Object.keys(DENY)) {
  test(`blocking host ${host}: a stop rule denies in ${host}'s own shape through the dispatcher; the audit names ${host}`, () => {
    const list = payloads(host);
    assert.ok(list.length >= 1, `${host} has a fixture that matches a rule`);
    for (const p of list) {
      const r = spawnSync(process.execPath, [HOOK, "tool.before", "--host", host, "--memory-only"], { input: JSON.stringify(p), env: HENV, encoding: "utf8", timeout: 60_000, windowsHide: true });
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.ok(DENY[host](out), `${host}: ${r.stdout}`);
    }
    const mine = audit.readAudit({ root: HROOT }).filter((l) => l.host === host);
    assert.ok(mine.length >= list.length && mine.every((l) => l.decision === "stopped" && l.rules.join() === "7"), JSON.stringify(mine));
  });
}
