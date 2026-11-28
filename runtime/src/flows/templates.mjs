// The run's git lines (plugin-skills-workflows 03 §2.1 "Conventions", "Base snapshot",
// "Workspace setup", "Baseline and rounds"; FD41). One source: the workflow briefs print these,
// the guard's screen (bash-screen.mjs) accepts exactly their shapes, and the tests run them in
// fixture repos with config writes blocked (the macOS sandbox, flows-run CI findings).
//
// Rules every line keeps:
//   - git is anchored with `git -C "<root>"`, never `cd … && git` (FD41);
//   - temp-index lines are `env GIT_INDEX_FILE="<file>" git …`, one per line;
//   - no line writes git config or hooks: settings travel as `-c` on the command line (the
//     snapshot identity pair, `core.hooksPath` for `worktree add`); a sandboxed run can't
//     write `.git/config` (Seatbelt denies it even inside the project);
//   - refs are created only: `update-ref --create-reflog <ref> <sha> ""`;
//   - the snapshot's index is seeded from the real index (base) or HEAD's tree (rounds), so
//     on Git for Windows (core.symlinks=false) a symlink entry keeps its 120000 mode: `git add`
//     never retypes a recorded link as a file there. A mode change (`chmod +x`) can't be seen
//     where core.filemode=false: run diffs on such hosts carry no mode changes (stated in the
//     README; Apply keeps the user's mode).

export const IDENTITY = Object.freeze(["-c", "user.name=flows", "-c", "user.email=flows@invalid"]);
export const DIFF_FLAGS = Object.freeze(["--binary", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/"]);
export const META_DIR = ".flows-meta";

// Windows paths travel with forward slashes (C:/Users/…): git, Git Bash and the screen take them.
const q = (s) => {
  if (/^[A-Za-z]:\\/.test(s)) s = s.replaceAll("\\", "/");
  if (/["\\$`\n\r\0]/.test(s)) throw new Error(`a run path can't hold quotes, backslashes, $, backticks or newlines: ${JSON.stringify(s)}`);
  return `"${s}"`;
};
const sha = (s, what) => {
  if (/^<[A-Z]+>$/.test(s)) return s; // a placeholder in a printed template
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(s)) throw new Error(`${what} must be a full SHA`);
  return s;
};
const refName = (runId, name) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{5,63}$/.test(runId)) throw new Error("bad run id");
  if (!/^(base|end-\d{1,3}|part-\d{1,3}|pre-apply-\d{1,3}|applied-\d{1,3})$/.test(name)) throw new Error(`bad ref name ${name}`);
  return `refs/flows/${runId}/${name}`;
};

/**
 * A run agent's snapshot of its root into refs/flows/<run>/<name> (end-N or part-N).
 * Four lines, run in order; the agent reads each SHA from the previous line's output.
 * → { lines: [string], fill: (tree, commit) => [string] } — `lines` uses <TREE> and <SHA>
 * placeholders for the briefs; `fill` gives the exact lines once the SHAs are known.
 */
export function snapshotLines({ root, meta, runId, name, parent }) {
  const idx = `${meta}/${name}.index`;
  const ref = refName(runId, name);
  sha(parent, "parent");
  const head = [`env GIT_INDEX_FILE=${q(idx)} git -C ${q(root)} read-tree HEAD`, `env GIT_INDEX_FILE=${q(idx)} git -C ${q(root)} add -A -- ':/' ':(exclude,literal)${META_DIR}'`, `env GIT_INDEX_FILE=${q(idx)} git -C ${q(root)} write-tree`];
  const tail = (tree, commit) => [`git -C ${q(root)} ${IDENTITY.join(" ")} commit-tree -p ${parent} -m ${name} ${tree}`, `git -C ${q(root)} update-ref --create-reflog ${ref} ${commit} ""`];
  return { lines: [...head, ...tail("<TREE>", "<SHA>")], fill: (tree, commit) => [...head, ...tail(sha(tree, "tree"), sha(commit, "commit"))] };
}

/** The tester's run.diff line: end-0 → end-N, written into the meta folder. */
export function runDiffLine({ root, meta, from, to }) {
  return `git -C ${q(root)} diff ${DIFF_FLAGS.join(" ")} ${sha(from, "from")} ${sha(to, "to")} > ${q(`${meta}/run.diff`)}`;
}

/** The integrator's lines for one part: refresh W's index for the owned paths, then 3-way. */
export function integrateLines({ root, diff, paths }) {
  const lit = paths.map((p) => {
    if (/['\n\r\0]/.test(p)) throw new Error(`odd path ${JSON.stringify(p)}`);
    return `':(literal)${p}'`;
  });
  return [`git -C ${q(root)} add -- ${lit.join(" ")}`, `git -C ${q(root)} apply --3way --whitespace=nowarn ${q(diff)}`];
}

/**
 * The main thread's base snapshot and workspace lines (after the approval). `T` is the
 * user's top folder, `stateDir` the run's folder under the ad root (holds base.index),
 * `index` the real index path (`git rev-parse --git-path index`), `emptyHooks` an empty folder.
 * `excludes` are literal paths left out (large files, setup links); `worktreesIgnored` false
 * adds the literal exclude for .claude/worktrees.
 */
export function baseLines({ T, stateDir, index, W, emptyHooks, runId, excludes = [], worktreesIgnored = true }) {
  const idx = `${stateDir}/base.index`;
  const ex = [...(worktreesIgnored ? [] : [".claude/worktrees"]), ...excludes].map((p) => {
    if (/['\n\r\0]/.test(p)) throw new Error(`odd path ${JSON.stringify(p)}`);
    return `':(exclude,literal)${p}'`;
  });
  return {
    copyIndex: `cp ${q(index)} ${q(idx)}`,
    add: `env GIT_INDEX_FILE=${q(idx)} git -C ${q(T)} add -A -- ':/'${ex.length ? " " + ex.join(" ") : ""}`,
    writeTree: `env GIT_INDEX_FILE=${q(idx)} git -C ${q(T)} write-tree`,
    commit: (tree) => `git -C ${q(T)} ${IDENTITY.join(" ")} commit-tree -p HEAD -m base ${sha(tree, "tree")}`,
    ref: (commit) => `git -C ${q(T)} update-ref --create-reflog ${refName(runId, "base")} ${sha(commit, "base")} ""`,
    worktree: (base) => `git -C ${q(T)} -c core.hooksPath=${q(emptyHooks)} worktree add --detach ${q(W)} ${sha(base, "base")}`,
  };
}

/** Clean-up after a verified snapshot ref (main thread). */
export const removeWorktreeLine = ({ T, W }) => `git -C ${q(T)} worktree remove --force ${q(W)}`;
