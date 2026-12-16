// CLAUDE_CONFIG_DIR, CODEX_HOME and XDG_CONFIG_HOME name another config folder. The default folders (~/.claude, ~/.codex, ~/.config) stay
// protected too: a project's settings can set these variables for the hooks, and that must not open the user's own folder.

import { test } from "node:test";
import assert from "node:assert/strict";

const { selfProtect } = await import("../src/hooks/self-protect.mjs");

const VARS = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME"];
const HOME = "/home/dev";
function decide(call, env) {
  const saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));
  for (const k of VARS) delete process.env[k];
  Object.assign(process.env, env);
  try {
    const payload = typeof call === "string" ? { tool_name: "Bash", tool_input: { command: call } } : { tool_name: "Write", tool_input: { file_path: call.write, content: "x" } };
    return selfProtect({ ...payload, cwd: "/work/app", session_id: "s" }, { host: "claude", platform: "linux", home: HOME, root: `${HOME}/.agent-daemon`, folders: [] })?.decision ?? null;
  } finally {
    for (const k of VARS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

const MOVED = { CLAUDE_CONFIG_DIR: "/cfg/claude", CODEX_HOME: "/cfg/codex", XDG_CONFIG_HOME: "/cfg/xdg" };
const to = (dir) => ({ CLAUDE_CONFIG_DIR: dir, CODEX_HOME: dir, XDG_CONFIG_HOME: dir });
// Unset, elsewhere, and a folder that holds the default one (the home folder, its parent, the root).
const ENVS = [{}, MOVED, to(HOME), to("/home"), to("/")];

const DENY = [
  "rm -rf ~/.claude",
  "rm -rf ~/.codex",
  'cd "$HOME" && rm -rf .claude',
  "cd ~ && rm -rf .codex",
  "mv ~/.claude /tmp/x",
  "echo x > ~/.claude/session-env/a/b",
  "rm ~/.claude/plugins/installed_plugins.json",
  "echo x > ~/.claude/plugins/known_marketplaces.json",
  "rm -rf ~/.claude/plugins/cache/agent-daemon-memory/x",
  { write: `${HOME}/.claude/session-env/x` },
  { write: `${HOME}/.claude/plugins/installed_plugins.json` },
];
const ASK = ["echo x > ~/.claude/settings.json", "echo x > ~/.codex/hooks.json", "echo x > ~/.config/systemd/user/a.service", "echo x > ~/.config/fish/config.fish", "echo x > ~/.config/git/config", "cp a.desktop ~/.config/autostart/"];

test("the default folders are protected whatever folder the variables name", () => {
  for (const env of ENVS) {
    const at = JSON.stringify(env);
    for (const c of DENY) assert.equal(decide(c, env), "deny", `${JSON.stringify(c)} with ${at}`);
    for (const c of ASK) assert.equal(decide(c, env), "ask", `${c} with ${at}`);
  }
});

test("the folders the variables name are protected as before, and only then", () => {
  for (const [c, want] of [["rm -rf /cfg/claude", "deny"], ["rm -rf /cfg/codex", "deny"], ["echo x > /cfg/claude/session-env/a", "deny"], ["echo x > /cfg/xdg/git/config", "ask"]]) {
    assert.equal(decide(c, MOVED), want, c);
    assert.equal(decide(c, {}), null, c);
  }
});

test("nothing harmless is stopped", () => {
  for (const env of ENVS) {
    for (const c of ["rm -rf ~/.claude-backup", "rm -rf ~/.codex-old", "rm -rf ./build", "ls ~/.claude", "cat ~/.codex/config.toml", "echo x > ~/.config/app/a.json", "rm -rf ~/projects/x", "echo x > /work/app/session-env/a"]) assert.equal(decide(c, env), null, `${c} with ${JSON.stringify(env)}`);
  }
});
