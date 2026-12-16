// CLAUDE_CONFIG_DIR and CODEX_HOME name another config folder for the hosts. The default folders (~/.claude, ~/.codex) stay protected too:
// a project's settings can set these variables for the hooks, and that must not open the user's own folder.

import { test } from "node:test";
import assert from "node:assert/strict";

const { selfProtect } = await import("../src/hooks/self-protect.mjs");

const VARS = ["CLAUDE_CONFIG_DIR", "CODEX_HOME"];
function decide(command, env) {
  const saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));
  for (const k of VARS) delete process.env[k];
  Object.assign(process.env, env);
  try {
    const r = selfProtect({ tool_name: "Bash", tool_input: { command }, cwd: "/work/app", session_id: "s" }, { host: "claude", platform: "linux", home: "/home/dev", root: "/home/dev/.agent-daemon", folders: [] });
    return r?.decision ?? null;
  } finally {
    for (const k of VARS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

const MOVED = { CLAUDE_CONFIG_DIR: "/cfg/claude", CODEX_HOME: "/cfg/codex" };

test("the default host folders are protected whether or not the variables name others", () => {
  for (const env of [{}, MOVED]) {
    for (const c of ["rm -rf ~/.claude", "rm -rf ~/.codex", 'cd "$HOME" && rm -rf .claude', "cd ~ && rm -rf .codex", "mv ~/.claude /tmp/x"]) assert.equal(decide(c, env), "deny", `${c} with ${JSON.stringify(env)}`);
    assert.equal(decide("echo x > ~/.claude/plugins/installed_plugins.json", env), "deny");
    assert.equal(decide("echo x > ~/.claude/settings.json", env), "ask");
  }
});

test("the folders the variables name are protected as before, and nothing else is", () => {
  for (const c of ["rm -rf /cfg/claude", "rm -rf /cfg/codex"]) {
    assert.equal(decide(c, MOVED), "deny", c);
    assert.equal(decide(c, {}), null, c);
  }
  for (const c of ["rm -rf ~/.claude-backup", "rm -rf ~/.codex-old", "rm -rf ./build", "ls ~/.claude", "rm -rf /cfg/other"]) assert.equal(decide(c, MOVED), null, c);
});
