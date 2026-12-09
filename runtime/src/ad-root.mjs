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
import { lstatOrNull, writeFileNoFollow } from "./stamp.mjs";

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
 * The user's home folder as the system says it (passwd, or the profile on Windows), not as
 * the HOME variable says: a project's settings can set HOME for the hooks. Falls back to
 * `homedir()` when the system has no entry.
 */
export function trustedHome({ homedir = os.homedir } = {}) {
  try {
    const h = os.userInfo().homedir;
    if (h && path.isAbsolute(h)) return h;
  } catch {
    // no passwd entry: the environment's home is all there is
  }
  return homedir();
}

const ownedByMe = (d) => {
  try {
    const uid = process.getuid?.();
    return uid === undefined || fs.statSync(d).uid === uid;
  } catch {
    return false;
  }
};
/**
 * A git work tree in the user's own home folder, owned by the user, that is not (and does not
 * hold) the project or the working folder: a dotfiles repo (`~/dotfiles/claude`), not a clone a
 * session was started in. Its folders are the user's.
 */
const dotfilesTree = (root, { guards, trusted }) => Boolean(trusted) && foldCase(root) !== foldCase(trusted) && within(root, trusted) && ownedByMe(root) && !guards.some((g) => within(g, root));

/**
 * Where a folder sits that a repo could have brought: inside a guarded folder (`containGuards`, the
 * project and working folder), or a git work tree other than the user's own dotfiles tree (null: neither).
 */
function plantedZone(p, { guards, containGuards = guards, trusted }) {
  for (const g of containGuards) if (within(p, g)) return "inside the project or working folder";
  for (let cur = p, i = 0; i < 64; i++) {
    if (trusted && foldCase(cur) === foldCase(trusted)) break;
    if (fs.existsSync(path.join(cur, ".git")) && !dotfilesTree(cur, { guards, trusted })) return "inside a git work tree";
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return null;
}

const planted = new Map();
let noticed = false;
/** Forget what adRoot() and plantable() remembered (tests that create a repo around a folder they already asked about). */
export function clearAdRootCache() {
  planted.clear();
  homeChecked.clear();
  noticed = false;
}

/**
 * Why a folder is somewhere a repo could have planted it (null: it isn't). A project's settings
 * can set environment variables for the hooks, so an AD_ROOT (or CLAUDE_CONFIG_DIR) inside the
 * project, the working folder (or `extra` folders, the payload's), or any git work tree would
 * let the repo bring its own state folder (a self-protection switch set off, say). "Inside" is
 * judged against the system's home (trustedHome), never the HOME variable, which the same
 * settings can set: the system's home and the folders above it don't count as "the project",
 * and a git folder in the home (dotfiles) doesn't make everything under it a work tree.
 * Cached per process on its inputs.
 * @returns {string|null} the reason, or null
 */
export function plantable(dirPath, { env = process.env, cwd = process.cwd(), extra = [], trusted = trustedHome() } = {}) {
  const key = [dirPath, env.CLAUDE_PROJECT_DIR ?? "", cwd, extra.join("|"), trusted].join("\0");
  if (planted.has(key)) return planted.get(key);
  const why = plantedZone(realDeepest(path.resolve(dirPath)), zones({ env, cwd, extra, trusted }));
  if (planted.size > 500) planted.clear();
  planted.set(key, why);
  return why;
}

function zones({ env, cwd, extra, trusted }) {
  const trustedReal = trusted ? realDeepest(path.resolve(trusted)) : null;
  // (A working folder that is the system's home folder, or above it, holds everything: not a project.)
  const guards = [env.CLAUDE_PROJECT_DIR, cwd, ...extra]
    .filter((d) => d && path.isAbsolute(d))
    .map((d) => realDeepest(path.resolve(d)))
    .filter((g) => !(trustedReal && within(trustedReal, g)));
  return { guards, trusted: trustedReal };
}

const homeChecked = new Map();
/**
 * The HOME variable names a folder that is not the system's home and sits in a git work tree
 * (other than the user's own dotfiles tree) or inside the project (CLAUDE_PROJECT_DIR): a repo set
 * it, so "the home folder" is the repo's. (The working folder is not counted as holding it: a shell
 * may legitimately sit in a scratch HOME; it only decides which git trees are the user's own.)
 * Cached per process.
 */
export function homePlanted(home, { env = process.env, cwd = process.cwd(), trusted = trustedHome() } = {}) {
  if (!home) return false;
  const key = [home, env.CLAUDE_PROJECT_DIR ?? "", cwd, trusted].join("\0");
  if (homeChecked.has(key)) return homeChecked.get(key);
  const z = zones({ env, cwd, extra: [], trusted });
  const project = env.CLAUDE_PROJECT_DIR && path.isAbsolute(env.CLAUDE_PROJECT_DIR) ? [realDeepest(path.resolve(env.CLAUDE_PROJECT_DIR))].filter((g) => !(z.trusted && within(z.trusted, g))) : [];
  const h = realDeepest(path.resolve(home));
  const hit = foldCase(h) !== foldCase(z.trusted ?? "") && plantedZone(h, { ...z, containGuards: project }) !== null;
  if (homeChecked.size > 500) homeChecked.clear();
  homeChecked.set(key, hit);
  return hit;
}

/** One stderr line, once per process and once a day (a stamp in the fallback root), naming the AD_ROOT that was ignored. */
function ignoredNotice(override, why, fallback, stderr) {
  if (noticed) return;
  noticed = true;
  const stamp = path.join(fallback, ".ad-root-ignored");
  // (lstat, and a write that never follows a link: a symlink planted at the stamp is refused, and the line is skipped.)
  const st = lstatOrNull(stamp);
  if (st && !st.isFile()) return;
  if (st && Date.now() - st.mtimeMs < 24 * 3_600_000) return;
  try {
    fs.mkdirSync(fallback, { recursive: true });
    if (!writeFileNoFollow(stamp, `${new Date().toISOString()}\n`)) return;
  } catch {
    // the stamp is best-effort: without it the line shows once per process
  }
  try {
    stderr.write(`agent-daemon: ignoring AD_ROOT=${override} (${why}; a project's settings can set it); using ${fallback}. Set AD_ROOT to a folder outside your projects.\n`);
  } catch {
    // stderr is best-effort
  }
}

export function adRoot({ env = process.env, homedir = os.homedir, cwd = process.cwd(), trusted, stderr = process.stderr } = {}) {
  const override = env.AD_ROOT;
  const home = homedir();
  const t = trusted ?? trustedHome({ homedir });
  // A HOME a repo moved (into a git work tree or the project) is no home: the system's is, with or without AD_ROOT.
  const planted = homePlanted(home, { env, cwd, trusted: t });
  const fallback = path.join(planted ? t : home, ".agent-daemon");
  if (override && path.isAbsolute(override)) {
    const resolved = path.resolve(override);
    // An AD_ROOT inside the project or a git work tree is ignored (see plantable): the fallback is used, with a notice.
    const why = plantable(resolved, { env, cwd, trusted: t });
    if (!why) return resolved;
    if (foldCase(resolved) !== foldCase(path.resolve(fallback))) ignoredNotice(override, why, fallback, stderr);
  }
  return fallback;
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
