// Personal sync through a private git repo (MCP platform plan G3.3): automates L8's
// `learnings export` and `learnings import` between your own machines.
//
//   push  exportNotes (accepted notes only, redacted, secret-screened: learnings-file.mjs)
//         → <repo>/learnings/<name>/<machine>.json → commit → push
//   pull  fetch → every other machine's file under learnings/<name>/ → importNotes, so each
//         note waits for review (pending or held back), never accepted (D3)
//
// Each machine writes only its own file, so two machines never conflict. The clone under
// <ad root>/sync/repo is a cache ad owns: it is reset to the remote before every push and
// pull. Git runs in the ad runtime only (D2): never shell, no prompts, no credentials kept.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { adRoot } from "../ad-root.mjs";
import { resolveGit } from "../safe-spawn.mjs";
import { redactSecrets } from "../security/secret-patterns.mjs";
import { buildFile, exportNotes, importNotes, parseFile, MAX_FILE_BYTES } from "./learnings-file.mjs";

export const SYNC_DIR = "learnings";
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MACHINE = /^m-[0-9a-f]{12}$/;

// The project's folder in the clone, refusing any part that is a link (a remote could point it outside).
function projectFolder(dir, name, { create = false } = {}) {
  let p = dir;
  for (const part of [SYNC_DIR, name]) {
    p = path.join(p, part);
    let st = null;
    try {
      st = fs.lstatSync(p);
    } catch {
      st = null;
    }
    if (st && !st.isDirectory()) throw new Error(`${path.relative(dir, p)} in the repo isn't a plain folder`);
    if (!st && create) fs.mkdirSync(p, { mode: 0o700 });
  }
  return p;
}

export const syncRoot = (env = process.env) => path.join(adRoot({ env }), "sync");
const configFile = (env) => path.join(syncRoot(env), "config.json");
const repoDir = (env) => path.join(syncRoot(env), "repo");

/** A remote ad will use, or why not. Credentials never go into ad's config (or a log line). */
export function checkRemote(remote) {
  const r = String(remote ?? "").trim();
  if (!r) return { error: "name the private repo (a git URL or a path)" };
  if (/[\p{Cc}]/u.test(r) || r.startsWith("-")) return { error: "that isn't a git URL or a path" };
  // ext:: and fd:: run commands or talk to file descriptors: never a sync target.
  if (/^[A-Za-z][A-Za-z0-9+.-]*::/.test(r)) return { error: "git's command transports (ext::, fd::) aren't allowed" };
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/@]*)@/.exec(r);
  // A user name is fine for ssh; on http(s) a token often rides as the user name.
  if (m && (m[2].includes(":") || /^https?$/i.test(m[1]))) return { error: "the URL holds a password or token. Use an SSH URL or git's credential helper instead" };
  return { remote: r };
}

/** A project's folder name in the repo: letters, digits, dot, dash, underscore. */
export function checkName(name) {
  const n = String(name ?? "");
  return NAME.test(n) && n !== "." && n !== ".." ? { name: n } : { error: "a sync name is 1–64 letters, digits, '.', '-' or '_' (starting with a letter or digit)" };
}

/** The project's default sync name: its folder's name, made safe. */
export function defaultName(cwd) {
  const n = path.basename(path.resolve(cwd)).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 64);
  return n || "project";
}

export function readConfig(env = process.env) {
  try {
    const j = JSON.parse(fs.readFileSync(configFile(env), "utf8"));
    if (checkRemote(j.remote).error || !MACHINE.test(j.machine) || !NAME.test(j.branch ?? "")) return null;
    return j;
  } catch {
    return null;
  }
}

function writeConfig(cfg, env) {
  fs.mkdirSync(syncRoot(env), { recursive: true, mode: 0o700 });
  const file = configFile(env);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Point sync at a private repo. Keeps this machine's id when it changes the remote. */
export function initSync({ remote, branch = "main", env = process.env }) {
  const r = checkRemote(remote);
  if (r.error) return r;
  if (!NAME.test(branch)) return { error: "a branch name is letters, digits, '.', '-' or '_'" };
  const old = readConfig(env);
  const machine = old?.machine ?? `m-${crypto.randomBytes(6).toString("hex")}`;
  // A new remote starts from a fresh clone: the old one's history never goes to it.
  if (old && (old.remote !== r.remote || old.branch !== branch)) fs.rmSync(repoDir(env), { recursive: true, force: true });
  const cfg = { remote: r.remote, branch, machine, last_push: old?.remote === r.remote ? old.last_push ?? null : null, last_pull: old?.remote === r.remote ? old.last_pull ?? null : null, names: old?.names ?? {} };
  writeConfig(cfg, env);
  return { config: cfg };
}

function git(args, { cwd, env, git: g }) {
  const r = spawnSync(g.cmd, [...(g.args ?? []), "-c", "protocol.ext.allow=never", "-c", "protocol.fd.allow=never", "-c", "commit.gpgsign=false", "-c", `core.hooksPath=${path.join(syncRoot(env), "no-hooks")}`, ...args], {
    cwd,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    timeout: 120_000,
    env: { ...env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: `${env.GIT_SSH_COMMAND || "ssh"} -o BatchMode=yes`, GCM_INTERACTIVE: "never", GIT_ASKPASS: "", SSH_ASKPASS: "", LC_ALL: "C" },
  });
  if (r.error) throw new Error(`git couldn't run: ${r.error.message}`);
  return { code: r.status, out: String(r.stdout ?? "").trim(), err: String(r.stderr ?? "").trim() };
}

function must(res, what) {
  if (res.code !== 0) {
    const last = (res.err || res.out).split("\n").filter(Boolean).slice(-1)[0] ?? `exit ${res.code}`;
    // git's words may carry a URL: user names masked, secret-shaped values redacted.
    throw new Error(`${what} failed: ${redactSecrets(last.replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/@\s']*@/g, "$1***@")).text}`);
  }
  return res;
}

/** The cache clone, made equal to the remote branch (or empty when the branch isn't there yet). */
function freshClone(cfg, env) {
  const g = resolveGit({ env });
  const dir = repoDir(env);
  const o = { cwd: dir, env, git: g };
  if (!fs.existsSync(path.join(dir, ".git"))) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    must(git(["init", "-q"], o), "git init");
    must(git(["remote", "add", "origin", cfg.remote], o), "git remote add");
  } else {
    must(git(["remote", "set-url", "origin", cfg.remote], o), "git remote set-url");
  }
  // A local identity for the cache only: your own git name and email never go to the repo.
  must(git(["config", "user.name", "agent-daemon sync"], o), "git config");
  must(git(["config", "user.email", "sync@agent-daemon.invalid"], o), "git config");
  const ref = `refs/remotes/origin/${cfg.branch}`;
  const f = git(["fetch", "-q", "--prune", "origin", `+refs/heads/${cfg.branch}:${ref}`], o);
  const has = f.code === 0 && git(["rev-parse", "--verify", "-q", ref], o).code === 0;
  if (f.code !== 0 && !/couldn't find remote ref|could not find remote ref/i.test(f.err)) must(f, "git fetch");
  if (has) {
    must(git(["checkout", "-q", "-f", "-B", cfg.branch, ref], o), "git checkout");
    must(git(["reset", "-q", "--hard", ref], o), "git reset");
  } else {
    // The remote has no such branch yet: start it from nothing.
    must(git(["symbolic-ref", "HEAD", `refs/heads/${cfg.branch}`], o), "git symbolic-ref");
    git(["update-ref", "-d", `refs/heads/${cfg.branch}`], o);
    git(["rm", "-rq", "--cached", "--ignore-unmatch", "."], o);
  }
  must(git(["clean", "-fdxq"], o), "git clean");
  return { dir, o, has };
}

/**
 * Push this project's accepted notes (this project's and your global ones) as this machine's file.
 * → {notes, skipped, changed} or {error}
 */
export async function pushSync(handle, { keys, name, env = process.env, home, screen, now = new Date() }) {
  let cfg = readConfig(env);
  if (!cfg) return { error: "sync isn't set up" };
  // One name is one project on this machine: two folders called "app" never share a file.
  const project = String(keys?.find((k) => String(k).startsWith("prj_")) ?? keys?.[0] ?? "");
  const names = cfg.names && typeof cfg.names === "object" ? cfg.names : {};
  if (names[name] && names[name] !== project) return { error: `the name "${name}" already belongs to another project on this machine; pass --name <another name>` };
  if (!names[name]) {
    cfg = { ...cfg, names: { ...names, [name]: project } };
    writeConfig(cfg, env);
  }
  const { notes, skipped } = exportNotes(handle, { keys, screen, ...(home ? { home } : {}) });
  for (let attempt = 0; ; attempt++) {
    try {
      const { dir, o } = freshClone(cfg, env);
      const rel = path.posix.join(SYNC_DIR, name, `${cfg.machine}.json`);
      const file = path.join(projectFolder(dir, name, { create: true }), `${cfg.machine}.json`);
      if (fs.existsSync(file) && !fs.lstatSync(file).isFile()) throw new Error(`${rel} in the repo isn't a plain file`);
      // exported_at would make every push a change: only the notes decide.
      const body = buildFile(notes, { now });
      let prev = null;
      try {
        prev = JSON.parse(fs.readFileSync(file, "utf8")).notes ?? null;
      } catch {
        prev = null;
      }
      if (prev && JSON.stringify(prev) === JSON.stringify(notes)) return { notes: notes.length, skipped, changed: false };
      fs.writeFileSync(file, body, { mode: 0o600 });
      must(git(["add", "--", rel], o), "git add");
      must(git(["commit", "-q", "-m", `sync: ${name} from ${cfg.machine}`], o), "git commit");
      const p = git(["push", "-q", "origin", `HEAD:refs/heads/${cfg.branch}`], o);
      if (p.code !== 0) {
        // Another machine pushed in between: start again from its commit (once more).
        if (attempt < 2 && /rejected|non-fast-forward|fetch first/i.test(p.err)) continue;
        must(p, "git push");
      }
      writeConfig({ ...cfg, last_push: now.toISOString() }, env);
      return { notes: notes.length, skipped, changed: true };
    } catch (e) {
      return { error: e.message };
    }
  }
}

/**
 * Bring the other machines' notes for this project into review here. Never accepted (D3).
 * → importNotes' counts plus {machines, bad} or {error}
 */
export async function pullSync(handle, { name, projectSlug, projectId = null, env = process.env, now = new Date() }) {
  const cfg = readConfig(env);
  if (!cfg) return { error: "sync isn't set up" };
  let dir;
  try {
    ({ dir } = freshClone(cfg, env));
  } catch (e) {
    return { error: e.message };
  }
  let folder;
  try {
    folder = projectFolder(dir, name);
  } catch (e) {
    return { error: e.message };
  }
  let files = [];
  try {
    files = fs.readdirSync(folder, { withFileTypes: true }).filter((d) => d.isFile() && /^m-[0-9a-f]{12}\.json$/.test(d.name) && d.name !== `${cfg.machine}.json`).map((d) => d.name).sort();
  } catch {
    files = [];
  }
  const notes = [];
  let bad = 0;
  const badFiles = [];
  for (const f of files) {
    try {
      const st = fs.lstatSync(path.join(folder, f));
      if (!st.isFile() || st.size > MAX_FILE_BYTES) throw new Error("not a plain file within the size limit");
      const p = parseFile(fs.readFileSync(path.join(folder, f), "utf8"));
      if (p.error) throw new Error(p.error);
      notes.push(...p.notes);
    } catch (e) {
      bad++;
      badFiles.push(`${f}: ${e.message}`);
    }
  }
  const r = notes.length ? await importNotes(handle, notes, { projectSlug, projectId, now }) : { added: 0, flagged: 0, same: 0, deleted: 0, secret: 0, rulesHeld: 0 };
  if (files.length > bad) writeConfig({ ...cfg, last_pull: now.toISOString() }, env);
  return { ...r, machines: files.length - bad, bad, badFiles };
}

/** The remote as it may be printed: user names in URLs masked. */
export const shownRemote = (remote) => String(remote).replace(/^([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/@]*@/, "$1***@");
