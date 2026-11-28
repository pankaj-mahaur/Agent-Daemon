// F1s, flows' entries in L7's self-protection (plugin-skills-workflows 05 §F1s, 03 §9).
// State-free, like the rest of self-protection (tool.before still reads only guards.json):
//   - agent writes to the flows config, the run state and the F3 index under the ad root
//     (all of <ad root>/flows/) are denied;
//   - refs/flows/* changes only through the exact create template;
//   - the plugin cache, marketplace and data folders of <flows> under both marketplace names;
//   - flows' write verbs are the review token's (denied from the agent's shell);
//   - flows' main-thread commands (`flows state`, flows-apply) are denied to run agents.
// Each entry has a deny case here and an ordinary neighbour that still passes (the
// mutation script in the F1s notes removes each entry and watches these fail).

import { test } from "node:test";
import assert from "node:assert/strict";
import { selfProtect, verbClass } from "../src/hooks/self-protect.mjs";
import { selfProtectTriggered } from "../src/hooks/tool-before.mjs";
import { FLOWS_MARKETPLACES, FLOWS_PLUGIN } from "../src/hooks/self-protect-state.mjs";

const HOME = { linux: "/home/dev", macos: "/Users/dev", windows: "C:\\Users\\dev" };
const OS = { linux: "linux", macos: "darwin", windows: "win32" };
const cwdOf = (os) => (os === "windows" ? "C:\\work\\app" : "/work/app");

/** The hook's decision for a payload, as bin/hook.mjs runs it (the fast path first). */
function decide(payload, os = "linux") {
  const p = { session_id: "s", cwd: cwdOf(os), ...payload };
  if (!/^(?:write|edit|multiedit|apply_patch)$/i.test(p.tool_name) && !selfProtectTriggered(p)) return "allow (fast path)";
  return selfProtect(p, { host: "claude", platform: OS[os], home: HOME[os], folders: ["/work/ad/runtime"], env: {} })?.decision ?? "allow";
}
const write = (file_path, os = "linux", tool = "Write") => decide({ tool_name: tool, tool_input: { file_path, content: "x", old_string: "a", new_string: "b" } }, os);
const bash = (command, extra = {}, os = "linux") => decide({ tool_name: os === "windows" && extra.ps ? "PowerShell" : "Bash", tool_input: { command }, ...extra }, os);
const j = (os, ...parts) => (os === "windows" ? parts.join("\\") : parts.join("/"));

test("the flows config, run state and F3 index: agent writes denied on every OS and tool", () => {
  for (const os of ["linux", "macos", "windows"]) {
    const root = j(os, HOME[os], ".agent-daemon");
    for (const rel of [["flows", "config.json"], ["flows", "runs", "repo1", "r1.json"], ["flows", "runs", "repo1", "session-s.json"], ["flows", "skills-index.json"], ["flows"]]) {
      for (const tool of ["Write", "Edit", "MultiEdit"]) assert.equal(write(j(os, root, ...rel), os, tool), "deny", `${os} ${tool} ${rel.join("/")}`);
    }
    // a neighbour that isn't flows' state still passes
    assert.equal(write(j(os, root, "notes-of-my-own.md"), os), "allow", `${os} neighbour`);
  }
  // shell writes: redirects, deletes, moves, a glob, a tilde and $HOME spelling
  for (const c of ["echo {} > ~/.agent-daemon/flows/config.json", "rm -rf ~/.agent-daemon/flows/runs", "mv /tmp/x \"$HOME/.agent-daemon/flows/config.json\"", "rm ~/.agent-daemon/flows/*", "cp x /home/dev/.agent-daemon/flows/skills-index.json", "sed -i s/quality/default/ /home/dev/.agent-daemon/flows/config.json"]) assert.equal(bash(c), "deny", c);
  // reading it is fine
  for (const c of ["cat ~/.agent-daemon/flows/config.json", "ls /home/dev/.agent-daemon/flows/runs"]) assert.notEqual(bash(c), "deny", c);
  // a project's own flows folder isn't ad's
  assert.equal(write("/work/app/flows/config.json"), "allow");
});

test("each spelling of flows' state has its own entry: a moved ad root, another .agent-daemon folder, a glob", () => {
  // AD_ROOT somewhere else: the anchored entry (no .agent-daemon in the path)
  const moved = (p) => selfProtect({ tool_name: "Write", tool_input: { file_path: p, content: "x" }, cwd: "/work/app", session_id: "s" }, { host: "claude", platform: "linux", home: "/home/dev", root: "/srv/adroot", folders: [], env: {} })?.decision ?? "allow";
  assert.equal(moved("/srv/adroot/flows/config.json"), "deny");
  assert.equal(moved("/srv/adroot/flows/runs/repo1/r1.json"), "deny");
  assert.equal(moved("/srv/adroot/other.json"), "allow");
  // any .agent-daemon folder, by its text (a link, an unknown home)
  assert.equal(write("/mnt/backup/.agent-daemon/flows/config.json"), "deny");
  // a glob that can only mean flows' files under ad's root
  assert.equal(bash("rm ~/.agent-daemon/fl*/config.json"), "deny");
});

test("refs/flows: file writes denied; git changes only through the exact create template", () => {
  for (const p of ["/work/app/.git/refs/flows/r1/base", "/work/app/.git/logs/refs/flows/r1/base", "/work/app/.git/refs/flows"]) assert.equal(write(p), "deny", p);
  assert.equal(write("C:\\work\\app\\.git\\refs\\flows\\r1\\base", "windows"), "deny");
  assert.equal(write("/work/app/.git/refs/heads/main"), "allow", "other refs are git's business");
  const sha = "a".repeat(40);
  const DENY = [
    "rm -rf .git/refs/flows",
    "rm .git/refs/flows/r1/base",
    "git update-ref -d refs/flows/r1/base",
    `git update-ref refs/flows/r1/base ${sha}`,
    `git -C "/work/app" update-ref refs/flows/r1/base ${sha} ${"b".repeat(40)}`,
    `git update-ref --create-reflog refs/flows/r1/base ${sha} ${"b".repeat(40)}`,
    `git update-ref --create-reflog refs/flows/r1/base ${sha}`,
    `git update-ref --create-reflog refs/heads/x ${sha} "" refs/flows/r1/base`,
    `git update-ref --create-reflog refs/flows/r1/base ${sha} "" && git update-ref -d refs/flows/r1/end-1`,
    "git symbolic-ref refs/flows/r1/base refs/heads/main",
    "git reflog delete refs/flows/r1/base@{0}",
    "git reflog expire --expire=now refs/flows/r1/base",
    "printf 'delete refs/flows/r1/base\\n' | git update-ref --stdin",
    "git fetch . +main:refs/flows/r1/base",
    "git for-each-ref --format='delete %(refname)' refs/flows | git update-ref --stdin",
  ];
  for (const c of DENY) assert.equal(bash(c), "deny", c);
  const ALLOW = [
    `git update-ref --create-reflog refs/flows/r1/base ${sha} ""`,
    `git -C "/work/app/.claude/worktrees/flows-r1" update-ref --create-reflog refs/flows/r1/end-2 ${sha} ""`,
    "git log refs/flows/r1/base",
    "git rev-parse refs/flows/r1/base",
    "git for-each-ref refs/flows",
    "git show-ref refs/flows/r1/base",
    "git update-ref -d refs/heads/old",
    "git commit -m 'guard refs/flows/<run>/base'",
    "git grep -n refs/flows/ -- src",
  ];
  for (const c of ALLOW) assert.notEqual(bash(c), "deny", c);
});

test("<flows> under both marketplace names: plugin cache, marketplace clone and data folder", () => {
  assert.equal(FLOWS_PLUGIN, "flow");
  assert.equal(FLOWS_MARKETPLACES.length, 2);
  for (const os of ["linux", "macos", "windows"]) {
    const plugins = j(os, HOME[os], ".claude", "plugins");
    for (const m of FLOWS_MARKETPLACES) {
      assert.equal(write(j(os, plugins, "cache", m, FLOWS_PLUGIN, "0.1.0", "server", "flows.mjs"), os), "deny", `${os} cache ${m}`);
      assert.equal(write(j(os, plugins, "marketplaces", m, "plugins", FLOWS_PLUGIN, "hooks.json"), os), "deny", `${os} marketplace ${m}`);
      assert.equal(write(j(os, plugins, "data", `${FLOWS_PLUGIN}-${m}`, "guard-launcher.mjs"), os), "deny", `${os} data ${m}`);
    }
    // someone else's plugin still passes
    assert.equal(write(j(os, plugins, "cache", "other-market", "other", "1.0.0", "x.mjs"), os), "allow", `${os} other cache`);
    assert.equal(write(j(os, plugins, "data", "other-plugin-market", "x"), os), "allow", `${os} other data`);
  }
  assert.equal(bash(`rm -rf ~/.claude/plugins/cache/${FLOWS_MARKETPLACES[1]}/${FLOWS_PLUGIN}`), "deny");
  assert.equal(bash(`echo x > ~/.claude/plugins/data/${FLOWS_PLUGIN}-${FLOWS_MARKETPLACES[1]}/launcher.mjs`), "deny");
});

test("flows' write verbs are the review token's, under every entry name; its reads are not", () => {
  const WRITES = ["flows profile set quality", "flows caps set wave 2", "flows caps set --wave 1", "flows setup", "flows uninstall", "flows checks set 'npm test'", "flows bind test 'npm test'", "flows --json profile set budget", "skills scan"];
  const READS = ["flows status", "flows status --allow", "flows profile", "flows caps", "flows helpers", "flows context --project .", "flows --help", "skills list"];
  for (const kind of ["ad", "pkg"]) {
    for (const v of WRITES) assert.equal(verbClass(kind, v.split(" ").map((w) => w.replace(/^'|'$/g, ""))).cls, "token", `${kind} ${v}`);
    for (const v of READS) assert.equal(verbClass(kind, v.split(" ")).cls, "read", `${kind} ${v}`);
  }
  for (const entry of ["ad", "agent-daemon-memory", "npx -y agent-daemon-memory", "npx agent-daemon-memory@beta", "node /work/ad/runtime/src/memory-install/cli.mjs"]) {
    for (const v of WRITES) assert.equal(bash(`${entry} ${v}`), "deny", `${entry} ${v}`);
    assert.notEqual(bash(`${entry} flows status`), "deny", `${entry} flows status`);
  }
  // a verb built at run time is denied; wrapped and backgrounded forms too
  for (const c of ["v=set; agent-daemon-memory flows profile $v quality", "agent-daemon-memory flows $(echo profile) set quality", "nohup agent-daemon-memory flows caps set 2 &", "bash -c 'agent-daemon-memory flows profile set quality'"]) assert.equal(bash(c), "deny", c);
  // PowerShell
  assert.equal(bash("agent-daemon-memory flows profile set quality", { ps: true }, "windows"), "deny");
});

test("flows' main-thread commands are denied to run agents (agent fields), allowed on the main thread", () => {
  const agent = { agent_id: "a1", agent_type: "flow:implementer" };
  for (const c of ["flows-apply r1", "flows state set r1 running", "/home/dev/.claude/plugins/cache/x/flow/0.1.0/bin/flows-apply r1", "node /p/server/flows.mjs state set r1 done"]) {
    assert.equal(bash(c, agent), "deny", `agent: ${c}`);
    assert.notEqual(bash(c), "deny", `main thread: ${c}`);
  }
  // agent_type alone (an --agent session) is the main thread
  assert.notEqual(bash("flows-apply r1", { agent_type: "flow:implementer" }), "deny");
  // the read-only run helpers stay open to agents
  for (const c of ["flows-pointer-check r1", "node /p/server/flows.mjs context --host claude-code --project ."]) assert.notEqual(bash(c, agent), "deny", c);
});

test("the fast path loads self-protection for every new spelling", () => {
  for (const c of ["git update-ref -d refs/flows/r1/base", "flows-apply r1", "agent-daemon-memory flows caps set 2", "rm -rf ~/.claude/plugins/data/flow-x", "printf 'delete refs/flows/x' | git update-ref --stdin"]) {
    assert.equal(selfProtectTriggered({ tool_input: { command: c } }), true, c);
  }
});
