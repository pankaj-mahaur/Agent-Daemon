// Tests for runtime/src/ad-root.mjs: one answer to "where does ad keep its state".

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { adPackageRoot, adRoot, legacyAdRoots } from "../src/ad-root.mjs";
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

// A repo can set AD_ROOT for the hooks (its settings' env block) to bring its own state folder,
// say one with the self-protection switch off. An AD_ROOT inside the project, the working
// folder or a git work tree is ignored; the default ~/.agent-daemon is used instead.
test("AD_ROOT inside the project, the working folder or a git work tree is ignored", () => {
  const base = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "ad-root-plant-")));
  try {
    const home = path.join(base, "home");
    const repo = path.join(base, "repo");
    const plain = path.join(base, "plain");
    for (const d of [home, path.join(repo, ".git"), path.join(repo, "state"), path.join(plain, "proj", "state"), path.join(base, "outside")]) mkdirSync(d, { recursive: true });
    const want = path.join(home, ".agent-daemon");
    const root = (AD_ROOT, extra = {}) => adRoot({ env: { AD_ROOT, ...(extra.env ?? {}) }, homedir: () => home, cwd: extra.cwd ?? plain });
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
    // the home folder, or a folder above it, as the working folder is not "the project"; nor is a dotfiles repo in the home
    mkdirSync(path.join(home, ".git"), { recursive: true });
    mkdirSync(path.join(home, "state"), { recursive: true });
    assert.equal(root(path.join(home, "state"), { cwd: home }), path.join(home, "state"));
    assert.equal(root(path.join(home, "state"), { cwd: base }), path.join(home, "state"));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
