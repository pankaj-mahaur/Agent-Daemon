// flows' one way to run git from package code (plugin-skills-workflows 03 §2.1; flows-f1a plan
// item 3, made normative here): no shell, through safe-spawn's resolved git; every call is
//   git --no-optional-locks -c core.fsmonitor=false -C <dir> <allow-listed subcommand> …
// with GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE / GIT_CONFIG_* and friends dropped from the
// environment (a temp index is passed explicitly), and never a config write: settings travel as
// `-c` (a sandboxed run can't write .git/config). `flows context`, `flows state`, the leak check,
// verify and `flows-apply` all use it; STATUS_ARGS is the hardened status line, the only one.

import { execFileSyncNoShell, resolveGit, resolvedArgv } from "../safe-spawn.mjs";

/** The hardened status line (porcelain v2, NUL-separated, untracked listed, submodules ignored). */
export const STATUS_ARGS = Object.freeze(["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--ignore-submodules=all"]);
export const HARDENED = Object.freeze(["--no-optional-locks", "-c", "core.fsmonitor=false"]);

/** Read-only subcommands: context, state, verify and the leak check. */
export const GIT_READ_ONLY = Object.freeze(["status", "rev-parse", "check-ignore", "ls-tree", "version", "ls-files", "for-each-ref", "log", "cat-file", "hash-object", "diff", "var", "config"]);
/** What `flows-apply` adds (O18): temp-index snapshots, create-only refs, merge-file. */
export const GIT_APPLY_WRITES = Object.freeze(["read-tree", "add", "write-tree", "commit-tree", "update-ref", "merge-file"]);

/** Variables that would point git somewhere else than the project. */
export const GIT_ENV_DROP = Object.freeze(["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_CEILING_DIRECTORIES", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT", "GIT_CONFIG", "GIT_EXTERNAL_DIFF", "GIT_EXEC_PATH"]);

export function cleanGitEnv(env) {
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => !GIT_ENV_DROP.includes(k) && !/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(k)));
  out.GIT_OPTIONAL_LOCKS = "0";
  out.GIT_TERMINAL_PROMPT = "0";
  return out;
}

/**
 * A git runner for one folder. `allow` lists the subcommands it may run (default: read-only);
 * anything else throws before spawning. `hash-object -w` is refused unless "hash-object-w" is
 * allowed. → (args, {indexFile, input, config}) => { status, out: Buffer }
 */
export function gitRunner(dir, { env = process.env, resolve = resolveGit, allow = GIT_READ_ONLY, timeout = 15000 } = {}) {
  let resolved;
  const base = cleanGitEnv(env);
  const run = (args, { indexFile = null, input = undefined, config = [] } = {}) => {
    if (!allow.includes(args[0])) throw new Error(`flows runs no git ${args[0]} here`);
    if (args[0] === "config" && !(args.length === 3 && args[1] === "--get") && !(args.length === 4 && args[1] === "--bool" && args[2] === "--get")) throw new Error("flows reads git config with --get only");
    if (args[0] === "hash-object" && args.includes("-w") && !allow.includes("hash-object-w")) throw new Error("flows runs no git hash-object -w here");
    resolved ??= resolve({ env });
    const cfg = config.flatMap((c) => ["-c", c]);
    const full = [...HARDENED, ...cfg, "-C", dir, ...args];
    const [cmd, argv] = resolvedArgv(resolved, full);
    const e2 = indexFile ? { ...base, GIT_INDEX_FILE: indexFile } : base;
    if (typeof input === "string") input = Buffer.from(input, "utf8");
    try {
      return { status: 0, out: execFileSyncNoShell(cmd, argv, { env: e2, encoding: "buffer", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"], timeout, maxBuffer: 256 * 1024 * 1024 }) };
    } catch (e) {
      if (typeof e.status === "number") return { status: e.status, out: e.stdout ?? Buffer.alloc(0) };
      throw e;
    }
  };
  run.dir = dir;
  return run;
}

/** Run and return trimmed stdout, or throw with the subcommand named. */
export function must(git, args, opts) {
  const r = git(args, opts);
  if (r.status !== 0) throw new Error(`git ${args[0]} failed (exit ${r.status})`);
  return r.out.toString("utf8").replace(/\n$/, "");
}
