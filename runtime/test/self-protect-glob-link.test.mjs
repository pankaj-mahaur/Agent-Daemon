// Deletes that reach the hosts' config folders by a glob (~/.c*), through a link (made on the line or already on disk),
// or by naming the config folder (~/.config) or a folder above them.

import { test } from "node:test";
import assert from "node:assert/strict";

const { selfProtect } = await import("../src/hooks/self-protect.mjs");

const VARS = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME"];
const HOME = "/home/dev";
// Links already on disk: /tmp/lc → ~/.claude, /tmp/lh → ~, /tmp/lx → ~/.config (nothing else resolves).
const LINKS = { "/tmp/lc": `${HOME}/.claude`, "/tmp/lh": HOME, "/tmp/lx": `${HOME}/.config` };
const realpath = (p) => {
  for (const [l, t] of Object.entries(LINKS)) if (p === l || p.startsWith(`${l}/`)) return t + p.slice(l.length);
  return p;
};
function decide(command, env = {}) {
  const saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));
  for (const k of VARS) delete process.env[k];
  Object.assign(process.env, env);
  try {
    return selfProtect({ tool_name: "Bash", tool_input: { command }, cwd: "/work/app", session_id: "s" }, { host: "claude", platform: "linux", home: HOME, root: `${HOME}/.agent-daemon`, folders: [], realpath })?.decision ?? null;
  } finally {
    for (const k of VARS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}
const check = (cases, want, env) => {
  for (const c of cases) assert.equal(decide(c, env), want, `${c} with ${JSON.stringify(env ?? {})}`);
};

test("a glob that can match a host's config folder is stopped", () => {
  check(["rm -rf ~/.c*", "rm -rf ~/.claud?", "rm -rf ~/.[cC]laude", "rm -rf ~/.cod[e]x", "rm -rf $HOME/.*", 'rm -rf "$HOME"/.c*', "rm -rf ${HOME}/.cl*", "rm -rf -- ~/.cl*", "rm -rf ~/.{cl,co}*", "cd ~ && rm -rf .cl*", "cd /tmp && rm -rf ../home/dev/.cl*", "rm -rf /home/*/.claude", "rm -rf /h*/dev", "rm -rf ~/.c*/*", "mv ~/.cl* /tmp/", "find ~/.c* -delete", "rm -rf ~/.c*/session-env", "shopt -s extglob; rm -rf ~/.@(claude)", "shopt -s extglob\nrm -rf ~/!(x)", "rm -rf ~/.c[!x]*", "rm -rf ~/.**", "ls -d ~/.c* | xargs rm -rf", "bash -c 'rm -rf ~/.c*'"], "deny");
  check(["rm -rf /cfg/cl*"], "deny", { CLAUDE_CONFIG_DIR: "/cfg/claude" });
});

test("a glob that can match only the config folder asks", () => {
  check(["rm -rf ~/.con*", "rm -rf ~/.confi[g]"], "ask");
});

test("deleting through a link to a protected folder is stopped", () => {
  check(["ln -s ~/.claude /tmp/x && rm -rf /tmp/x/", "ln -s ~/.claude /tmp/x; rm -rf /tmp/x/*", "ln -s ~ /tmp/x && rm -rf /tmp/x/.claude", "ln -sf ~/.codex /tmp/y && rm -rf /tmp/y/.", "rm -rf /tmp/lc/", "rm -rf /tmp/lc/*", "rm -rf /tmp/lh/.claude", "rm -rf /tmp/lh/.c*", "find /tmp/lc -delete"], "deny");
  // the link itself only: asked (ln to a protected folder asks already)
  check(["rm /tmp/lc", "ln -s ~/.config /tmp/z", "rm -rf /tmp/lx/", "ln -s ~/.config /tmp/z && rm -rf /tmp/z/"], "ask");
});

test("the config folder and the folders above the protected ones", () => {
  check(["rm -rf ~/.config", "rm -rf ~/.config/", "mv ~/.config /tmp/old", "find ~/.config -delete"], "ask");
  check(["rm -rf ~", "rm -rf ~/", "rm -rf /home", "rm -rf /", "rm -rf $HOME", "rm -rf /home/dev/../dev", "find ~ -delete"], "deny");
  check(["rm -rf /cfg/xdg"], "ask", { XDG_CONFIG_HOME: "/cfg/xdg" });
});

test("nothing harmless is stopped", () => {
  check(["rm -rf ./build", "rm *.log", "rm -rf ~/.cache/*", "rm -rf ~/.config/app", "rm -rf ~/.config/app/*", "rm -rf ~/.c*/foo.txt", "rm -rf ~/projects/*", "rm ~/*.txt", "rm -rf /tmp/*", "rm -rf /tmp/x/", "ln -s ./a /tmp/x && rm -rf /tmp/x/", "ls ~/.c*", "cat ~/.c*/config.toml", "rm -rf /tmp/other/", "rm -rf ~/.claude-backup*"], null);
});

// ---- review round 2: huge patterns, globs over links on disk, link chains, other link forms, run-time targets ----

const fs = await import("node:fs");
const os = await import("node:os");
const pathMod = await import("node:path");

test("a pattern too large to match is stopped, not let through", () => {
  const t0 = Date.now();
  check([`rm -rf ~/.claude /tmp/${"*".repeat(16000)}`, `rm -rf ~/.c* ${"a*".repeat(10000)}`, `rm -rf /tmp/${"a*".repeat(10000)}`], "deny");
  assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
});

test("a glob over a link on disk, a link to a link, and other link forms", () => {
  const T = fs.realpathSync(fs.mkdtempSync(pathMod.join(os.tmpdir(), "sp-glob-")));
  const H = pathMod.join(T, "home", "dev");
  for (const d of [".claude", ".codex", ".config", "projects"]) fs.mkdirSync(pathMod.join(H, d), { recursive: true });
  fs.mkdirSync(pathMod.join(T, "t"));
  fs.symlinkSync(pathMod.join(H, ".claude"), pathMod.join(T, "t", "lc"));
  fs.symlinkSync(pathMod.join(H, "projects"), pathMod.join(T, "t", "lp"));
  fs.writeFileSync(pathMod.join(T, "t", "a.log"), "x");
  const on = (command) => selfProtect({ tool_name: "Bash", tool_input: { command }, cwd: pathMod.join(T, "t"), session_id: "s" }, { host: "claude", platform: "linux", home: H, root: `${H}/.agent-daemon`, folders: [] })?.decision ?? null;
  try {
    for (const c of [`rm -rf ${T}/t/l?/`, `rm -rf ${T}/t/l*/*`, `rm -rf ${T}/t/[l]c/*`, `find ${T}/t/l* -delete`, "rm -rf ./l?/", `ln -s ${T}/t/lc /tmp/q && rm -rf /tmp/q/`, `ln -s ${T}/t/lc /tmp/q && rm -rf /tmp/q/*`, "ln -s ~/.claude /tmp/q && ln -s /tmp/q /tmp/r && rm -rf /tmp/r/", "ln -t /tmp/d -s ~/.claude && rm -rf /tmp/d/.claude/", "ln -s ~/.claude /tmp/d/ && rm -rf /tmp/d/.claude/*"]) assert.equal(on(c), "deny", c);
    for (const c of [`rm -rf ${T}/t/*.log`, `rm -rf ${T}/t/lp/`, `rm -rf ${T}/t/a*`, "rm -rf ./build", "rm *.log", "find . -delete", "git clean -fdx", "rm -rf ./.claude", "rm -rf /tmp/claude*"]) assert.equal(on(c), null, c);
  } finally {
    fs.rmSync(T, { recursive: true, force: true });
  }
});

test("a delete target built at run time that can name a protected folder", () => {
  check(["rm -rf ${HOME:-x}/.c*", "rm -rf `echo ~`/.c*", "rm -rf $(echo ~)/.claude", "rm -rf $(echo ~)/.c*", "xargs rm -rf <<< ~/.claude", "for d in ~/.c*; do rm -rf \"$d\"; done", "for d in ~/.claude ~/x; do rm -rf $d; done", "shopt -s globstar; rm -rf ~/**/.claude", "rm -rf ~/**", "rm -rf /home/**/.codex", "trash ~/.claude", "trash-put ~/.c*", "gio trash ~/.claude"], "deny");
  check(['rm -rf "$TMPDIR"/*', "rm -rf $OUT/build", "for f in *.log; do rm $f; done", "rm -rf ~/projects/**/node_modules", "trash ./a.txt", "rm -rf ${BUILD:-dist}/x"], null);
});
