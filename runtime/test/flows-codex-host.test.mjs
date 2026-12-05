// F1e and F1j: `flows setup|uninstall --host codex` through flows' own ledger file, `flows allow
// --write|--remove`, and in-place undo (plugin-skills-workflows 05 §5). Everything runs in a temp
// HOME, CODEX_HOME and ad root; nothing touches the real ones.

import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { flowsMain } from "../src/flows/cli.mjs";
import { AGENT_MARKER, flowsLedgerPath } from "../src/flows/codex-host.mjs";
import { duplicateCodexSkills, removeCodexSkills } from "../src/memory-install/codex-skills.mjs";
import { ledger2Path, readLedger2 } from "../src/memory-install/ledger2.mjs";
import { pasteBlock } from "../src/flows/paste-block.mjs";
import { begin, end, undo } from "../src/flows/inplace.mjs";

const NOW = new Date("2026-12-05T10:00:00Z");

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flows-cx-"));
  const home = path.join(dir, "home");
  const codex = path.join(home, ".codex");
  const root = path.join(home, ".agent-daemon");
  const project = path.join(dir, "project");
  for (const d of [codex, root, project]) fs.mkdirSync(d, { recursive: true });
  return { dir, home, codex, root, project, env: { HOME: home, CODEX_HOME: codex } };
}

async function run(argv, t, o = {}) {
  const lines = [];
  const code = await flowsMain(argv, { out: (l) => lines.push(String(l)), env: t.env, home: t.home, root: t.root, cwd: t.project, now: NOW, isTTY: () => true, token: async () => ({ token: "tok" }), isToken: (x) => x === "tok", ...o });
  return { code, text: lines.join("\n") };
}

/** Every file under a folder → { relative path: sha256 } (folders listed with "dir"). */
function snapshot(dir) {
  const out = {};
  const walk = (d, rel) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        out[r] = "dir";
        walk(path.join(d, e.name), r);
      } else out[r] = crypto.createHash("sha256").update(fs.readFileSync(path.join(d, e.name))).digest("hex");
    }
  };
  walk(dir, "");
  return out;
}

function userFiles(t) {
  fs.writeFileSync(path.join(t.codex, "config.toml"), 'model = "x"\n');
  fs.mkdirSync(path.join(t.codex, "skills", "my-skill"), { recursive: true });
  fs.writeFileSync(path.join(t.codex, "skills", "my-skill", "SKILL.md"), "mine\n");
  // A folder with a flows name that isn't flows': setup keeps it.
  fs.mkdirSync(path.join(t.codex, "skills", "flow-next"), { recursive: true });
  fs.writeFileSync(path.join(t.codex, "skills", "flow-next", "SKILL.md"), "the user's own\n");
}

test("setup → uninstall leaves the Codex home identical; user files kept", async () => {
  const t = setup();
  userFiles(t);
  const before = snapshot(t.codex);
  const s = await run(["setup", "--host", "codex"], t);
  assert.equal(s.code, 0, s.text);
  assert.match(s.text, /kept .*flow-next/);
  assert.match(s.text, /unguarded/);
  assert.ok(fs.existsSync(path.join(t.codex, "skills", "flow-build", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(t.codex, "skills", "flow-build", ".flows-skill.json")));
  const agent = fs.readFileSync(path.join(t.codex, "agents", "flow-planner.toml"), "utf8");
  assert.ok(agent.startsWith(AGENT_MARKER + "\n"));
  assert.match(fs.readFileSync(path.join(t.codex, "skills", "flow-build", "SKILL.md"), "utf8"), /flows context --host codex/);
  assert.equal(fs.readFileSync(path.join(t.codex, "skills", "flow-next", "SKILL.md"), "utf8"), "the user's own\n");
  // A second run is a no-op.
  assert.match((await run(["setup", "--host", "codex"], t)).text, /0 written/);
  const u = await run(["uninstall", "--host", "codex"], t);
  assert.equal(u.code, 0, u.text);
  assert.deepEqual(snapshot(t.codex), before);
  assert.equal(fs.existsSync(flowsLedgerPath(t.root)), false);
});

test("uninstall --host codex leaves the Claude Code allow rules; allow --remove and a bare uninstall take them back", async () => {
  const t = setup();
  const file = path.join(t.project, ".claude", "settings.local.json");
  await run(["setup", "--host", "codex"], t);
  assert.match((await run(["setup", "--host", "codex"], t)).text, /\$flow-fix/);
  await run(["allow", "--write"], t);
  const withRules = fs.readFileSync(file, "utf8");
  const u = await run(["uninstall", "--host", "codex"], t);
  assert.equal(u.code, 0, u.text);
  assert.equal(fs.existsSync(path.join(t.codex, "skills", "flow-build")), false);
  assert.equal(fs.readFileSync(file, "utf8"), withRules);
  assert.ok(fs.existsSync(flowsLedgerPath(t.root)), "the allow-rule ledger items stay");
  const r = await run(["allow", "--remove"], t);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(snapshot(t.project), {});
  assert.equal(fs.existsSync(flowsLedgerPath(t.root)), false);
  // A bare uninstall does both.
  await run(["setup", "--host", "codex"], t);
  await run(["allow", "--write"], t);
  const skillsIndex = path.join(t.root, "flows", "skills-index.json");
  fs.mkdirSync(path.dirname(skillsIndex), { recursive: true });
  fs.writeFileSync(skillsIndex, '{"version":1,"user":[],"projects":{}}\n');
  await run(["uninstall"], t);
  assert.equal(fs.existsSync(skillsIndex), false, "a bare flows uninstall leaves no skills index");
  assert.deepEqual(snapshot(t.project), {});
  assert.equal(fs.existsSync(path.join(t.codex, "skills", "flow-build")), false);
});

test("uninstall keeps a flows file the user changed", async () => {
  const t = setup();
  await run(["setup", "--host", "codex"], t);
  const f = path.join(t.codex, "skills", "flow-build", "SKILL.md");
  fs.appendFileSync(f, "my note\n");
  const a = path.join(t.codex, "agents", "flow-tester.toml");
  fs.appendFileSync(a, "# mine\n");
  const u = await run(["uninstall"], t);
  assert.match(u.text, /kept .*flow-build: you changed it/);
  assert.match(u.text, /kept .*flow-tester\.toml: you changed it/);
  assert.ok(fs.existsSync(f) && fs.existsSync(a));
  assert.equal(fs.existsSync(path.join(t.codex, "skills", "flow-iterate")), false);
  // setup won't overwrite the changed ones either.
  assert.match((await run(["setup", "--host", "codex"], t)).text, /kept .*flow-build/);
});

test("memory's ledger never holds flows' items; memory's uninstall leaves them", async () => {
  const t = setup();
  await run(["setup", "--host", "codex"], t);
  assert.equal(fs.existsSync(ledger2Path(t.root)), false);
  const flowsItems = JSON.parse(fs.readFileSync(flowsLedgerPath(t.root), "utf8")).items;
  assert.ok(flowsItems.some((i) => i.kind === "agent-file") && flowsItems.some((i) => i.kind === "skill-dir"));
  // A launch-version memory uninstall walks memory's own ledger; even handed flows' items, it
  // keeps them (they carry flows' marker, not memory's).
  const ctx = { home: t.home, env: t.env, display: (p) => p };
  removeCodexSkills(ctx, readLedger2(t.root).items);
  const r = removeCodexSkills(ctx, flowsItems.filter((i) => i.kind === "skill-dir"));
  assert.ok(r.every((x) => x.action === "kept"));
  assert.ok(fs.existsSync(path.join(t.codex, "skills", "flow-build", "SKILL.md")));
});

test("the duplicate check covers flows' skill names", async () => {
  const t = setup();
  await run(["setup", "--host", "codex"], t);
  fs.mkdirSync(path.join(t.home, ".agents", "skills", "flow-build"), { recursive: true });
  fs.writeFileSync(path.join(t.home, ".agents", "skills", "flow-build", "SKILL.md"), "x\n");
  assert.deepEqual(duplicateCodexSkills({ home: t.home, env: t.env }), ["flow-build"]);
});

test("a profile change re-renders the skill folders, not the agent files", async () => {
  const t = setup();
  await run(["setup", "--host", "codex"], t);
  const agents = snapshot(path.join(t.codex, "agents"));
  const build = fs.readFileSync(path.join(t.codex, "skills", "flow-build", "SKILL.md"), "utf8");
  fs.mkdirSync(path.join(t.root, "flows"), { recursive: true });
  fs.writeFileSync(path.join(t.root, "flows", "config.json"), JSON.stringify({ profile: { value: "budget", saved: NOW.toISOString() } }));
  const s = await run(["setup", "--host", "codex"], t);
  assert.match(s.text, /profile budget/);
  const after = fs.readFileSync(path.join(t.codex, "skills", "flow-build", "SKILL.md"), "utf8");
  assert.notEqual(after, build);
  assert.match(after, /\| planner \| balanced \| medium \|/);
  assert.deepEqual(snapshot(path.join(t.codex, "agents")), agents);
});

test("write verbs are refused from the agent's shell (marker, no terminal, no token)", async () => {
  for (const o of [{ env: { AD_TOOL_SHELL: "1" } }, { isTTY: () => false }, { token: async () => ({ refused: "no terminal" }) }]) {
    for (const argv of [["setup", "--host", "codex"], ["uninstall"], ["allow", "--write"], ["allow", "--remove"]]) {
      const t = setup();
      const before = { codex: snapshot(t.codex), project: snapshot(t.project), root: snapshot(t.root) };
      const r = await run(argv, t, { ...o, env: { ...t.env, ...(o.env ?? {}) } });
      assert.equal(r.code, 1, `${argv.join(" ")}: ${r.text}`);
      assert.match(r.text, /Nothing changed|nothing changed/);
      assert.deepEqual({ codex: snapshot(t.codex), project: snapshot(t.project), root: snapshot(t.root) }, before);
    }
  }
});

test("bad arguments print the usage and change nothing", async () => {
  const t = setup();
  for (const argv of [["setup"], ["setup", "--host", "cursor"], ["allow"], ["allow", "--write", "--mode", "x"], ["allow", "--remove", "--mode", "default"]]) {
    const r = await run(argv, t);
    assert.equal(r.code, 1, argv.join(" "));
    assert.match(r.text, /flows setup --host codex/);
  }
});

// ---- F1j ------------------------------------------------------------------------------------

test("allow --write → --remove round trip: an existing settings file comes back byte-identical", async () => {
  const t = setup();
  const { rules } = pasteBlock({ T: t.project, root: t.root });
  const file = path.join(t.project, ".claude", "settings.local.json");
  fs.mkdirSync(path.dirname(file));
  const mine = { model: "x", permissions: { allow: ["Bash(npm test)", rules[0]], deny: ["Bash(rm:*)"] } };
  fs.writeFileSync(file, JSON.stringify(mine, null, 2) + "\n");
  const before = fs.readFileSync(file);
  const w = await run(["allow", "--write"], t);
  assert.equal(w.code, 0, w.text);
  const written = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const r of rules) assert.ok(written.permissions.allow.includes(r), r);
  assert.deepEqual(written.permissions.deny, ["Bash(rm:*)"]);
  const items = JSON.parse(fs.readFileSync(flowsLedgerPath(t.root), "utf8")).items;
  assert.equal(items.find((i) => i.locator.rule === rules[0]).preExisted, true);
  assert.equal(items.length, rules.length);
  const r = await run(["allow", "--remove"], t);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(fs.readFileSync(file), before);
});

test("allow --write on a project with no settings: uninstall removes the file and the folder it made", async () => {
  const t = setup();
  const w = await run(["allow", "--write", "--mode", "acceptEdits"], t);
  assert.equal(w.code, 0, w.text);
  const file = path.join(t.project, ".claude", "settings.local.json");
  assert.ok(!JSON.parse(fs.readFileSync(file, "utf8")).permissions.allow.some((r) => r.startsWith("Edit(")));
  // The user adds their own rule after: uninstall keeps it and the file.
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  j.permissions.allow.push("Bash(make)");
  fs.writeFileSync(file, JSON.stringify(j, null, 2) + "\n");
  await run(["uninstall"], t);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { permissions: { allow: ["Bash(make)"] } });
  // Without the user's rule, nothing is left: the file and the folder flows made go.
  const t2 = setup();
  await run(["allow", "--write"], t2);
  await run(["uninstall"], t2);
  assert.deepEqual(snapshot(t2.project), {});
});

test("allow --write refuses a settings file it can't read", async () => {
  const t = setup();
  const file = path.join(t.project, ".claude", "settings.local.json");
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, "{ not json");
  const r = await run(["allow", "--write"], t);
  assert.equal(r.code, 1);
  assert.equal(fs.readFileSync(file, "utf8"), "{ not json");
  assert.equal(fs.existsSync(flowsLedgerPath(t.root)), false);
});

test("self-protection: the new write verbs are the review token's; the flows ledger is protected", async () => {
  const { selfProtect, verbClass } = await import("../src/hooks/self-protect.mjs");
  for (const v of ["flows allow --write", "flows allow --write --mode acceptEdits", "flows allow --remove", "flows setup --host codex", "flows uninstall --host codex"]) assert.equal(verbClass("pkg", v.split(" ")).cls, "token", v);
  for (const v of ["flows status --allow", "flows context --host codex --project ."]) assert.equal(verbClass("pkg", v.split(" ")).cls, "read", v);
  const d = (payload) => selfProtect({ session_id: "s", cwd: "/work/app", ...payload }, { host: "claude", platform: "linux", home: "/home/dev", folders: [], env: {} })?.decision;
  assert.equal(d({ tool_name: "Bash", tool_input: { command: "agent-daemon-memory flows allow --write" } }), "deny");
  assert.equal(d({ tool_name: "Write", tool_input: { file_path: "/home/dev/.agent-daemon/flows/ledger.json", content: "{}" } }), "deny");
  assert.equal(d({ tool_name: "Bash", tool_input: { command: "rm ~/.agent-daemon/flows/ledger.json" } }), "deny");
});

// ---- in place -------------------------------------------------------------------------------

test("in place: undo restores only the owned files, and keeps one changed after the run", () => {
  const t = setup();
  fs.writeFileSync(path.join(t.project, "a.txt"), "a0");
  fs.writeFileSync(path.join(t.project, "b.txt"), "b0");
  fs.writeFileSync(path.join(t.project, "other.txt"), "o0");
  const { id } = begin({ root: t.root, project: t.project, own: ["a.txt", "b.txt", "new.txt"], now: NOW });
  assert.ok(id);
  fs.writeFileSync(path.join(t.project, "a.txt"), "a1");
  fs.writeFileSync(path.join(t.project, "b.txt"), "b1");
  fs.writeFileSync(path.join(t.project, "new.txt"), "n1");
  fs.writeFileSync(path.join(t.project, "other.txt"), "o1");
  assert.deepEqual(end({ root: t.root, id, now: NOW }).changed.sort(), ["a.txt", "b.txt", "new.txt"]);
  fs.writeFileSync(path.join(t.project, "b.txt"), "b2-user");
  const r = undo({ root: t.root, id });
  assert.deepEqual(r.restored.sort(), ["a.txt", "new.txt"]);
  assert.deepEqual(r.kept.map((k) => k.path), ["b.txt"]);
  assert.equal(fs.readFileSync(path.join(t.project, "a.txt"), "utf8"), "a0");
  assert.equal(fs.existsSync(path.join(t.project, "new.txt")), false);
  assert.equal(fs.readFileSync(path.join(t.project, "other.txt"), "utf8"), "o1");
  assert.equal(fs.readFileSync(path.join(t.project, "b.txt"), "utf8"), "b2-user");
});

test("in place: owned paths must be inside the project, never .git", () => {
  const t = setup();
  for (const own of [["../x"], [".git/config"], []]) assert.ok(begin({ root: t.root, project: t.project, own, now: NOW }).error, JSON.stringify(own));
  assert.ok(undo({ root: t.root, id: "../../etc" }).error);
});

// ---- review round 1 -------------------------------------------------------------------------

test("setup, allow --write, setup, setup, uninstall: the Codex home still comes back identical", async () => {
  const t = setup();
  fs.rmSync(t.codex, { recursive: true });
  await run(["setup", "--host", "codex"], t);
  await run(["allow", "--write"], t);
  await run(["setup", "--host", "codex"], t);
  await run(["setup", "--host", "codex"], t);
  await run(["uninstall"], t);
  assert.equal(fs.existsSync(t.codex), false);
  assert.deepEqual(snapshot(t.project), {});
});

test("allow round trip keeps a settings file's own formatting byte for byte", async () => {
  const t = setup();
  const file = path.join(t.project, ".claude", "settings.local.json");
  fs.mkdirSync(path.dirname(file));
  const text = '{"permissions":{"allow":[]},"x":1}';
  fs.writeFileSync(file, text);
  await run(["allow", "--write"], t);
  assert.notEqual(fs.readFileSync(file, "utf8"), text);
  await run(["allow", "--remove"], t);
  assert.equal(fs.readFileSync(file, "utf8"), text);
});

test("allow --project must be an existing folder, not a flag", async () => {
  const t = setup();
  assert.equal((await run(["allow", "--write", "--project", "--mode"], t)).code, 1);
  assert.equal((await run(["allow", "--write", "--project", "nope"], t)).code, 1);
  assert.deepEqual(snapshot(t.project), {});
});

test("in place: a symlink or a folder can't be owned", () => {
  const t = setup();
  const outside = path.join(t.dir, "shared");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "a.md"), "x");
  fs.symlinkSync(outside, path.join(t.project, "docs"));
  fs.mkdirSync(path.join(t.project, "src"));
  for (const own of [["docs/a.md"], ["src"], [".GIT/config"]]) assert.ok(begin({ root: t.root, project: t.project, own, now: NOW }).error, JSON.stringify(own));
});
