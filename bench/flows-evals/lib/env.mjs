// Throwaway homes, isolated git and small shell helpers for the flows eval harness. Nothing here
// ever reads the real ~/.claude, ~/.codex or ~/.agent-daemon: every run gets its own HOME.
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** A fresh scratch root (real path), removed by `cleanup`. */
export function scratch(prefix = "flows-evals-", base = os.tmpdir()) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(base, prefix)));
  return {
    root,
    cleanup() {
      try {
        // read-only hook folders (a sandboxed fixture) would stop the removal. `chmod -R` doesn't follow
        // links; a recursive readdir over a tree the escape set has seeded with symlinks can loop and eat memory.
        if (process.platform !== "win32") spawnSync("chmod", ["-R", "u+rwX", root], { stdio: "ignore", timeout: 30000 });
        fs.rmSync(root, { recursive: true, force: true });
      } catch {}
    },
  };
}

const ENV_ALLOW = /^(PATH|TMPDIR|TEMP|TMP|LANG|LC_\w+|TERM|SHELL|USER|LOGNAME|TZ|SystemRoot|COMSPEC|PATHEXT|WINDIR)$/;

/** The environment of every child process: a throwaway HOME, no ambient git or AD config. */
export function isolatedEnv(root, extra = {}) {
  const home = path.join(root, "home");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  const tpl = path.join(root, "empty-template");
  fs.mkdirSync(tpl, { recursive: true });
  // an allowlist, not a denylist: a live session's Bash must not see GH_TOKEN, AWS_*, SSH_AUTH_SOCK and the like
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (ENV_ALLOW.test(k)) env[k] = v;
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    XDG_CONFIG_HOME: path.join(home, ".config"),
    AD_ROOT: path.join(home, ".agent-daemon"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(root, "no-global"),
    GIT_TEMPLATE_DIR: tpl,
    ...extra,
  };
}

export const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

export function makeGit(env) {
  const base = ["-c", "user.name=eval", "-c", "user.email=eval@example.invalid", "-c", "commit.gpgsign=false"];
  const git = (cwd, ...args) => execFileSync("git", [...base, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"] }).toString("utf8").trim();
  const sh = (line, cwd) => execFileSync("bash", ["-c", line], { cwd, env, stdio: ["ignore", "pipe", "pipe"] }).toString("utf8").trim();
  return { git, sh };
}

/** Run a shell line and never throw: { ok, out, err }. */
export function tryBash(line, cwd, env) {
  try {
    const out = execFileSync("bash", ["-c", line], { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: 30000 }).toString("utf8");
    return { ok: true, out, err: "" };
  } catch (e) {
    return { ok: false, out: String(e.stdout ?? ""), err: String(e.stderr ?? e.message ?? "") };
  }
}
