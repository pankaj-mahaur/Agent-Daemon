// git for the anchor job (G2.2): read-only, offline, from the trusted git path through
// safe-spawn, with the same hardening as the recall context job (recall-context-git.mjs):
// no GIT_* from outside, no lazy fetch, no prompts, no optional locks, no fsmonitor, no
// transport. Only plumbing that runs no repository-configured program: rev-parse,
// diff --name-status (no textconv, no external diff), ls-tree, cat-file --batch (no filters).

import path from "node:path";
import { execFileSyncNoShell } from "../../safe-spawn.mjs";
import { trustedGit } from "../git-tracked.mjs";
import { gitArgs, gitEnv } from "../recall-context-git.mjs";

const MAX_BUFFER = 64 * 1024 * 1024;

/**
 * A runner for one repository root: (args, input?) → stdout Buffer, or null on any failure.
 * @param {string} root
 * @param {{timeoutMs?: number, git?: string|null}} [o]
 */
export function gitRunner(root, { timeoutMs = 20_000, git = trustedGit() } = {}) {
  return (args, input) => {
    if (!git) return null;
    try {
      return execFileSyncNoShell(git, gitArgs(root, args), {
        input: input ?? undefined,
        timeout: timeoutMs,
        maxBuffer: MAX_BUFFER,
        stdio: [input == null ? "ignore" : "pipe", "pipe", "ignore"],
        env: { ...gitEnv(), GIT_CEILING_DIRECTORIES: path.dirname(root) },
      });
    } catch {
      return null;
    }
  };
}

const text = (b) => (b == null ? null : b.toString("utf8"));

/** HEAD's commit id, or null (no commits, not a repository). */
export function headOf(run) {
  const out = text(run(["rev-parse", "--verify", "-q", "HEAD^{commit}"]))?.trim();
  return out && /^[0-9a-f]{40,64}$/.test(out) ? out : null;
}

/** Whether a commit is in the object store (a shallow clone or rewritten history may lack it). */
export function hasCommit(run, sha) {
  return Boolean(sha) && run(["cat-file", "-e", `${sha}^{commit}`]) !== null;
}

/**
 * One rename-aware diff between two commits.
 * → {renamed: Map<old, new>, modified: Set, deleted: Set, added: Set} or null.
 */
export function diffTrees(run, from, to) {
  const out = text(run(["diff", "--no-ext-diff", "--no-textconv", "--name-status", "-M", "-l0", "-z", from, to, "--"]));
  if (out === null) return null;
  const parts = out.split("\0").filter(Boolean);
  const d = { renamed: new Map(), modified: new Set(), deleted: new Set(), added: new Set() };
  for (let i = 0; i < parts.length; ) {
    const st = parts[i++];
    if (st[0] === "R" || st[0] === "C") {
      const a = parts[i++];
      const b = parts[i++];
      if (st[0] === "R") d.renamed.set(a, b);
      d.added.add(b);
    } else {
      const p = parts[i++];
      if (st === "D") d.deleted.add(p);
      else if (st === "A") d.added.add(p);
      else d.modified.add(p); // M, T
    }
  }
  return d;
}

/** Every file path in a commit's tree. */
export function listTree(run, commit) {
  const out = text(run(["ls-tree", "-r", "-z", "--name-only", commit]));
  return out === null ? null : out.split("\0").filter(Boolean);
}

/**
 * Many objects in one `git cat-file --batch`: specs like "<commit>:<path>".
 * → Map<spec, {oid, text}> (missing specs are left out), or null when git failed.
 */
export function catBatch(run, specs) {
  const out = new Map();
  if (!specs.length) return out;
  for (const s of specs) if (/[\n\r]/.test(s)) return out; // a newline would split the request
  const buf = run(["cat-file", "--batch"], specs.join("\n") + "\n");
  if (!buf) return null;
  let off = 0;
  for (const spec of specs) {
    const nl = buf.indexOf(10, off);
    if (nl < 0) break;
    const head = buf.subarray(off, nl).toString("utf8");
    off = nl + 1;
    if (head.endsWith(" missing") || head.endsWith(" ambiguous")) continue;
    const [oid, type, sizeText] = head.split(" ");
    const size = Number(sizeText);
    if (!Number.isFinite(size)) break;
    if (type === "blob") out.set(spec, { oid, text: buf.subarray(off, off + size).toString("utf8") });
    off += size + 1;
  }
  return out;
}
