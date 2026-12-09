// The files ad writes for itself (the ignored-AD_ROOT stamp, the daily notice markers, the hook
// log) never follow a link: a symlink planted at the path, pointing at a victim file, leaves the
// victim as it was. Temp folders only; nothing under the real home is touched.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { adRoot, clearAdRootCache } from "../src/ad-root.mjs";
import { hookLog, hookLogPath, noticeDue } from "../src/hooks/hook-log.mjs";
import { appendFileNoFollow, writeFileNoFollow } from "../src/stamp.mjs";

const BASE = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ad-stamp-")));
after(() => fs.rmSync(BASE, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

let n = 0;
const fresh = () => {
  const dir = path.join(BASE, `w${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
// A symlink at `link` to `target`; the test is skipped where links can't be made (Windows without the right).
function plant(link, target, t) {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  try {
    fs.symlinkSync(target, link);
    return true;
  } catch (e) {
    if (e?.code === "EPERM" || e?.code === "EACCES") {
      t.skip("symlinks can't be created here");
      return false;
    }
    throw e;
  }
}
const unchanged = (victim, text) => assert.equal(fs.readFileSync(victim, "utf8"), text, "the victim file is unchanged");
const stillLink = (link, target) => assert.equal(fs.readlinkSync(link), target, "the planted link is left as it was");
const noTemps = (dir) => assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")), []);

test("a symlink at the ignored-AD_ROOT stamp is refused: the victim is unchanged and no line is printed", (t) => {
  const dir = fresh();
  const home = path.join(dir, "home");
  const repo = path.join(dir, "repo");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  fs.mkdirSync(path.join(home, ".agent-daemon"), { recursive: true });
  const victim = path.join(dir, "victim.txt");
  fs.writeFileSync(victim, "precious");
  const stamp = path.join(home, ".agent-daemon", ".ad-root-ignored");
  if (!plant(stamp, victim, t)) return;
  clearAdRootCache();
  let err = "";
  const root = adRoot({ env: { AD_ROOT: path.join(repo, "state") }, homedir: () => home, trusted: home, cwd: path.join(dir, "elsewhere"), stderr: { write: (s) => (err += s) } });
  assert.equal(root, path.join(home, ".agent-daemon"), "still falls back");
  unchanged(victim, "precious");
  stillLink(stamp, victim);
  assert.equal(err, "");
  clearAdRootCache();
});

test("a dangling symlink at the stamp does not create the file it points to", (t) => {
  const dir = fresh();
  const home = path.join(dir, "home");
  const repo = path.join(dir, "repo");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  fs.mkdirSync(path.join(home, ".agent-daemon"), { recursive: true });
  const victim = path.join(dir, "not-there.txt");
  if (!plant(path.join(home, ".agent-daemon", ".ad-root-ignored"), victim, t)) return;
  clearAdRootCache();
  adRoot({ env: { AD_ROOT: path.join(repo, "state") }, homedir: () => home, trusted: home, cwd: path.join(dir, "elsewhere"), stderr: { write() {} } });
  assert.equal(fs.existsSync(victim), false);
  clearAdRootCache();
});

test("the ignored-AD_ROOT stamp is a regular file when nothing is planted (and leaves no temp file)", () => {
  const dir = fresh();
  const home = path.join(dir, "home");
  const repo = path.join(dir, "repo");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  clearAdRootCache();
  let err = "";
  adRoot({ env: { AD_ROOT: path.join(repo, "state") }, homedir: () => home, trusted: home, cwd: path.join(dir, "elsewhere"), stderr: { write: (s) => (err += s) } });
  const stamp = path.join(home, ".agent-daemon", ".ad-root-ignored");
  assert.ok(fs.lstatSync(stamp).isFile());
  assert.match(err, /ignoring AD_ROOT/);
  noTemps(path.join(home, ".agent-daemon"));
  clearAdRootCache();
});

test("a symlink at a daily notice marker is refused: noticeDue says no and the victim is unchanged", (t) => {
  const dir = fresh();
  const root = path.join(dir, "root");
  const victim = path.join(dir, "victim.txt");
  fs.writeFileSync(victim, "precious");
  const marker = path.join(root, "hooks", "memory-package.notice");
  if (!plant(marker, victim, t)) return;
  assert.equal(noticeDue("memory-package", { root }), false);
  unchanged(victim, "precious");
  stillLink(marker, victim);
  // A normal marker still works: due once, then not for a day.
  // (Times are passed in: a file's timestamp can run a little ahead of Date.now() on a busy runner.)
  const later = Date.now() + 60_000;
  assert.equal(noticeDue("memory-package-selfprotect", { root, now: later }), true);
  assert.ok(fs.lstatSync(path.join(root, "hooks", "memory-package-selfprotect.notice")).isFile());
  assert.equal(noticeDue("memory-package-selfprotect", { root, now: later + 1000 }), false);
  noTemps(path.join(root, "hooks"));
});

test("a symlink at the hook log is never written through", (t) => {
  const dir = fresh();
  const root = path.join(dir, "root");
  const victim = path.join(dir, "victim.txt");
  fs.writeFileSync(victim, "precious");
  const log = hookLogPath(root);
  if (!plant(log, victim, t)) return;
  hookLog("tool.before", "a line", { root });
  unchanged(victim, "precious");
  stillLink(log, victim);
});

test("the hook log still appends, and trims through a rename, when it is a plain file", () => {
  const dir = fresh();
  const root = path.join(dir, "root");
  hookLog("e", "one", { root });
  hookLog("e", "two", { root });
  assert.match(fs.readFileSync(hookLogPath(root), "utf8"), /e one\n.* e two\n$/);
  fs.writeFileSync(hookLogPath(root), `${"x".repeat(100)}\n`.repeat(3000));
  hookLog("e", "after trim", { root });
  const text = fs.readFileSync(hookLogPath(root), "utf8");
  assert.ok(text.length < 256 * 1024 && text.endsWith("e after trim\n"));
  noTemps(path.dirname(hookLogPath(root)));
});

test("writeFileNoFollow and appendFileNoFollow refuse links and directories, and write plain files", (t) => {
  const dir = fresh();
  const victim = path.join(dir, "victim.txt");
  fs.writeFileSync(victim, "precious");
  const link = path.join(dir, "link");
  if (plant(link, victim, t)) {
    assert.equal(writeFileNoFollow(link, "x"), false);
    assert.equal(appendFileNoFollow(link, "x"), false);
    unchanged(victim, "precious");
  }
  const sub = path.join(dir, "d");
  fs.mkdirSync(sub);
  assert.equal(writeFileNoFollow(sub, "x"), false);
  const f = path.join(dir, "f");
  assert.equal(writeFileNoFollow(f, "one"), true);
  assert.equal(writeFileNoFollow(f, "two"), true);
  assert.equal(fs.readFileSync(f, "utf8"), "two");
  assert.equal(appendFileNoFollow(f, "+"), true);
  assert.equal(fs.readFileSync(f, "utf8"), "two+");
  noTemps(dir);
});
