// One place that says where ad keeps its state.
//
// adRoot() is ~/.agent-daemon (os.homedir(), i.e. USERPROFILE on Windows),
// or AD_ROOT when it is set to an absolute path that is not inside the project, the working
// folder or a git work tree (a repo's settings can set AD_ROOT; see plantable()). Some older code resolved the
// same folder from HOME first; under Git Bash / MSYS HOME and USERPROFILE can
// differ, so legacyAdRoots() names that second location too: the memory
// scope treats both as ad's own, never as a project.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const foldCase = (p) => (process.platform === "win32" || process.platform === "darwin" ? p.toLowerCase() : p);
const within = (child, parent) => {
  const rel = path.relative(foldCase(parent), foldCase(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};
const realDeepest = (p) => {
  let cur = p;
  const tail = [];
  for (let i = 0; i < 64; i++) {
    try {
      return path.join(fs.realpathSync.native(cur), ...tail.reverse());
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return p;
      tail.push(path.basename(cur));
      cur = up;
    }
  }
  return p;
};

/**
 * Is an AD_ROOT override somewhere a repo could have planted it? A project's settings can set
 * environment variables for the hooks, so an AD_ROOT inside the project, the working folder,
 * or any git work tree would let the repo bring its own state folder (a self-protection switch
 * set off, say). The home folder and the folders above it don't count as "the project", and
 * a git folder in the home folder (dotfiles) doesn't make everything under it a work tree.
 */
function plantable(override, { env, home, cwd }) {
  const dir = realDeepest(override);
  const guarded = [env.CLAUDE_PROJECT_DIR, cwd].filter((d) => d && path.isAbsolute(d)).map((d) => realDeepest(path.resolve(d)));
  const homeReal = home ? realDeepest(path.resolve(home)) : null;
  for (const g of guarded) {
    // (A working folder that is the home folder, or above it, holds everything: not a project.)
    if (homeReal && within(homeReal, g)) continue;
    if (within(dir, g)) return true;
  }
  for (let cur = dir, i = 0; i < 64; i++) {
    if (homeReal && foldCase(cur) === foldCase(homeReal)) break;
    if (fs.existsSync(path.join(cur, ".git"))) return true;
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return false;
}

export function adRoot({ env = process.env, homedir = os.homedir, cwd = process.cwd() } = {}) {
  const override = env.AD_ROOT;
  if (override && path.isAbsolute(override)) {
    const resolved = path.resolve(override);
    // An AD_ROOT inside the project or a git work tree is ignored (see plantable): ~/.agent-daemon is used.
    if (!plantable(resolved, { env, home: homedir(), cwd })) return resolved;
  }
  return path.join(homedir(), ".agent-daemon");
}

const same = (a, b, platform) => (platform === "win32" ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));

/** Other places older code put ~/.agent-daemon (HOME-based), when they differ from adRoot(). */
export function legacyAdRoots({ env = process.env, homedir = os.homedir, platform = process.platform } = {}) {
  const root = adRoot({ env, homedir });
  const out = [];
  for (const base of [env.HOME, env.USERPROFILE]) {
    if (!base || !path.isAbsolute(base)) continue;
    const p = path.join(base, ".agent-daemon");
    if (!same(p, root, platform) && !out.some((o) => same(o, p, platform))) out.push(p);
  }
  return out;
}

/**
 * A file under ad's root (P7.1a: one state root). A file only an older ad wrote under
 * a HOME-based root (legacyAdRoots) is still found there, until ad writes the new one.
 */
export function statePath(rel, { env = process.env, homedir = os.homedir, platform = process.platform, exists = fs.existsSync } = {}) {
  const main = path.join(adRoot({ env, homedir }), rel);
  if (exists(main)) return main;
  for (const r of legacyAdRoots({ env, homedir, platform })) {
    const p = path.join(r, rel);
    if (exists(p)) return p;
  }
  return main;
}

/** The installed runtime package folder (the one holding package.json). */
export function adPackageRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
}
