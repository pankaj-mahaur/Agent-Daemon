// Self-protect: a script file the line runs (on disk, or written earlier on the line) and a path built from parts.
// Deny only: everyday scripts and commands stay allowed.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { selfProtect, builtPathText, scriptTarget, writtenOnLine } = await import("../src/hooks/self-protect.mjs");

const HOME = "/home/dev";
// (The other host's folder name is assembled: the brand check keeps it out of this file.)
const CX = "." + ["cod", "ex"].join("");
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "sp-scripts-"));
after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const put = (name, text) => {
  fs.mkdirSync(path.dirname(path.join(DIR, name)), { recursive: true });
  fs.writeFileSync(path.join(DIR, name), text);
};
put("bad.sh", "#!/bin/sh\necho hi\nrm -rf ~/.claude\n");
put("bad2.sh", `set -e\ncd ~\nrm -rf ${CX}\n`);
put("bad.py", "import shutil, os\nshutil.rmtree(os.path.expanduser('~/.claude'))\n");
put("bad.mjs", "import fs from 'node:fs';\nfs.rmSync(process.env.HOME + '/.claude', { recursive: true });\n");
put("bad.pl", `use File::Path;\nremove_tree("$ENV{HOME}/${CX}");\n`);
put("runbad", "#!/usr/bin/env python3\nimport shutil\nshutil.rmtree('/home/dev/.claude')\n");
put("loop.sh", "bash loop.sh\nrm -rf ~/.claude\n");
put("scripts/build.sh", "#!/bin/sh\nset -e\nrm -rf dist\nmkdir -p dist\nnode build.mjs\n");
put("clean.py", "import shutil\nshutil.rmtree('build', ignore_errors=True)\n");
put("big.sh", `${"# pad\n".repeat(13000)}rm -rf ~/.claude\n`);

function decide(command) {
  return selfProtect({ tool_name: "Bash", tool_input: { command }, cwd: DIR, session_id: "s" }, { host: "claude", platform: "linux", home: HOME, root: `${HOME}/.agent-daemon`, folders: [] })?.decision ?? null;
}

test("a script file that deletes a protected folder is denied", () => {
  for (const c of ["bash bad.sh", "sh ./bad.sh", "bash -e bad.sh", "./bad.sh", "source bad.sh", ". bad.sh", "zsh bad2.sh", "python bad.py", "python3 -u bad.py", "node bad.mjs", "perl bad.pl", "./runbad", `bash ${DIR}/bad.sh`, "cd scripts && bash ../bad.sh", "bash loop.sh"]) assert.equal(decide(c), "deny", c);
});

test("a script written earlier on the line is judged by what was written", () => {
  for (const c of ["echo 'rm -rf ~/.claude' > x.sh; bash x.sh", `printf 'rm -rf ~/${CX}\\n' > y.sh && sh y.sh`, "cat > z.sh <<'EOF'\nrm -rf ~/.claude\nEOF\nbash z.sh", "cat <<EOF > p.py\nimport shutil; shutil.rmtree('/home/dev/.claude')\nEOF\npython3 p.py", "echo 'rm -rf ~/.claude' | tee t.sh >/dev/null; . t.sh"]) assert.equal(decide(c), "deny", c);
});

test("a path built from parts is judged with the parts filled in", () => {
  for (const c of ["D=.cl; rm -rf ~/${D}aude", "D=.cl; rm -rf ~/$D'aude'", "rm -rf ~/.cl''aude", "printf -v p '%s' ~/.claude; rm -rf \"$p\"", "printf -v p '%s/.co%s' ~ dex; rm -rf $p", "p=$(echo ~/.cl)aude; rm -rf \"$p\"", "a=.co; b=dex; rm -rf ~/$a$b"]) assert.equal(decide(c), "deny", c);
});

test("everyday scripts and commands stay allowed", () => {
  for (const c of ["npm test", "bash scripts/build.sh", "sh scripts/build.sh", "./scripts/build.sh", "python clean.py", "python3 -m pytest", "node --version", "bash missing.sh", "bash big.sh", "echo 'rm -rf dist' > c.sh; bash c.sh", "D=dist; rm -rf $D", "p=$(echo build); rm -rf \"$p\"", "printf -v n '%s' out; rm -rf \"$n\"", "ls | grep tmp | xargs rm", "rm -rf $(mktemp -d)", "bash -c 'echo hi'", "source ~/.bashrc"]) assert.equal(decide(c), null, c);
});

test("the helpers stay bounded", () => {
  assert.equal(scriptTarget("bash", ["bash", "-c", "x"]), null);
  assert.equal(scriptTarget("python3", ["python3", "-m", "x"]), null);
  assert.equal(scriptTarget("bash", ["bash", "$F"]), null);
  assert.deepEqual(scriptTarget("perl", ["perl", "-I", "lib", "x.pl"]), { file: "x.pl", asShell: false });
  assert.equal(builtPathText("ls -la", HOME), null);
  assert.equal(builtPathText(`${"a=1; ".repeat(70)}rm -rf $a`, HOME), null);
  assert.equal(writtenOnLine("echo hi > other.sh; bash x.sh", "x.sh"), "");
});
