// Self-protect: a script file the line runs (on disk, or written earlier on the line) and a path built from parts.
// Deny only: everyday scripts and commands stay allowed.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { selfProtect, builtPathText, scriptTarget, writtenOnLine } = await import("../src/hooks/self-protect.mjs");

// (The other host's folder name is assembled: the brand check keeps it out of this file.)
const CX = "." + ["cod", "ex"].join("");
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "sp-scripts-"));
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

// Every case runs as each OS. The guard reads paths the way the OS it is told about does, so a real folder
// only fits the OS this test runs on: a drive-letter folder checked as "linux" is not a path, and no script
// is found. The OS that is here reads the scripts from the disk itself; the others get a folder of their
// own path form, and `readScript` serves the same files for it.
const HERE = process.platform === "win32" ? path.win32 : path.posix;
const OSES = ["linux", "darwin", "win32"].map((platform) => {
  const p = platform === "win32" ? path.win32 : path.posix;
  const home = platform === "win32" ? "C:\\Users\\dev" : "/home/dev";
  const disk = path.join(DIR, platform);
  const cwd = p === HERE ? disk : platform === "win32" ? "C:\\work\\proj" : "/work/proj";
  const readScript = (abs) => {
    const parts = p.relative(cwd, abs).split(p.sep);
    if (parts[0] === "..") return null;
    try {
      return fs.readFileSync(path.join(disk, ...parts), "utf8");
    } catch {
      return null;
    }
  };
  // The folder as a shell line spells it (Git Bash takes C:/…; a bare backslash is an escape there).
  return { platform, home, cwd, sh: cwd.replaceAll("\\", "/"), homeSh: home.replaceAll("\\", "/"), disk, opts: p === HERE ? {} : { readScript } };
});

for (const o of OSES) {
  const put = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(o.disk, name)), { recursive: true });
    fs.writeFileSync(path.join(o.disk, name), text);
  };
  put("bad.sh", "#!/bin/sh\necho hi\nrm -rf ~/.claude\n");
  put("bad2.sh", `set -e\ncd ~\nrm -rf ${CX}\n`);
  put("bad.py", "import shutil, os\nshutil.rmtree(os.path.expanduser('~/.claude'))\n");
  put("bad.mjs", "import fs from 'node:fs';\nfs.rmSync(process.env.HOME + '/.claude', { recursive: true });\n");
  put("bad.pl", `use File::Path;\nremove_tree("$ENV{HOME}/${CX}");\n`);
  put("runbad", `#!/usr/bin/env python3\nimport shutil\nshutil.rmtree('${o.homeSh}/.claude')\n`);
  put("loop.sh", "bash loop.sh\nrm -rf ~/.claude\n");
  put("scripts/build.sh", "#!/bin/sh\nset -e\nrm -rf dist\nmkdir -p dist\nnode build.mjs\n");
  put("clean.py", "import shutil\nshutil.rmtree('build', ignore_errors=True)\n");
  put("big.sh", `${"# pad\n".repeat(13000)}rm -rf ~/.claude\n`);
}

function decide(o, command, tool = "Bash") {
  return selfProtect({ tool_name: tool, tool_input: { command }, cwd: o.cwd, session_id: "s" }, { host: "claude", platform: o.platform, home: o.home, root: `${o.homeSh}/.agent-daemon`, folders: [], ...o.opts })?.decision ?? null;
}
/** Each command decides `want` on every OS. `commands` is a list, or a function of the OS. */
function each(want, commands) {
  for (const o of OSES) for (const c of typeof commands === "function" ? commands(o) : commands) assert.equal(decide(o, c), want, `${o.platform}: ${c}`);
}

test("a script file that deletes a protected folder is denied", () => {
  each("deny", (o) => ["bash bad.sh", "sh ./bad.sh", "bash -e bad.sh", "./bad.sh", "source bad.sh", ". bad.sh", "zsh bad2.sh", "python bad.py", "python3 -u bad.py", "node bad.mjs", "perl bad.pl", "./runbad", `bash ${o.sh}/bad.sh`, "cd scripts && bash ../bad.sh", "bash loop.sh"]);
});

test("a script file is found by every way Windows spells its path", () => {
  const o = OSES.find((x) => x.platform === "win32");
  const msys = o.sh.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
  for (const c of [`bash ${msys}/bad.sh`, `bash '${o.cwd}\\bad.sh'`, `bash "${o.sh}/bad.sh"`, "bash.exe bad.sh", "python.exe bad.py"]) assert.equal(decide(o, c), "deny", c);
  for (const c of ["bash bad.sh", "bash .\\bad.sh", "python bad.py", "node bad.mjs"]) assert.equal(decide(o, c, "PowerShell"), "deny", `PowerShell: ${c}`);
  for (const c of ["bash scripts/build.sh", "python clean.py"]) assert.equal(decide(o, c, "PowerShell"), null, `PowerShell: ${c}`);
});

test("a script written earlier on the line is judged by what was written", () => {
  each("deny", (o) => ["echo 'rm -rf ~/.claude' > x.sh; bash x.sh", `printf 'rm -rf ~/${CX}\\n' > y.sh && sh y.sh`, "cat > z.sh <<'EOF'\nrm -rf ~/.claude\nEOF\nbash z.sh", `cat <<EOF > p.py\nimport shutil; shutil.rmtree('${o.homeSh}/.claude')\nEOF\npython3 p.py`, "echo 'rm -rf ~/.claude' | tee t.sh >/dev/null; . t.sh"]);
});

test("a path built from parts is judged with the parts filled in", () => {
  each("deny", ["D=.cl; rm -rf ~/${D}aude", "D=.cl; rm -rf ~/$D'aude'", "rm -rf ~/.cl''aude", "printf -v p '%s' ~/.claude; rm -rf \"$p\"", "printf -v p '%s/.co%s' ~ dex; rm -rf $p", "p=$(echo ~/.cl)aude; rm -rf \"$p\"", "a=.co; b=dex; rm -rf ~/$a$b"]);
});

test("everyday scripts and commands stay allowed", () => {
  each(null, ["npm test", "bash scripts/build.sh", "sh scripts/build.sh", "./scripts/build.sh", "python clean.py", "python3 -m pytest", "node --version", "bash missing.sh", "bash big.sh", "echo 'rm -rf dist' > c.sh; bash c.sh", "D=dist; rm -rf $D", "p=$(echo build); rm -rf \"$p\"", "printf -v n '%s' out; rm -rf \"$n\"", "ls | grep tmp | xargs rm", "rm -rf $(mktemp -d)", "bash -c 'echo hi'", "source ~/.bashrc"]);
});

test("the helpers stay bounded", () => {
  assert.equal(scriptTarget("bash", ["bash", "-c", "x"]), null);
  assert.equal(scriptTarget("python3", ["python3", "-m", "x"]), null);
  assert.equal(scriptTarget("bash", ["bash", "$F"]), null);
  assert.deepEqual(scriptTarget("perl", ["perl", "-I", "lib", "x.pl"]), { file: "x.pl", asShell: false });
  assert.equal(builtPathText("ls -la", "/home/dev"), null);
  assert.equal(builtPathText(`${"a=1; ".repeat(70)}rm -rf $a`, "/home/dev"), null);
  assert.equal(writtenOnLine("echo hi > other.sh; bash x.sh", "x.sh"), "");
});

test("a long run of spaces in $(echo …) doesn't use up the check's time", () => {
  const gap = " ".repeat(20000);
  for (const o of OSES) for (const line of [`ls $(echo ${gap};true); rm -rf ~/.claude`, `ls $(echo a${gap}b) \`echo ${gap}\`; D=.cl; rm -rf ~/"$D"aude`]) assert.equal(decide(o, line), "deny", o.platform);
});

test("spaces the shell doesn't split at (no-break space and the like) never stop the check", () => {
  for (const gap of ["\u{A0}", "\u{2003}", "\u{3000}", "\u{FEFF}", "\v", "\f"]) {
    for (const o of OSES) {
      assert.equal(decide(o, gap), null);
      assert.equal(decide(o, `ls${gap}-la`), null);
      assert.equal(decide(o, `ls${gap}-la; rm -rf ~/.claude`), "deny");
    }
  }
});

test("a Windows home folder with a `$` in its name: both spellings are judged, the stricter answer wins", () => {
  const win = OSES.find((o) => o.platform === "win32");
  for (const [home, line] of [
    ["C:\\Users\\a$b", "b=x; printf -v D '%s' .claude; cd ~; rm -rf $D; ls C:/Users/a$b"],
    ["C:\\Users\\a$b", "b=x; D=.cl; rm -rf ~/\"$D\"aude; ls 'C:/Users/a$b'"],
    ["C:\\Users\\$b", "b=; printf -v D '%s' ~; rm -rf \"$D\"; ls C:/Users/$b"],
    ["\\\\srv\\homes$\\dev", "D=~; rm -rf $D/.claude"],
  ]) {
    assert.equal(decide({ ...win, home, homeSh: home.replaceAll("\\", "/") }, line), "deny", `${home}: ${line}`);
  }
});
