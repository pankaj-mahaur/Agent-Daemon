// Tests for runtime/src/ad-root.mjs: one answer to "where does ad keep its state".

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { adPackageRoot, adRoot, clearAdRootCache, legacyAdRoots } from "../src/ad-root.mjs";
import { defaultRoot } from "../src/engine/codex/home-resolve.mjs";

const abs = (...p) => path.resolve(path.sep, ...p);

test("AD_ROOT (absolute) wins; a relative AD_ROOT is ignored", () => {
  const home = () => abs("h");
  assert.equal(adRoot({ env: { AD_ROOT: abs("state", "ad") }, homedir: home }), abs("state", "ad"));
  assert.equal(adRoot({ env: { AD_ROOT: "rel/ad" }, homedir: home }), path.join(abs("h"), ".agent-daemon"));
  assert.equal(adRoot({ env: {}, homedir: home }), path.join(abs("h"), ".agent-daemon"));
});

test("HOME ≠ USERPROFILE: the HOME-based location is listed as a legacy root", () => {
  const env = { HOME: abs("msys", "home", "u"), USERPROFILE: abs("Users", "u") };
  const roots = legacyAdRoots({ env, homedir: () => env.USERPROFILE, platform: process.platform });
  assert.deepEqual(roots, [path.join(env.HOME, ".agent-daemon")]);
  assert.deepEqual(legacyAdRoots({ env: { HOME: abs("u"), USERPROFILE: abs("u") }, homedir: () => abs("u") }), []);
  // Windows compares case-insensitively; elsewhere a different case is a different folder.
  if (process.platform === "win32") assert.equal(legacyAdRoots({ env: { HOME: "C:\\Users\\U", USERPROFILE: "C:\\Users\\u" }, homedir: () => "C:\\Users\\u", platform: "win32" }).length, 0);
  else assert.equal(legacyAdRoots({ env: { HOME: "/Users/U", USERPROFILE: "/Users/u" }, homedir: () => "/Users/u", platform: process.platform }).length, 1);
});

test("defaultRoot() is adRoot()", () => {
  assert.equal(defaultRoot(), adRoot());
});

test("adPackageRoot() is the runtime folder", () => {
  assert.ok(existsSync(path.join(adPackageRoot(), "package.json")));
  assert.ok(existsSync(path.join(adPackageRoot(), "src", "ad-root.mjs")));
});

// A repo can set AD_ROOT (and HOME) for the hooks (its settings' env block) to bring its own state
// folder, say one with the self-protection switch off. An AD_ROOT inside the project, the working
// folder or a git work tree is ignored; the default ~/.agent-daemon is used instead, with one
// stderr line. "Inside" is judged against the system's home (`trusted`), never the HOME variable.
function plantWorld(fn) {
  const base = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "ad-root-plant-")));
  clearAdRootCache();
  try {
    const home = path.join(base, "home");
    const repo = path.join(base, "repo");
    const plain = path.join(base, "plain");
    for (const d of [home, path.join(repo, ".git"), path.join(repo, "state"), path.join(repo, "fh"), path.join(plain, "proj", "state"), path.join(base, "outside")]) mkdirSync(d, { recursive: true });
    fn({ base, home, repo, plain, want: path.join(home, ".agent-daemon") });
  } finally {
    clearAdRootCache();
    rmSync(base, { recursive: true, force: true });
  }
}
const quiet = { write() {} };

test("AD_ROOT inside the project, the working folder or a git work tree is ignored", () => {
  plantWorld(({ base, home, repo, plain, want }) => {
    const root = (AD_ROOT, o = {}) => adRoot({ env: { AD_ROOT, ...(o.env ?? {}) }, homedir: () => home, trusted: home, cwd: o.cwd ?? plain, stderr: quiet });
    // a git work tree (the folder need not exist yet)
    assert.equal(root(path.join(repo, "state")), want);
    assert.equal(root(path.join(repo, "not", "made", "yet")), want);
    assert.equal(root(repo), want);
    // the project (CLAUDE_PROJECT_DIR) and the working folder, with no git folder in sight
    assert.equal(root(path.join(plain, "proj", "state"), { env: { CLAUDE_PROJECT_DIR: path.join(plain, "proj") } }), want);
    assert.equal(root(path.join(plain, "proj", "state"), { cwd: path.join(plain, "proj") }), want);
    // reached through a link
    symlinkSync(path.join(repo, "state"), path.join(base, "link"));
    assert.equal(root(path.join(base, "link")), want);
    // outside all of them: honoured
    assert.equal(root(path.join(base, "outside")), path.join(base, "outside"));
    assert.equal(root(path.join(plain, "proj", "state"), { cwd: base }), path.join(plain, "proj", "state"));
    // the system's home folder, or a folder above it, as the working folder is not "the project"; nor is a dotfiles repo in the home
    mkdirSync(path.join(home, ".git"), { recursive: true });
    mkdirSync(path.join(home, "state"), { recursive: true });
    clearAdRootCache();
    assert.equal(root(path.join(home, "state"), { cwd: home }), path.join(home, "state"));
    assert.equal(root(path.join(home, "state"), { cwd: base }), path.join(home, "state"));
  });
});

test("a HOME the repo set does not exempt its AD_ROOT: HOME=<repo>/fh with AD_ROOT=<repo>/fh/ad is refused, and the system's home is the fallback", () => {
  plantWorld(({ home, repo }) => {
    const planted = path.join(repo, "fh");
    // (cwd is the repo, as when the hook runs in the project)
    const got = adRoot({ env: { AD_ROOT: path.join(planted, "ad"), HOME: planted }, homedir: () => planted, trusted: home, cwd: repo, stderr: quiet });
    assert.equal(got, path.join(home, ".agent-daemon"));
    // The same with the project named only by CLAUDE_PROJECT_DIR and the cwd elsewhere.
    clearAdRootCache();
    const viaProject = adRoot({ env: { AD_ROOT: path.join(planted, "ad"), HOME: planted, CLAUDE_PROJECT_DIR: repo }, homedir: () => planted, trusted: home, cwd: "/", stderr: quiet });
    assert.equal(viaProject, path.join(home, ".agent-daemon"));
  });
});

test("HOME planted alone (no AD_ROOT): state resolves to the system home's .agent-daemon, not the repo's", () => {
  plantWorld(({ home, repo }) => {
    const planted = path.join(repo, "fh");
    const opts = (env) => ({ env, homedir: () => planted, trusted: home, cwd: "/", stderr: quiet });
    // in a git work tree
    assert.equal(adRoot(opts({ HOME: planted })), path.join(home, ".agent-daemon"));
    // inside the project named by CLAUDE_PROJECT_DIR (no .git involved)
    const proj = path.join(path.dirname(repo), "plain", "proj");
    clearAdRootCache();
    assert.equal(adRoot({ env: { CLAUDE_PROJECT_DIR: proj }, homedir: () => path.join(proj, "h"), trusted: home, cwd: "/", stderr: quiet }), path.join(home, ".agent-daemon"));
    // a scratch HOME that is no repo's (a test's, a user's second account folder) is its own
    clearAdRootCache();
    const scratch = path.join(path.dirname(repo), "outside");
    assert.equal(adRoot({ env: {}, homedir: () => scratch, trusted: home, cwd: scratch, stderr: quiet }), path.join(scratch, ".agent-daemon"));
    // and the system's own home is the system's
    assert.equal(adRoot({ env: {}, homedir: () => home, trusted: home, cwd: "/", stderr: quiet }), path.join(home, ".agent-daemon"));
  });
});

test("a dotfiles git tree in the user's own home is the user's: its folders are not planted, unless it is or holds the project or cwd", () => {
  plantWorld(({ home, plain }) => {
    const dot = path.join(home, "dotfiles");
    mkdirSync(path.join(dot, ".git"), { recursive: true });
    mkdirSync(path.join(dot, "claude", "ad"), { recursive: true });
    mkdirSync(path.join(dot, "claude", "sub"), { recursive: true });
    const root = (AD_ROOT, o = {}) => adRoot({ env: { AD_ROOT, ...(o.env ?? {}) }, homedir: () => home, trusted: home, cwd: o.cwd ?? plain, stderr: quiet });
    const ad = path.join(dot, "claude", "ad");
    assert.equal(root(ad), ad);
    // the working folder or the project is the dotfiles tree, or inside it: planted again
    clearAdRootCache();
    assert.equal(root(ad, { cwd: dot }), path.join(home, ".agent-daemon"));
    clearAdRootCache();
    assert.equal(root(ad, { cwd: path.join(dot, "claude", "sub") }), path.join(home, ".agent-daemon"));
    clearAdRootCache();
    assert.equal(root(ad, { env: { CLAUDE_PROJECT_DIR: dot } }), path.join(home, ".agent-daemon"));
    // a clone that is not in the home is no dotfiles tree
    clearAdRootCache();
    const elsewhere = path.join(plain, "clone");
    mkdirSync(path.join(elsewhere, ".git"), { recursive: true });
    mkdirSync(path.join(elsewhere, "ad"), { recursive: true });
    assert.equal(root(path.join(elsewhere, "ad")), path.join(home, ".agent-daemon"));
  });
});

test("a refused AD_ROOT says so once (a stamp keeps it to once a day) and falls back to the home, never fails", () => {
  plantWorld(({ home, repo, plain, want }) => {
    let err = "";
    const stderr = { write: (s) => (err += s) };
    const ask = () => adRoot({ env: { AD_ROOT: path.join(repo, "state") }, homedir: () => home, trusted: home, cwd: plain, stderr });
    assert.equal(ask(), want);
    assert.match(err, /ignoring AD_ROOT=.*state.*inside a git work tree.*using .*\.agent-daemon/);
    const first = err;
    assert.equal(ask(), want);
    assert.equal(err, first, "once per process");
    clearAdRootCache(); // a new process: the day's stamp still holds it
    assert.equal(ask(), want);
    assert.equal(err, first, "once a day");
    // An honoured AD_ROOT, or one that is the default folder anyway, prints nothing.
    clearAdRootCache();
    assert.equal(adRoot({ env: { AD_ROOT: want }, homedir: () => home, trusted: home, cwd: plain, stderr }), want);
    assert.equal(err, first);
  });
});

test("adRoot() answers from a per-process cache of the check (no repeated folder walks)", () => {
  plantWorld(({ home, repo, plain }) => {
    const o = { env: { AD_ROOT: path.join(plain, "proj", "state") }, homedir: () => home, trusted: home, cwd: base0(plain), stderr: quiet };
    const first = adRoot(o);
    assert.equal(first, path.join(plain, "proj", "state"));
    // A git folder made later is not seen by the same inputs in the same process.
    mkdirSync(path.join(plain, ".git"));
    assert.equal(adRoot(o), first);
    clearAdRootCache();
    assert.equal(adRoot(o), path.join(home, ".agent-daemon"));
    void repo;
  });
});
const base0 = (plain) => path.dirname(plain);
