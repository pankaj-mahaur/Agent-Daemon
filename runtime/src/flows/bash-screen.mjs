// The run guard's Bash screen (plugin-skills-workflows 03 §2.1 "The run guard", "Bash screen
// details"; FD40, FD41). Screening, not a sandbox: it judges one Bash command line of a run
// agent and returns null (no objection) or the reason it is denied. The leak check backs it.
//
// The rules, in order:
//   - the line must tokenize: no `$` expansion, backticks, subshells, here-docs, process
//     substitution or background `&` (a path spelled with a $VAR is denied, 03 §2.1);
//   - anchoring (FD41): a git line is `git -C "<own root>" …` (each git command), never
//     `cd … && git`; every other line starts `cd "<own root>" && …`; later `cd` only to a
//     relative path that stays inside the root; no pushd/popd/`cd -`;
//   - paths: an absolute path (or `~`, or a drive letter on Windows) must resolve, by the real
//     path of its nearest existing ancestor, inside the run's roots, the meta folder, the OS
//     temp folder or a read-only system/toolchain prefix; a relative path may not climb out
//     of its root with `..`; redirect targets must be writable roots;
//   - git: only allow-listed subcommands and the snapshot templates (templates.mjs), `-C`
//     naming the caller's root as the first option, no second `-C`, no `--git-dir`,
//     `--work-tree`, `GIT_DIR`, `GIT_WORK_TREE`, foreign `GIT_INDEX_FILE`, `-c` other than the
//     identity pair on commit-tree, no `--output`, `--ext-diff`, `--textconv`;
//   - flows' own main-thread verbs (`flows state`, `flows-apply`) are never a run agent's.

import path from "node:path";

/** Thrown by tokenize for constructs the screen never accepts. */
class Refuse extends Error {}

const OPS = ["&&", "||", ";;", ";", "|&", "|", "&", "\n"];

/**
 * Split a Bash line into commands. → [{ words: [{t, quoted}], redirs: [{op, target}], sep }].
 * Throws Refuse on anything it doesn't model (expansions, subshells, here-docs, `&`).
 */
export function tokenize(src) {
  if (typeof src !== "string") throw new Refuse("no command");
  if (src.length > 64 * 1024) throw new Refuse("command too long");
  const cmds = [];
  let words = [];
  let redirs = [];
  let cur = null; // the word being built: { t, quoted }
  let pendingRedir = null;
  let i = 0;
  const endWord = () => {
    if (!cur) return;
    if (pendingRedir) {
      redirs.push({ op: pendingRedir, target: cur.t });
      pendingRedir = null;
    } else words.push(cur);
    cur = null;
  };
  const endCmd = (sep) => {
    endWord();
    if (pendingRedir) throw new Refuse(`redirect ${pendingRedir} has no target`);
    if (words.length || redirs.length) cmds.push({ words, redirs, sep });
    else if (sep !== "\n" && sep !== null) throw new Refuse(`empty command before ${JSON.stringify(sep)}`);
    words = [];
    redirs = [];
  };
  const add = (c, quoted = false) => {
    cur ??= { t: "", quoted: false };
    cur.t += c;
    if (quoted) cur.quoted = true;
  };
  while (i < src.length) {
    const c = src[i];
    if (c === "'") {
      const j = src.indexOf("'", i + 1);
      if (j < 0) throw new Refuse("unterminated quote");
      cur ??= { t: "", quoted: true };
      cur.quoted = true;
      cur.t += src.slice(i + 1, j);
      i = j + 1;
      continue;
    }
    if (c === '"') {
      cur ??= { t: "", quoted: true };
      cur.quoted = true;
      i++;
      for (;;) {
        if (i >= src.length) throw new Refuse("unterminated quote");
        const d = src[i];
        if (d === '"') break;
        if (d === "$" || d === "`") throw new Refuse("expansion ($ or `) inside quotes");
        if (d === "\\" && i + 1 < src.length && '"\\$`\n'.includes(src[i + 1])) {
          if (src[i + 1] !== "\n") cur.t += src[i + 1];
          i += 2;
          continue;
        }
        cur.t += d;
        i++;
      }
      i++;
      continue;
    }
    if (c === "\\") {
      if (src[i + 1] === "\n") {
        i += 2;
        continue;
      }
      if (i + 1 >= src.length) throw new Refuse("trailing backslash");
      add(src[i + 1], true);
      i += 2;
      continue;
    }
    if (c === "$" || c === "`") throw new Refuse("expansion ($ or `)");
    if (c === "(" || c === ")") throw new Refuse("subshell or grouping");
    if (c === "#" && !cur) {
      const j = src.indexOf("\n", i);
      i = j < 0 ? src.length : j;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      endWord();
      i++;
      continue;
    }
    if (c === "<" || c === ">" || (c === "&" && src[i + 1] === ">")) {
      if (src.startsWith("<<", i)) throw new Refuse("here-document");
      if (src.startsWith("<(", i) || src.startsWith(">(", i)) throw new Refuse("process substitution");
      // a bare fd number glued to the operator (2>) is part of the operator
      let fd = "";
      if (cur && !cur.quoted && /^\d+$/.test(cur.t)) {
        fd = cur.t;
        cur = null;
      } else endWord();
      let op = fd;
      if (c === "&") {
        op += "&>";
        i += 2;
        if (src[i] === ">") (op += ">"), i++;
      } else {
        op += c;
        i++;
        if (c === ">" && (src[i] === ">" || src[i] === "|")) (op += src[i]), i++;
      }
      if (src[i] === "&") {
        // fd duplication: 2>&1, >&2, <&0, 2>&- (no path)
        const m = /^&(\d+|-)/.exec(src.slice(i));
        if (!m) throw new Refuse("odd redirection");
        i += m[0].length;
        continue;
      }
      pendingRedir = op;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (op) {
      if (op === "&" || op === ";;" || op === "|&") throw new Refuse(op === "&" ? "background job (&)" : `operator ${op}`);
      endCmd(op);
      i += op.length;
      continue;
    }
    add(c);
    i++;
  }
  endCmd(null);
  return cmds;
}

// ---------------------------------------------------------------- paths

const SYSTEM_READ_POSIX = ["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/stdin", "/dev/zero", "/dev/urandom", "/usr", "/bin", "/sbin", "/lib", "/lib64", "/opt", "/etc", "/nix", "/System", "/Library", "/Applications"];
const SYSTEM_WRITE_POSIX = ["/dev/null", "/dev/stdout", "/dev/stderr"];

/**
 * The context a screen needs; built by guard.mjs from the run pointer.
 * @typedef {{ writeRoots: string[], readRoots: string[], meta: string|null, tmp: string|null,
 *   home: string, platform: string, runId: string, real: (p: string) => string,
 *   toolchain: string[] }} ScreenCtx
 */

/** Is `child` equal to or inside `parent` (both absolute, normalised)? */
export function inside(child, parent, platform = process.platform) {
  const p = platform === "win32" ? path.win32 : path.posix;
  const fold = (s) => (platform === "win32" || platform === "darwin" ? s.toLowerCase() : s);
  const c = fold(p.normalize(child));
  const r = fold(p.normalize(parent)).replace(/[\\/]+$/, "");
  if (c === r) return true;
  return c.startsWith(r + p.sep) || (platform === "win32" && c.startsWith(r + "/"));
}

/** Devices a line may name on any host (Git Bash keeps the POSIX spellings on Windows). */
const DEVICES = ["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/stdin", "/dev/zero", "/dev/urandom"];

/** Resolve a word that names an absolute path (or ~, or a drive letter), else null. */
export function absoluteOf(word, ctx) {
  const p = ctx.platform === "win32" ? path.win32 : path.posix;
  if (DEVICES.includes(word)) return word;
  if (word === "~" || word.startsWith("~/")) return p.resolve(ctx.home, word.slice(2) || ".");
  if (/^~[^/]/.test(word)) return { bad: "a ~user path" };
  if (/^[A-Za-z]:[\\/]/.test(word) || word.startsWith("\\\\")) {
    if (ctx.platform !== "win32") return { bad: "a drive-letter path" };
    if (word.startsWith("\\\\?\\") || word.startsWith("\\\\.\\")) return { bad: "a device path" };
    return p.resolve(word);
  }
  if (word.startsWith("/")) {
    if (ctx.platform === "win32") {
      // Git Bash: /c/x is C:\x; any other /x is inside Git's own install (/usr, /etc, /tmp…),
      // which the screen can't map: kept as spelled, readable, never a write target.
      const m = /^\/([A-Za-z])(\/.*)?$/.exec(word);
      if (m) return p.resolve(`${m[1].toUpperCase()}:\\`, (m[2] ?? "/").slice(1));
      if (word.startsWith("//")) return { bad: "a UNC path" };
      return word;
    }
    return p.resolve(word);
  }
  return null;
}

const within = (abs, list, ctx) => list.some((r) => r && inside(abs, r, ctx.platform));

export function judgeAbsolute(abs, { write }, ctx) {
  if (DEVICES.includes(abs)) return write && !["/dev/null", "/dev/stdout", "/dev/stderr"].includes(abs) ? `a write to ${abs}` : null;
  if (ctx.platform === "win32" && abs.startsWith("/")) return write ? `a write to ${JSON.stringify(abs)} (a Git Bash system path) is outside the run's roots` : null;
  const real = ctx.real(abs);
  const own = [...ctx.writeRoots, ctx.meta].filter(Boolean);
  if (within(real, own, ctx)) return null;
  if (!write && within(real, ctx.readRoots, ctx)) return null;
  // The user's tree and the common git folder are judged by the roots alone: a repo that
  // lives under the OS temp folder (CI) or a toolchain prefix gets no allowance from it.
  const protectedHit = within(real, ctx.protect ?? [], ctx) || within(abs, ctx.protect ?? [], ctx);
  if (protectedHit) return `${write ? "a write to" : "the path"} ${JSON.stringify(abs)} is in the user's tree, outside the run's roots`;
  if (ctx.tmp && within(real, [ctx.tmp], ctx)) return null;
  if (ctx.platform !== "win32") {
    if (write ? SYSTEM_WRITE_POSIX.includes(abs) : SYSTEM_READ_POSIX.some((s) => inside(abs, s, "linux")) && !within(abs, [ctx.home], ctx)) return null;
  } else if (!write && /^[A-Za-z]:\\(Program Files( \(x86\))?|Windows)\\/i.test(abs)) return null;
  if (!write && within(abs, ctx.toolchain, ctx)) return null;
  return `${write ? "a write to" : "the path"} ${JSON.stringify(abs)} is outside the run's roots`;
}

const climbs = (word) => word.split(/[\\/,{}=:]/).includes("..");

/** Check every path-looking piece of a word. `cwd` is the anchored folder (null: none). */
function judgeWord(word, { write = false, cwd }, ctx) {
  const pieces = [word];
  const eq = word.indexOf("=");
  if (eq > 0) pieces.push(word.slice(eq + 1)); // --opt=/x, VAR=/x
  for (const piece of pieces) {
    const abs = absoluteOf(piece, ctx);
    if (abs && typeof abs === "object") return `${abs.bad} (${JSON.stringify(piece)})`;
    if (abs) {
      const why = judgeAbsolute(abs, { write }, ctx);
      if (why) return why;
      continue;
    }
    if (climbs(piece)) {
      if (!cwd) return `the relative path ${JSON.stringify(piece)} climbs with ..`;
      const p = ctx.platform === "win32" ? path.win32 : path.posix;
      const target = p.resolve(cwd, piece.replace(/[,{}]/g, "/"));
      const why = judgeAbsolute(target, { write }, ctx);
      if (why) return `the relative path ${JSON.stringify(piece)} climbs out of its root`;
    }
  }
  return null;
}

// ---------------------------------------------------------------- git

/** Read-only git subcommands a run agent may run inside its root (03 §2.1). */
export const GIT_READ = Object.freeze(["status", "diff", "log", "show", "ls-files", "ls-tree", "rev-parse", "cat-file", "grep", "diff-tree", "merge-base", "check-ignore", "for-each-ref", "show-ref", "blame", "shortlog", "hash-object", "count-objects", "var", "version"]);
/** Subcommands allowed only in their template shape (templates.mjs). */
export const GIT_TEMPLATE = Object.freeze(["apply", "add", "read-tree", "write-tree", "commit-tree", "update-ref"]);

export const IDENTITY_PAIR = Object.freeze(["user.name=flows", "user.email=flows@invalid"]);
const BAD_OPTS = [/^--output(=|$)/, /^--ext-diff$/, /^--textconv$/, /^-O/, /^--open-files-in-pager/, /^--exec-path/, /^--upload-pack/, /^--receive-pack/];

const gitName = (w) => /(^|[\\/])git(\.exe)?$/i.test(w);
const isAssign = (w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w);

/** Peel `env`, `timeout N`, `nice`, `time`, `nohup`, `command` and leading assignments. */
function unwrap(words) {
  const assigns = [];
  let i = 0;
  for (;;) {
    const w = words[i]?.t;
    if (w === undefined) break;
    if (isAssign(w)) (assigns.push(w), i++);
    else if (w === "env" || w === "nohup" || w === "time" || w === "command") {
      i++;
      while (words[i] && /^-/.test(words[i].t)) {
        if (/^-(i|u|S|C|-unset|-chdir|-split-string|-ignore-environment)/.test(words[i].t)) return { refuse: `env ${words[i].t}` };
        i++;
      }
    } else if (w === "timeout") {
      i++;
      while (words[i] && /^-/.test(words[i].t)) i++;
      i++; // the duration
    } else if (w === "nice") {
      i++;
      if (words[i]?.t === "-n") i += 2;
      else if (/^-\d+$/.test(words[i]?.t ?? "")) i++;
    } else break;
  }
  return { assigns, argv: words.slice(i).map((w) => w.t) };
}

const REF_NAME = (runId) => new RegExp(`^refs/flows/${runId.replace(/[^A-Za-z0-9-]/g, "")}/(end-\\d{1,3}|part-\\d{1,3})$`);
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** Screen one git command (argv starts at `git`). → reason or null. */
function screenGit(argv, assigns, ctx) {
  for (const a of assigns) {
    const name = a.slice(0, a.indexOf("="));
    if (name === "GIT_INDEX_FILE") {
      const v = a.slice(a.indexOf("=") + 1);
      const abs = absoluteOf(v, ctx);
      if (!abs || typeof abs === "object" || !ctx.meta || !inside(ctx.real(abs), ctx.meta, ctx.platform)) return "GIT_INDEX_FILE must name a file in the run's meta folder";
    } else if (/^GIT_/.test(name)) return `${name} is never set on a run's git line`;
  }
  let i = 1;
  if (argv[i] !== "-C") return 'a git line starts `git -C "<its root>"` (FD41)';
  const root = argv[i + 1];
  const abs = root && absoluteOf(root, ctx);
  if (!abs || typeof abs === "object") return "`-C` must name the caller's root by its absolute path";
  const realRoot = ctx.real(abs);
  const same = (r) => inside(realRoot, r, ctx.platform) && inside(r, realRoot, ctx.platform);
  const writable = ctx.writeRoots.some(same);
  const readable = !writable && ctx.readRoots.some(same);
  if (!writable && !readable) return `\`-C ${root}\` names a folder that isn't this run's root`;
  i += 2;
  const cfg = [];
  while (argv[i]?.startsWith("-")) {
    const o = argv[i];
    if (o === "-C" || o.startsWith("--git-dir") || o.startsWith("--work-tree") || o.startsWith("--namespace") || o === "--bare") return `git ${o} is never allowed on a run's line`;
    if (o === "-c") {
      cfg.push(argv[i + 1]);
      i += 2;
      continue;
    }
    if (o === "--no-pager" || o === "--no-optional-locks" || o === "--literal-pathspecs" || o === "--no-replace-objects") {
      i++;
      continue;
    }
    return `git option ${o} is not allowed before the subcommand`;
  }
  const sub = argv[i];
  const rest = argv.slice(i + 1);
  if (!sub) return "git without a subcommand";
  if (cfg.length && !(sub === "commit-tree" && cfg.length === 2 && cfg[0] === IDENTITY_PAIR[0] && cfg[1] === IDENTITY_PAIR[1])) return "git -c is allowed only as the snapshot identity pair on commit-tree";
  for (const r of rest) if (BAD_OPTS.some((re) => re.test(r))) return `git ${sub} ${r} is not allowed`;
  const indexInMeta = assigns.some((a) => a.startsWith("GIT_INDEX_FILE="));
  if (readable && !writable && !GIT_READ.includes(sub)) return `the root ${root} is read-only for this run: git ${sub} is not allowed`;
  if (GIT_READ.includes(sub)) {
    if (sub === "hash-object" && rest.some((r) => r === "-w" || r.startsWith("--write"))) return "git hash-object -w writes objects";
    return null;
  }
  switch (sub) {
    case "apply":
      if (rest.some((r) => /^--(unsafe-paths|directory)/.test(r))) return "git apply --unsafe-paths/--directory is not allowed";
      return null;
    case "add":
      // W's own index (owned paths before a 3-way apply), or the snapshot template on a temp index
      if (rest.some((r) => /^(-f|--force|--chmod|-N|--intent-to-add|-e|--edit|-p|--patch|-i|--interactive)/.test(r))) return "git add with that option is not allowed";
      return null;
    case "read-tree":
      if (!indexInMeta) return "git read-tree runs only on a temp index (GIT_INDEX_FILE in the meta folder)";
      if (rest.length !== 1 || !(rest[0] === "HEAD" || SHA.test(rest[0]) || REF_NAME(ctx.runId).test(rest[0]) || /^refs\/flows\/[^/]+\/base$/.test(rest[0]))) return "git read-tree takes one tree (HEAD, a SHA or a run ref)";
      if (rest[0].startsWith("refs/flows/") && !rest[0].startsWith(`refs/flows/${ctx.runId}/`)) return "another run's ref";
      return null;
    case "write-tree":
      if (!indexInMeta) return "git write-tree runs only on a temp index";
      if (rest.length) return "git write-tree takes no arguments here";
      return null;
    case "commit-tree": {
      if (cfg.length !== 2) return "git commit-tree needs the snapshot identity pair (-c user.name=flows -c user.email=flows@invalid)";
      // commit-tree [-p <parent>]... -m <msg> <tree>
      let j = 0;
      let tree = null;
      while (j < rest.length) {
        if (rest[j] === "-p" && rest[j + 1] && (SHA.test(rest[j + 1]) || rest[j + 1] === "HEAD" || rest[j + 1].startsWith(`refs/flows/${ctx.runId}/`))) j += 2;
        else if (rest[j] === "-m" && rest[j + 1] !== undefined && /^[\w .:-]{0,80}$/.test(rest[j + 1])) j += 2;
        else if (!tree && SHA.test(rest[j])) (tree = rest[j]), j++;
        else return `git commit-tree argument ${JSON.stringify(rest[j])} is not in the template`;
      }
      return tree ? null : "git commit-tree needs a tree SHA";
    }
    case "update-ref": {
      // the create-only template: update-ref --create-reflog <ref> <sha> ""
      const [flag, ref, sha, old, ...more] = rest;
      if (flag !== "--create-reflog" || !REF_NAME(ctx.runId).test(ref ?? "") || !SHA.test(sha ?? "") || old !== "" || more.length) return 'git update-ref only as `update-ref --create-reflog refs/flows/<this run>/<end-N|part-N> <sha> ""`';
      return null;
    }
    default:
      return `git ${sub} is not allowed in a run (allowed: ${[...GIT_READ.slice(0, 9), ...GIT_TEMPLATE].join(", ")}, …)`;
  }
}

// ---------------------------------------------------------------- the screen

const SHELLS = /(^|[\\/])(ba|z|da|k|c|tc|fi)?sh(\.exe)?$/i;
const NEVER = new Set(["eval", "exec", "source", ".", "sudo", "su", "doas", "xargs", "pushd", "popd", "builtin", "trap", "alias", "export", "unset", "declare", "typeset", "set", "shopt", "enable", "chroot", "osascript"]);
const PIPE_FILTERS = new Set(["head", "tail", "wc", "sort", "uniq", "cut", "grep", "tr", "cat", "sed", "awk", "jq", "less", "more"]);
const FLOWS_MAIN_ONLY = /(^|[\\/])flows-(apply|state)(\.(c?m?js|cmd|sh))?$/i;

/**
 * Screen one Bash line of a run agent. → null when allowed, else the reason.
 * @param {string} command
 * @param {ScreenCtx} ctx
 */
export function screenBash(command, ctx) {
  let cmds;
  try {
    cmds = tokenize(command);
  } catch (e) {
    if (e instanceof Refuse) return e.message;
    throw e;
  }
  if (!cmds.length) return null;
  const p = ctx.platform === "win32" ? path.win32 : path.posix;
  const parsed = cmds.map((c) => ({ ...c, ...unwrap(c.words) }));
  for (const c of parsed) if (c.refuse) return c.refuse;
  const isGit = (c) => c.argv.length && gitName(c.argv[0]);
  const hasGit = parsed.some(isGit);
  const first = parsed[0];
  let cwd = null;
  let anchor = null;
  let anchorReadOnly = false;
  if (hasGit) {
    if (first.argv[0] === "cd") return "`cd … && git` can't be approved: use `git -C \"<its root>\" …` (FD41)";
    // every command is git, except read-only filters after a pipe
    for (let k = 0; k < parsed.length; k++) {
      const c = parsed[k];
      if (isGit(c)) continue;
      const afterPipe = k > 0 && parsed[k - 1].sep === "|";
      if (!afterPipe || !PIPE_FILTERS.has(c.argv[0]) || c.assigns.length) return "a git line holds only `git -C` commands (and read-only filters after a pipe)";
    }
  } else {
    if (first.argv[0] !== "cd" || first.argv.length !== 2 || first.redirs.length || first.assigns.length) return 'a line starts `cd "<its root>" && …` (FD41)';
    const abs = absoluteOf(first.argv[1], ctx);
    if (!abs || typeof abs === "object") return "the `cd` anchor must name the root by its absolute path";
    const real = ctx.real(abs);
    const roots = [...ctx.writeRoots, ...(ctx.meta ? [ctx.meta] : [])];
    const exact = (list) => list.find((r) => inside(real, r, ctx.platform) && inside(r, real, ctx.platform));
    const w = exact(roots);
    const r = !w && exact(ctx.readRoots);
    if (!w && !r) return `\`cd ${first.argv[1]}\` is not this run's root`;
    if (r) anchorReadOnly = true;
    if (parsed.length > 1 && first.sep !== "&&") return "the anchor is followed by `&&`";
    cwd = real;
    anchor = real;
    if (anchorReadOnly && parsed.length > 1) return "a read-only root takes git read lines only";
  }
  for (let k = hasGit ? 0 : 1; k < parsed.length; k++) {
    const c = parsed[k];
    const argv0 = c.argv[0];
    for (const a of c.assigns) if (/^GIT_/.test(a) && !isGit(c)) return `${a.slice(0, a.indexOf("="))} is never set on a run's line`;
    if (argv0 === undefined) {
      if (c.assigns.length) return "a bare assignment";
    } else {
      if (NEVER.has(argv0)) return `\`${argv0}\` is not allowed on a run's line`;
      if (SHELLS.test(argv0) && c.argv.some((a) => /^-[a-z]*c/.test(a))) return "a nested shell (sh -c) hides its command";
      if (FLOWS_MAIN_ONLY.test(argv0) || (c.argv.some((a) => /(^|[\\/])flows\.mjs$/.test(a)) && c.argv.some((a) => a === "state" || a === "apply" || a === "undo"))) return "flows state and flows-apply are the main thread's, never a run agent's";
      if (/(^|[\\/])find$/.test(argv0) && c.argv.some((a) => /^-(exec|execdir|ok|okdir)$/.test(a))) return "find -exec runs commands the screen can't see";
      if (argv0 === "cd") {
        if (c.argv.length !== 2 || c.argv[1] === "-" || absoluteOf(c.argv[1], ctx)) return "a later `cd` may only name a relative folder inside the root";
        const next = p.resolve(cwd, c.argv[1]);
        if (!inside(ctx.real(next), anchor, ctx.platform)) return `\`cd ${c.argv[1]}\` leaves the root`;
        cwd = next;
        continue;
      }
      if (isGit(c)) {
        const why = screenGit(c.argv, c.assigns, ctx);
        if (why) return why;
      }
    }
    const args = isGit(c) ? c.argv.slice(3) : c.argv;
    for (const a of args) {
      const why = judgeWord(a, { cwd: cwd ?? (isGit(c) ? absoluteOf(c.argv[2], ctx) : null) }, ctx);
      if (why) return why;
    }
    for (const r of c.redirs) {
      const write = r.op.includes(">");
      const abs = absoluteOf(r.target, ctx);
      if (abs && typeof abs === "object") return abs.bad;
      const base = cwd ?? (isGit(c) ? absoluteOf(c.argv[2], ctx) : null);
      if (!abs && !base) return "a redirect to a relative path on an unanchored line";
      const target = abs ?? p.resolve(base, r.target);
      const why = judgeAbsolute(target, { write }, ctx);
      if (why) return why;
    }
  }
  return null;
}
