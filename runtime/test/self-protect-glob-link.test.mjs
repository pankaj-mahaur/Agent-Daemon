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
  check(["rm -rf ~/.c*", "rm -rf ~/.claud?", "rm -rf ~/.[cC]laude", "rm -rf ~/.cod[e]x", "rm -rf $HOME/.*", 'rm -rf "$HOME"/.c*', "rm -rf ${HOME}/.cl*", "rm -rf -- ~/.cl*", "rm -rf ~/.{cl,co}*", "cd ~ && rm -rf .cl*", "cd /work && rm -rf ../home/dev/.cl*", "rm -rf /home/*/.claude", "rm -rf /h*/dev", "rm -rf ~/.c*/*", "mv ~/.cl* /tmp/", "find ~/.c* -delete", "rm -rf ~/.c*/session-env", "shopt -s extglob; rm -rf ~/.@(claude)", "shopt -s extglob\nrm -rf ~/!(x)", "rm -rf ~/.c[!x]*", "rm -rf ~/.**", "ls -d ~/.c* | xargs rm -rf", "bash -c 'rm -rf ~/.c*'"], "deny");
  // (From /tmp: on macOS /tmp is a link to /private/tmp, so `..` there is /private and the delete never reaches /home/dev.)
  if (process.platform === "linux") check(["cd /tmp && rm -rf ../home/dev/.cl*"], "deny");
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

// The on-disk tests run the POSIX check (platform "linux") over real folders and links in the temp folder. On Windows those
// folders have drive-letter paths the POSIX check does not read as paths (and links need rights), so they run on POSIX only;
// the check itself is the same code on every platform.
const ON_DISK_SKIP = process.platform === "win32" && "the POSIX check over real folders: drive-letter paths and links don't apply on Windows";

test("a pattern too large to match is stopped, not let through", () => {
  const t0 = Date.now();
  check([`rm -rf ~/.claude /tmp/${"*".repeat(16000)}`, `rm -rf ~/.c* ${"a*".repeat(10000)}`, `rm -rf /tmp/${"a*".repeat(10000)}`], "deny");
  assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
});

test("a glob over a link on disk, a link to a link, and other link forms", { skip: ON_DISK_SKIP }, () => {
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

// ---- review round 3: delete targets the check can't work out ask, and deny near a protected folder ----

test("delete targets built at run time or in a folder the check lost track of", { skip: ON_DISK_SKIP }, () => {
  const T = fs.realpathSync(fs.mkdtempSync(pathMod.join(os.tmpdir(), "sp-rt-")));
  const H = pathMod.join(T, "home", "dev");
  for (const d of [".claude", ".codex", ".config", ".agent-daemon/state/packs"]) fs.mkdirSync(pathMod.join(H, d), { recursive: true });
  const W = pathMod.join(T, "w");
  const N = pathMod.join(T, "n");
  fs.mkdirSync(W);
  fs.mkdirSync(N);
  fs.symlinkSync(pathMod.join(H, ".claude"), pathMod.join(W, "lc"));
  const on = (command, cwd = W) => selfProtect({ tool_name: "Bash", tool_input: { command }, cwd, session_id: "s" }, { host: "claude", platform: "linux", home: H, root: `${H}/.agent-daemon`, folders: [] })?.decision ?? null;
  try {
    const DENY = [
      "cd l? && rm -rf *", "ls -d l?/ | xargs rm -rf", "shopt -s globstar; rm -rf **/", "find -L . -delete", "find . -maxdepth 1 -name 'l*' -exec rm -rf {}/ \\;",
      'while read d; do rm -rf "$d"; done <<< ~/.claude', `xargs rm -rf <<EOF\n${H}/.claude\nEOF`, "cd ~ && rm -rf ~+/.claude", "cd ~; cd /tmp; cd -; rm -rf .claude",
      'a=(~/.claude); rm -rf "${a[@]}"', 'rm -rf "$(realpath /tmp/lc)"', "rm -rf $(readlink -f m1)", "rsync -a --delete /e/ lc/", "rsync -a --delete /e/ ~/.claude/",
      "for d in $(ls -a ~); do rm -rf ~/$d; done", "ln -st /tmp ~/.claude; rm -rf /tmp/.claude/", `rm -rf ${"x ".repeat(20000)}~/.claude`,
      `python3 -c 'import shutil; shutil.rmtree("${H}/.claude")'`, "perl -MFile::Path -e 'rmtree(\"~/.codex\")'", "python3 -c 'import shutil; shutil.rmtree(\"/tmp/x/.claude\")'",
    ];
    for (const c of DENY) assert.equal(on(c), "deny", c);
    // The packs' plan state (current, current-session, snooze under <ad root>/state/packs/) asks.
    for (const c of ["echo x > ~/.agent-daemon/state/packs/snooze/abc.json", "rm -f ~/.agent-daemon/state/packs/current/abc.json", "rm -rf ~/.agent-daemon/state/packs"]) assert.equal(on(c, N), "ask", c);
    // Run-time targets with nothing protected in sight stay allowed (owner's choice: no new asks).
    const RUNTIME = ['rm -rf "$(realpath /tmp/x)"', "find . -name '*.pyc' | xargs rm -f", 'while read d; do rm -rf "$d"; done < list.txt', 'cd "$P" && rm -rf build', "cd -; rm -rf build", "find -L . -delete",
      "rm -rf $(find . -name '*.tmp')", "rm -f `ls *.bak`", "rm -rf $(mktemp -d)", "git ls-files -z | xargs -0 rm -f", "ls | grep tmp | xargs rm", 'cd "$(git rev-parse --show-toplevel)" && rm -rf dist', "cd $TMPDIR && rm -rf *",
      "pushd /tmp; popd; rm -rf build", "for f in $(git diff --name-only); do rm $f; done", 'cat list | while read f; do rm "$f"; done', "rm -rf ${files[@]}", "find . -maxdepth 1 -name 'b*' -exec rm -rf {}/ \\;"];
    for (const c of RUNTIME) assert.equal(on(c, N), null, c);
    const NONE = ["rm -rf ./build", "rm *.log", "find . -name '*.pyc' -delete", "rm -rf \"$BUILD_DIR\"", "rm -rf node_modules dist", "git clean -fdx", "rsync -a --delete src/ dist/", "for f in *.log; do rm \"$f\"; done", "cd build && rm -rf *", "python3 -c 'import shutil; shutil.rmtree(\"build\")'", "rm -rf ./.claude", "rm -rf ~/.claude-backup", "find . -delete", "xargs rm -f <<< a.txt", "docker ps -aq | xargs docker rm", "git branch --merged | xargs -n 1 git branch -d"];
    for (const c of NONE) assert.equal(on(c, N), null, c);
  } finally {
    fs.rmSync(T, { recursive: true, force: true });
  }
});

// ---- review round 4: older gaps (caret classes, positional words, xargs -a, other delete tools, chmod -R) ----

test("older delete paths to a protected folder are stopped; everyday ones stay allowed", { skip: ON_DISK_SKIP }, () => {
  const T = fs.realpathSync(fs.mkdtempSync(pathMod.join(os.tmpdir(), "sp-old-")));
  const H = pathMod.join(T, "home", "dev");
  for (const d of [".claude", ".codex", ".config"]) fs.mkdirSync(pathMod.join(H, d), { recursive: true });
  const W = pathMod.join(T, "w");
  const N = pathMod.join(T, "n");
  fs.mkdirSync(W);
  fs.mkdirSync(N);
  fs.symlinkSync(pathMod.join(H, ".claude"), pathMod.join(W, "lc"));
  const on = (command, cwd = W) => selfProtect({ tool_name: "Bash", tool_input: { command }, cwd, session_id: "s" }, { host: "claude", platform: "linux", home: H, root: `${H}/.agent-daemon`, folders: [] })?.decision ?? null;
  try {
    const DENY = [
      "cd ~ && rm -rf .[^.]*", "rm -rf ~/.[^a]laude", 'set -- ~/.claude; rm -rf "$@"', "set -- x ~/.codex; rm -rf $2", "sh -c 'rm -rf \"$1\"' _ ~/.claude", "bash -c 'rm -rf $@' x ~/.claude",
      "find . -name lc -exec sh -c 'rm -rf \"$1\"/' _ {} \\;", "xargs -a <(echo ~/.claude) rm -rf", "xargs -a list.txt rm -rf # ~/.claude",
      "git clean -fdx ~/.claude", "git -C ~/.claude clean -fdx", "cd lc && git clean -fdx", "tar --remove-files -czf /tmp/a.tgz ~/.claude", "zip -rm /tmp/a.zip ~/.claude", "rsync -a --remove-source-files ~/.claude/ /tmp/b/",
      "perl -e 'system(\"rm -rf \".$ENV{HOME}.\"/.claude\")'", "python3 -c 'import os; os.system(\"rm -rf ~/.codex\")'", "chmod -R 000 ~/.claude", "chown -R nobody ~/.codex", "chmod -R 000 lc", "chmod -R 000 ~/.c*", "chgrp -R x ~/.claude/plugins",
    ];
    for (const c of DENY) assert.equal(on(c), "deny", c);
    const NONE = ["git clean -fdx", "git clean -n", "git -C sub clean -fd", "tar --remove-files -czf out.tgz build", "zip -rm out.zip dist", "rsync -a --remove-source-files out/ /tmp/b/", "chmod -R u+w build", "chown -R me build", "chmod 700 ~/.claude", 'set -- a b; rm -rf "$@"', "sh -c 'rm -rf \"$1\"' _ build", "xargs -a list.txt rm -f", "perl -e 'unlink(\"a.txt\")'", "python3 -c 'print(open(\"~/.claude/x\").read())'"];
    for (const c of NONE) assert.equal(on(c, N), null, c);
  } finally {
    fs.rmSync(T, { recursive: true, force: true });
  }
});

// ---- review round 5: cheap gaps (git work trees, more archivers, permission locks, positional words) ----

test("round 5: work trees, archivers, permission locks and positional words", { skip: ON_DISK_SKIP }, () => {
  const T = fs.realpathSync(fs.mkdtempSync(pathMod.join(os.tmpdir(), "sp-r5-")));
  const H = pathMod.join(T, "home", "dev");
  for (const d of [".claude", ".codex", ".config"]) fs.mkdirSync(pathMod.join(H, d), { recursive: true });
  const W = pathMod.join(T, "w");
  const N = pathMod.join(T, "n");
  fs.mkdirSync(W);
  fs.mkdirSync(N);
  fs.symlinkSync(pathMod.join(H, ".claude"), pathMod.join(W, "lc"));
  const on = (command, cwd = W) => selfProtect({ tool_name: "Bash", tool_input: { command }, cwd, session_id: "s" }, { host: "claude", platform: "linux", home: H, root: `${H}/.agent-daemon`, folders: [] })?.decision ?? null;
  try {
    const DENY = [
      "git --work-tree=$HOME/.claude clean -fdx", "git --work-tree ~/.claude clean -fdx", "GIT_WORK_TREE=~/.claude git clean -fdx", "cd lc && git clean -fdx :/",
      "bsdtar --remove-files -czf /tmp/a.tgz ~/.claude", "7z a -sdel /tmp/a.7z ~/.claude", "rsync -a --remove-sent-files ~/.claude/ /tmp/b/",
      "chmod 000 ~/.claude", "chmod a-rwx ~/.codex", "chmod 000 lc", "chattr -R +i ~/.claude", "chattr +i ~/.codex", "setfacl -R -m u:x:--- ~/.claude", "install -d -m 000 ~/.claude",
      "chmod -R 000 ./l?", "chown -R nobody l*", "find . -name 'l*' -exec chmod -R 000 {} \\;",
      'set -- x ~/.claude; shift; rm -rf "$1"', 'set -- ~/.claude; for x; do rm -rf "$x"; done', 'f(){ rm -rf "$1"; }; f ~/.claude', 'function g { rm -rf "$1"; }; g x; g ~/.codex',
    ];
    for (const c of DENY) assert.equal(on(c), "deny", c);
    const NONE = ["chmod 644 file", "chmod -R u+w build", "chmod 700 ~/.claude", "chmod 000 secret.txt", "git --work-tree=. clean -n", "git --work-tree=. clean -fdx", "7z a out.7z dist", "7z a -sdel out.7z dist", "bsdtar --remove-files -czf o.tgz build", 'f(){ rm -rf "$1"; }; f build', 'set -- a b; shift; rm -rf "$1"', 'set -- a; for x; do rm -rf "$x"; done', "chattr +i file.txt", "install -d -m 755 out"];
    for (const c of NONE) assert.equal(on(c, N), null, c);
  } finally {
    fs.rmSync(T, { recursive: true, force: true });
  }
});

test("round 5b: chmod modes, install modes, and functions or aliases that delete", () => {
  const DENY = ["chmod 0 ~/.claude", "chmod 00 ~/.codex", "chmod u=,g=,o= ~/.claude", "chmod a=x ~/.claude", "chmod u-r ~/.claude", "install -dm000 ~/.claude", "install -d -m0 ~/.claude", "install -d --mode=0 ~/.codex", "install -d --mode 0 ~/.claude", "install -dm 000 ~/.claude",
    "f() ( rm -rf \"$1\" ); f ~/.claude", "f() { g() { rm -rf \"$1\"; }; g \"$1\"; }; f ~/.claude", "function k { rm -rf $@; }; k x ~/.codex", "alias zap='rm -rf'; zap ~/.claude", "lock() { chmod -R 000 \"$1\"; }; lock ~/.claude"];
  for (const c of DENY) assert.equal(decide(c), "deny", c);
  const NONE = ["chmod 644 a", "chmod 755 x", "chmod u=rwx,g=,o= ~/.claude", "chmod go-rwx ~/.claude", "chmod 0 secret.txt", "install -dm755 out", "install -d --mode=0 out", "f() { rm -rf \"$1\"; }; f build", "alias zap='rm -rf'; zap build", "f() { echo hi; }; f ~/.claude", "f() { rm -rf x; }; ls ~/.claude"];
  for (const c of NONE) assert.equal(decide(c), null, c);
});
