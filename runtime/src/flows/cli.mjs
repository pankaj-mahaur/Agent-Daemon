// F1c, the flows CLI in the npm package (plugin-skills-workflows 05 §F1c, 03 §9, 02 §CLI):
//   flows status                      settings with dates, setup gaps, runs, kept undo points,
//                                     leftover run worktrees, and the commands to remove them
//                                     (printed only: status runs read-only git and changes nothing)
//   flows profile [set <name>]        default | quality | budget | inherit
//   flows caps [set [wave|--wave] <n>]  the wave cap, 1–3
//   flows prove [auto|typed]          whether /flow:prove may start on its own (O19: typed by default)
//   flows status --allow [--mode acceptEdits]   the allow-rule paste block (v15.2, paste-block.mjs)
//   flows helpers                     at most 3 suggestions (gh, Playwright CLI, Context7,
//                                     Serena, Chrome DevTools); installs nothing
//   flows context [--project <dir>] [--section prove]   the injected block (F1a's grammar)
// The set verbs (profile set, caps set, prove auto|typed) are the user's (F1s): refused from the
// agent's shell (the marker, or no terminal), then refused while the installed plugin and memory
// differ in version (03 §9: the one command that fixes it is printed), then the review token from
// their own terminal, like `rules`. The user config
// is <ad root>/flows/config.json in F1a's format: { profile: {value, saved}, caps: {wave,
// saved}, prove, checks, bindings }; saved is an ISO date-time, context shows its day.
// F1b's `--run` and `--verify` live in the plugin's server; `--allow` is served here and there.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { adRoot } from "../ad-root.mjs";
import { computeContext, gitRunner, readinessFacts } from "./context.mjs";
import { pasteBlock } from "./paste-block.mjs";
import { installedFlows } from "./replacements.mjs";
import { writeVerb } from "./write-verbs.mjs";
import { PRODUCT } from "../product.mjs";
import { HOSTS } from "./codex-host.mjs";
import { BETA_HOSTS } from "./render-beta.mjs";

export const PROFILES = Object.freeze(["default", "quality", "budget", "inherit"]);
const WAVES = [1, 2, 3];
export const PROVE = Object.freeze(["typed", "auto"]);
export const ENFORCE = Object.freeze(["on", "off"]);
const DAY = 86400e3;
// After a successful Apply, refs other than pre-apply-* and applied-* may go after 14 days (03 §2.1).
const KEEP_DAYS = 14;

const USAGE = (name) => `${name} flows: the flows preview's settings (presets run in Claude Code).
  flows status                      settings, setup gaps, runs, kept undo points, clean-up commands
  flows profile [set <${PROFILES.join("|")}>]
  flows caps [set wave <1-3>]
  flows prove [auto|typed]          may /flow:prove start on its own (typed: only when you type it)
  flows enforce [on|off]            preview, off by default: ask when a flows run differs from the saved profile and caps
  flows second-opinion [on|off]     off by default: critique may ask the other vendor's CLI for a read-only review
  flows checks [set "<cmd>" …]      the exit checks you saved (set with none clears them)
  flows bind [<slot> <skill>|<slot> --clear]   a skill you pick for a slot, by name
  flows skills [scan|suggest|off]   opt-in index of your own skills (names and descriptions only)
  flows skills use|evidence|propose skill.use events, a skill's evidence, an improved copy for review
  flows status --allow [--mode acceptEdits]   the allow rules to paste (fewer prompts in a run)
  flows helpers                     tools that help the presets (installs nothing)
  flows context [--project <dir>]   the block the presets read
  flows overlay [lint|accept|forget]  the repo's committed overlay (.agent-daemon/flows-overlay.json): tighten-only, in effect once you accept it
  flows setup|uninstall|allow       the second host's presets and the allow rules (run one alone for its usage)
  flows inplace begin|end|undo      in-place runs: undo restores only the files the plan owned
  flows runs start|step|finish|list the run counters and brakes (the presets call these)
Changes (set) are yours, made in your own terminal.`;

export const configPath = (root) => path.join(root, "flows", "config.json");

/** → { state: "none" | "ok" | "unreadable", value? } */
export function readConfig(root) {
  let text;
  try {
    text = fs.readFileSync(configPath(root), "utf8");
  } catch {
    return { state: "none" };
  }
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? { state: "ok", value } : { state: "unreadable" };
  } catch {
    return { state: "unreadable" };
  }
}

/** Write the config whole: a temp file, then a rename (no half-written file). */
function writeConfig(root, value) {
  const file = configPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const day = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}(T|$)/.test(v) && !Number.isNaN(Date.parse(v)) ? v.slice(0, 10) : null);
const savedText = (v, present = true) => (!present ? "not saved" : day(v) ? `saved ${day(v)}` : "saved, date unreadable");

/** Shell-safe enough to print inside double quotes: no quotes, $, backticks, backslashes at the end, control characters. */
const SAFE_PATH = /^[^"$`\n\r\t\0]*$/;
const SAFE_REF = /^refs\/flows\/[\w.-]{1,80}\/[\w.-]{1,80}$/;

function parseSet(rest, verb) {
  const words = rest.slice(1);
  if (verb === "profile") return words.length === 1 && PROFILES.includes(words[0]) ? { value: words[0] } : { error: `flows profile set takes one of ${PROFILES.join(", ")}` };
  const n = words.length === 1 ? words[0] : words.length === 2 && ["wave", "--wave"].includes(words[0]) ? words[1] : null;
  const wave = /^[1-3]$/.test(String(n)) ? Number(n) : null;
  return WAVES.includes(wave) ? { wave } : { error: "flows caps set takes wave 1, 2 or 3" };
}

/**
 * @param {string[]} argv the words after `flows`
 * @param {{out?:Function, env?:object, isTTY?:Function, root?:string, home?:string, cwd?:string, now?:Date,
 *   token?:Function, isToken?:Function, ask?:Function, ancestry?:Function, dialog?:Function, git?:Function,
 *   which?:Function, mcpNames?:Function, name?:string}} [o]
 * @returns {Promise<number>}
 */
export async function flowsMain(argv = [], o = {}) {
  const out = o.out ?? ((l) => console.log(l));
  const env = o.env ?? process.env;
  const isTTY = o.isTTY ?? (() => Boolean(process.stdin.isTTY && process.stdout.isTTY));
  const home = o.home ?? os.homedir();
  const root = o.root ?? adRoot({ env });
  const cwd = o.cwd ?? process.cwd();
  const now = o.now ?? new Date();
  const name = o.name ?? "memory";
  const [verb = "status", ...rest] = argv;

  if (["--help", "-h", "help"].includes(verb)) {
    out(USAGE(name));
    return 0;
  }
  if (verb === "checks" || verb === "bind") return writeVerb(verb, rest, { out, env, isTTY, home, root, now, name, o, readConfig, writeConfig, versionsGate, askLine, configPath, packageName: PRODUCT.package });
  if (verb === "skills") return (await import("./skills-cli.mjs")).skillsVerb(rest, { out, env, isTTY, home, root, cwd, now, o, versionsGate, askLine, packageName: PRODUCT.package });
  // F9: the project overlay; accept and forget pass the same user's-own-terminal gate.
  if (verb === "overlay") {
    const top = gitDirs(o.git ?? gitRunner(cwd, { env }))?.top ?? null;
    return (await import("./overlay.mjs")).overlayVerb(rest, { out, env, isTTY, home, root, cwd, now, o, top });
  }
  if (verb === "context") return contextVerb(rest, { out, env, home, root, cwd, git: o.git });
  if (verb === "helpers") return helpersVerb(rest, { out, env, home, cwd, which: o.which, mcpNames: o.mcpNames });
  if (verb === "status") return statusVerb(rest, { out, env, home, root, cwd, now, git: o.git });
  // F1e/F1j: host setup, uninstall and allow --write (./codex-host.mjs), in-place undo (inplace.mjs).
  if (verb === "setup" || verb === "uninstall" || verb === "allow") return (await import("./codex-host.mjs")).hostVerbs(verb, rest, { ...o, out, env, isTTY, home, root, cwd, now });
  if (verb === "inplace") return (await import("./inplace.mjs")).inplaceMain(rest, { out, root, now });
  // F2: the run ledger and brakes from a shell (the second host's presets), runs-cli.mjs.
  if (verb === "runs") return (await import("./runs-cli.mjs")).runsMain(rest, { out, root, cwd, now });
  // F7: the critique preset's cross-vendor second opinion (./second-opinion.mjs); on|off pass the gate below.
  if (verb === "second-opinion" && rest[0] === "run") {
    const so = await import("./second-opinion.mjs");
    return so.runSecondOpinion(rest.slice(1), { out, env, config: so.readFlowsConfig(root), ...(o.ask2 ? { ask: o.ask2 } : {}), ...(o.limits2 ? { limits: o.limits2 } : {}) });
  }
  if (verb !== "profile" && verb !== "caps" && verb !== "prove" && verb !== "enforce" && verb !== "second-opinion") {
    out(USAGE(name));
    return 1;
  }

  const cfg = readConfig(root);
  const c = cfg.state === "ok" ? cfg.value : {};
  if (verb === "enforce" && rest.length === 0) {
    out(`enforce: ${c.enforce?.value === "on" ? "on" : "off"} (${savedText(c.enforce?.saved, c.enforce !== undefined)})`);
    if (cfg.state === "unreadable") out(`(the flows config can't be read: ${configPath(root)})`);
    return 0;
  }
  if (verb === "second-opinion" && rest.length === 0) {
    out(`second-opinion: ${c.secondOpinion?.value === "on" ? "on" : "off"} (${savedText(c.secondOpinion?.saved, c.secondOpinion !== undefined)})`);
    if (cfg.state === "unreadable") out(`(the flows config can't be read: ${configPath(root)})`);
    return 0;
  }
  if (verb === "prove" && rest.length === 0) {
    out(`prove: ${c.prove?.value === "auto" ? "auto" : "typed"} (${savedText(c.prove?.saved, c.prove !== undefined)})`);
    if (cfg.state === "unreadable") out(`(the flows config can't be read: ${configPath(root)})`);
    return 0;
  }
  if (rest.length === 0) {
    if (verb === "profile") out(`profile: ${PROFILES.includes(c.profile?.value) ? c.profile.value : "default"} (${savedText(c.profile?.saved, c.profile !== undefined)})`);
    else out(`caps: wave=${WAVES.includes(c.caps?.wave) ? c.caps.wave : 3} (${savedText(c.caps?.saved, c.caps !== undefined)})`);
    if (cfg.state === "unreadable") out(`(the flows config can't be read: ${configPath(root)})`);
    return 0;
  }
  if (verb !== "prove" && verb !== "enforce" && verb !== "second-opinion" && rest[0] !== "set") {
    out(USAGE(name));
    return 1;
  }
  const want =
    verb === "prove"
      ? rest.length === 1 && PROVE.includes(rest[0])
        ? { prove: rest[0] }
        : { error: "flows prove takes auto or typed" }
      : verb === "enforce" || verb === "second-opinion"
        ? rest.length === 1 && ENFORCE.includes(rest[0])
          ? { enforce: rest[0] }
          : { error: `flows ${verb} takes on or off` }
        : parseSet(rest, verb);
  if (want.error) {
    out(want.error);
    return 1;
  }
  // F1s: the agent's shell never changes these (no command named to it).
  if (env.AD_TOOL_SHELL === "1" || !isTTY()) {
    out("flows settings are changed by the user, in their own terminal. Nothing changed.");
    return 1;
  }
  // 03 §9: with the plugin and memory at different versions, the write verbs refuse.
  const v = versionsGate({ root, home, env });
  if (v) {
    out(`the flows plugin (${v.plugin}) and ${PRODUCT.package} (${v.memory}) differ in version: run \`${v.fix}\` first. Nothing changed.`);
    return 1;
  }
  const rs = await import("../memory/review-service.mjs");
  const isToken = o.isToken ?? rs.isReviewToken;
  const t = await (o.token ?? (() => rs.reviewToken({ ask: o.ask ?? askLine, out, env, isTTY, ...(o.ancestry ? { ancestry: o.ancestry } : {}), ...(o.dialog ? { dialog: o.dialog } : {}) })))();
  if (!t?.token || !isToken(t.token)) {
    out(`nothing changed: this needs your own terminal (${t?.refused ?? "not your own terminal"}).`);
    return 1;
  }
  if (cfg.state === "unreadable") {
    out(`the flows config can't be read (${configPath(root)}): fix or remove it first. Nothing changed.`);
    return 1;
  }
  const saved = now.toISOString();
  if (verb === "second-opinion") {
    writeConfig(root, { ...c, secondOpinion: { value: want.enforce, saved } });
    out(`second-opinion: ${want.enforce} (saved ${saved.slice(0, 10)})`);
    return 0;
  }
  const next = {
    ...c,
    ...(verb === "profile" ? { profile: { value: want.value, saved } } : verb === "prove" ? { prove: { value: want.prove, saved } } : verb === "enforce" ? { enforce: { value: want.enforce, saved } } : { caps: { wave: want.wave, saved } }),
  };
  // FD33: while enforcement is on, the compiled entry follows every profile and caps change.
  if (next.enforce?.value === "on") next.enforce = { ...next.enforce, compiled: (await import("./enforce.mjs")).compileFlows(next) };
  else if (next.enforce) next.enforce = { value: next.enforce.value, saved: next.enforce.saved };
  writeConfig(root, next);
  out(verb === "profile" ? `profile: ${want.value} (saved ${saved.slice(0, 10)})` : verb === "prove" ? `prove: ${want.prove} (saved ${saved.slice(0, 10)})` : verb === "enforce" ? `enforce: ${want.enforce} (saved ${saved.slice(0, 10)})` : `caps: wave=${want.wave} (saved ${saved.slice(0, 10)})`);
  // FD33 (F2, off by default): with enforcement on (or just turned off), the review service
  // compiles the saved profile and caps into guards.json now, with the same token.
  if (verb !== "prove" && (next.enforce?.value === "on" || verb === "enforce")) {
    try {
      await (o.recompile ?? recompileGuards)({ root, token: t.token });
      out("guards: the saved profile and caps are compiled into your rules snapshot");
    } catch {
      out(`guards: not compiled yet; run \`${name} review\` in your own terminal to compile them`);
    }
  }
  // FD33 (O15): the Workflow|Agent matcher is wired only while enforcement is on, through
  // flows' ledger, and put back byte for byte when it is turned off (./enforce-hook.mjs).
  if (verb === "enforce") {
    try {
      const eh = await import("./enforce-hook.mjs");
      const r = await (want.enforce === "on" ? eh.wireEnforce : eh.unwireEnforce)({ home, env, root, now });
      for (const l of r.lines) out(l);
      if (r.code) return r.code;
    } catch (e) {
      out(`hooks: the tool.before matcher wasn't changed (${e.message})`);
      return 1;
    }
  }
  return 0;
}

/** Rebuild guards.json with the review token (FD33's compile step). */
async function recompileGuards({ root, token }) {
  const { open } = await import("../memory/sqlite.mjs");
  const h = await open();
  if (!h) throw new Error("no store");
  try {
    const { rebuildGuards } = await import("../memory/guards-build.mjs");
    await rebuildGuards(h, { root, token });
  } finally {
    h.close();
  }
}

const vparts = (s) => String(s).split(/[.-]/).slice(0, 3).map(Number);
const older = (a, b) => {
  const [x, y] = [vparts(a), vparts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};

/**
 * `versions: differ` as `flows context` reads it (the installed plugin's stamped version against
 * memory's Claude Code install), with the one command that fixes it; null when they match or
 * either side is unknown (nothing to refuse on).
 */
export function versionsGate({ root, home, env }) {
  const flows = installedFlows({ home, env });
  if (!flows) return null;
  const r = readinessFacts({ project: home, top: null, env, home, root, serverDir: path.join(flows.installPath, "server") });
  if (r.versions !== "differ") return null;
  let plugin = null;
  try {
    plugin = JSON.parse(fs.readFileSync(path.join(flows.installPath, ".claude-plugin", "plugin.json"), "utf8")).version;
  } catch {}
  let memory = null;
  try {
    memory = JSON.parse(fs.readFileSync(path.join(root, "memory", "install-ledger.json"), "utf8")).hosts["claude-code"].version;
  } catch {}
  if (typeof plugin !== "string" || typeof memory !== "string") return null;
  const fix = older(plugin, memory) ? `claude plugin update ${flows.id}` : `npx -y ${PRODUCT.package}@${plugin} install --host claude-code`;
  return { plugin, memory, fix };
}

function contextVerb(rest, { out, env, home, root, cwd, git }) {
  let project = cwd;
  let section = null;
  let host = "claude-code";
  for (let i = 0; i < rest.length; i += 2) {
    const [k, v] = [rest[i], rest[i + 1]];
    if (typeof v !== "string") return usageErr(out);
    if (k === "--project") project = path.resolve(cwd, v);
    else if (k === "--host" && (HOSTS.includes(v) || Object.hasOwn(BETA_HOSTS, v))) host = v;
    else if (k === "--section" && v === "prove") section = v;
    else return usageErr(out);
  }
  const { lines } = computeContext({ project, host, section, env, home, root, ...(git ? { git } : {}) });
  out(lines.join("\n"));
  return 0;
}

const usageErr = (out) => {
  out(USAGE("memory"));
  return 1;
};

// ---- helpers ------------------------------------------------------------------------------

const HELPERS = [
  { id: "gh", label: "gh (GitHub CLI)", why: "lets reviews read pull requests and CI", kind: "bin", names: ["gh"] },
  { id: "playwright", label: "Playwright CLI", why: "lets prove check a web page in a browser", kind: "bin", names: ["playwright"] },
  { id: "context7", label: "Context7 (MCP server)", why: "current library docs for implement steps", kind: "mcp", names: ["context7"] },
  { id: "serena", label: "Serena (MCP server)", why: "symbol-level code search for large repos", kind: "mcp", names: ["serena"] },
  { id: "chrome-devtools", label: "Chrome DevTools (MCP server)", why: "lets prove read a page's console and network", kind: "mcp", names: ["chrome-devtools", "chrome-devtools-mcp"] },
];

/** Is a program on PATH (or in the project's node_modules/.bin)? File checks only, no spawn. */
function onPath(bin, { env, cwd }) {
  const exts = process.platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  const dirs = [...String(env.PATH ?? env.Path ?? "").split(path.delimiter), path.join(cwd, "node_modules", ".bin")].filter(Boolean);
  for (const d of dirs) for (const e of exts) {
    try {
      if (fs.statSync(path.join(d, bin + e)).isFile()) return true;
    } catch {
      /* not here */
    }
  }
  return false;
}

/** MCP server names the user's Claude Code config and the project's .mcp.json declare. */
function mcpServerNames({ env, home, cwd }) {
  const names = new Set();
  const read = (f) => {
    try {
      return JSON.parse(fs.readFileSync(f, "utf8"));
    } catch {
      return null;
    }
  };
  const configHome = env.CLAUDE_CONFIG_DIR && path.isAbsolute(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR : home;
  const user = read(path.join(configHome, ".claude.json"));
  for (const k of Object.keys(user?.mcpServers ?? {})) names.add(k.toLowerCase());
  for (const p of Object.values(user?.projects ?? {})) for (const k of Object.keys(p?.mcpServers ?? {})) names.add(k.toLowerCase());
  for (const k of Object.keys(read(path.join(cwd, ".mcp.json"))?.mcpServers ?? {})) names.add(k.toLowerCase());
  return [...names];
}

function helpersVerb(rest, { out, env, home, cwd, which, mcpNames }) {
  if (rest.length) return usageErr(out);
  const has = which ?? ((bin) => onPath(bin, { env, cwd }));
  const servers = new Set((mcpNames ?? (() => mcpServerNames({ env, home, cwd })))().map((s) => String(s).toLowerCase()));
  const missing = HELPERS.filter((h) => (h.kind === "bin" ? !h.names.some((b) => has(b)) : !h.names.some((n) => servers.has(n) || [...servers].some((s) => s.includes(n)))));
  out("flows helpers (suggestions only: this installs nothing)");
  if (!missing.length) {
    out("  nothing to suggest: every helper flows knows about is here.");
    return 0;
  }
  for (const h of missing.slice(0, 3)) out(`  - ${h.label}: ${h.why}`);
  if (missing.length > 3) out(`  (${missing.length - 3} more; add one and run this again)`);
  return 0;
}

// ---- status -------------------------------------------------------------------------------

/** git's folders for the project by read-only rev-parse. → { top, commonDir } | null */
function gitDirs(git) {
  try {
    const r = git(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
    if (r.status !== 0) return null;
    const [top, commonDir] = r.out.toString("utf8").split("\n").map((s) => s.trim());
    return top && commonDir ? { top, commonDir } : null;
  } catch {
    return null;
  }
}

/** refs/flows/* by file reads: loose refs (their reflog's newest time, else mtime) and packed-refs. */
function flowsRefs(commonDir) {
  const refs = new Map();
  const base = path.join(commonDir, "refs", "flows");
  const logTime = (ref) => {
    try {
      const last = fs.readFileSync(path.join(commonDir, "logs", ...ref.split("/")), "utf8").trim().split("\n").at(-1);
      const m = /> (\d{9,11}) [+-]\d{4}\t?/.exec(last ?? "");
      return m ? Number(m[1]) * 1000 : null;
    } catch {
      return null;
    }
  };
  const walk = (dir, rel) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      const ref = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(p, ref);
      else if (e.isFile()) {
        let t = logTime(ref);
        if (t === null) try {
          t = fs.statSync(p).mtimeMs;
        } catch {
          t = null;
        }
        refs.set(ref, t);
      }
    }
  };
  walk(base, "refs/flows");
  try {
    for (const line of fs.readFileSync(path.join(commonDir, "packed-refs"), "utf8").split("\n")) {
      const m = /^[0-9a-f]{40,64} (refs\/flows\/\S+)$/.exec(line.trim());
      if (m && !refs.has(m[1])) refs.set(m[1], logTime(m[1]));
    }
  } catch {
    /* none */
  }
  return refs;
}

/** Linked worktrees git records whose folder is a flows run's (…/.claude/worktrees/flows-*). */
function flowsWorktrees(commonDir) {
  const out = [];
  let names = [];
  try {
    names = fs.readdirSync(path.join(commonDir, "worktrees"));
  } catch {
    return out;
  }
  for (const n of names) {
    try {
      const gitdir = fs.readFileSync(path.join(commonDir, "worktrees", n, "gitdir"), "utf8").trim();
      const wt = path.dirname(gitdir);
      if (/[\\/]\.claude[\\/]worktrees[\\/]flows-[^\\/]+$/.test(wt)) out.push({ path: wt, present: fs.existsSync(wt) });
    } catch {
      /* not a readable record */
    }
  }
  return out;
}

/** Runs under <ad root>/flows/runs/<repo-id>/<run-id>.json (F1b writes them; read defensively). */
function runStates(root) {
  const runs = [];
  const dir = path.join(root, "flows", "runs");
  let repos = [];
  try {
    repos = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return runs;
  }
  for (const repo of repos) {
    let files = [];
    try {
      files = fs.readdirSync(path.join(dir, repo)).filter((f) => /^[\w.-]+\.json$/.test(f) && !/^session-/.test(f));
    } catch {
      continue;
    }
    for (const f of files) {
      let j = null;
      try {
        j = JSON.parse(fs.readFileSync(path.join(dir, repo, f), "utf8"));
      } catch {
        /* unreadable */
      }
      const id = /^[\w.-]{1,80}$/.test(String(j?.runId ?? "")) ? j.runId : f.replace(/\.json$/, "");
      const state = ["running", "paused", "interrupted", "done", "unapplied", "applied"].includes(j?.state) ? j.state : "unreadable";
      runs.push({ id, state, updated: day(j?.updated) });
    }
  }
  return runs.sort((a, b) => a.id.localeCompare(b.id));
}

async function statusVerb(rest, { out, env, home, root, cwd, now, git: gitOpt }) {
  const allow = rest[0] === "--allow";
  const mode = allow && rest.length === 3 && rest[1] === "--mode" && ["default", "acceptEdits"].includes(rest[2]) ? rest[2] : allow && rest.length === 1 ? "default" : null;
  if (rest.length && !mode) return usageErr(out);
  const git = gitOpt ?? gitRunner(cwd, { env });
  const dirs = gitDirs(git);
  if (allow) {
    const cfg = readConfig(root);
    const own = cfg.state === "ok" && Array.isArray(cfg.value.checks?.items) ? cfg.value.checks.items : [];
    const ov = await import("./overlay-state.mjs");
    const checks = [...new Set([...own, ...ov.overlayChecks(ov.overlayState({ project: dirs?.top ?? cwd, root }))])];
    try {
      out(pasteBlock({ T: dirs?.top ?? cwd, mode, root, checks }).text);
    } catch (e) {
      out(`flows status --allow: ${e.message}`);
      return 1;
    }
    return 0;
  }
  const r = readinessFacts({ project: cwd, top: dirs?.top ?? null, env, home, root });
  const cfg = readConfig(root);
  const c = cfg.state === "ok" ? cfg.value : {};
  out("flows status (read-only: it changes nothing)");
  out(`  profile: ${r.profile.name} (${savedText(c.profile?.saved, c.profile !== undefined)})`);
  out(`  caps: wave=${r.wave} (${savedText(c.caps?.saved, c.caps !== undefined)})`);
  if (r.overlay && r.overlay.state !== "none") out(`  ${(await import("./overlay-state.mjs")).overlayLine(r.overlay)}`);
  for (const k of ["checks", "bindings"]) out(`  ${k}: ${r[k].count ? `${r[k].count} saved (${day(c[k]?.saved) ?? "date unreadable"})` : "none"}`);
  if (cfg.state === "unreadable") out(`  the flows config can't be read: ${configPath(root)}`);

  const gaps = [];
  if (r.memory !== "installed") gaps.push("memory isn't set up for Claude Code here (self-protection and recall need it)");
  if (r.allowRules !== "ok") gaps.push(`allow rules: ${r.allowRules} (flows status --allow prints them)`);
  if (r.denyCoversNode) gaps.push("a deny rule covers node: the presets abort before they start; narrow that deny rule so it no longer matches the plugin's server (in Claude Code a deny beats any allow)");
  if (r.subagentEnv || r.subagentForce) gaps.push("CLAUDE_CODE_SUBAGENT_MODEL is set: it overrides the presets' model tiers");
  out(gaps.length ? "  setup gaps:" : "  setup gaps: none");
  for (const g of gaps) out(`    - ${g}`);

  const runs = runStates(root);
  out(runs.length ? "  runs:" : "  runs: none");
  for (const run of runs) out(`    ${run.id} ${run.state}${run.updated ? ` (updated ${run.updated})` : ""}`);

  if (!dirs) {
    out("  this folder is not a git repository (or no git): no undo points or run worktrees to show.");
    return 0;
  }
  const cmds = [];
  let unsafe = 0;
  const T = dirs.top;
  const tOk = SAFE_PATH.test(T);
  const wts = flowsWorktrees(dirs.commonDir);
  if (wts.length) out("  leftover run worktrees:");
  for (const w of wts) {
    out(`    ${SAFE_PATH.test(w.path) ? w.path : "(a path with shell characters)"}${w.present ? "" : " (folder gone; git still lists it)"}`);
    if (tOk && SAFE_PATH.test(w.path)) cmds.push(w.present ? `git -C "${T}" worktree remove --force "${w.path}"` : `git -C "${T}" worktree prune`);
    else unsafe++;
  }
  const refs = flowsRefs(dirs.commonDir);
  const byRun = new Map();
  for (const [ref, t] of refs) {
    const id = ref.split("/")[2];
    if (!byRun.has(id)) byRun.set(id, []);
    byRun.get(id).push({ ref, t });
  }
  if (byRun.size) out("  kept undo points (refs/flows/<run>/…; they show in git log --all):");
  for (const [id, list] of [...byRun].sort()) {
    const newest = Math.max(...list.map((x) => x.t ?? 0));
    const age = newest ? Math.floor((now.getTime() - newest) / DAY) : null;
    out(`    ${/^[\w.-]{1,80}$/.test(id) ? id : "(an unusual run id)"}: ${list.length} ref${list.length === 1 ? "" : "s"}${age === null ? "" : `, ${age} day${age === 1 ? "" : "s"} old`}`);
    if (age === null || age < KEEP_DAYS) continue;
    for (const { ref } of list.sort((a, b) => a.ref.localeCompare(b.ref))) {
      if (/\/(?:pre-apply|applied)-[^/]*$/.test(ref)) continue;
      if (tOk && SAFE_REF.test(ref)) cmds.push(`git -C "${T}" update-ref -d ${ref}`);
      else unsafe++;
    }
  }
  if (cmds.length || unsafe) {
    out(`  clean-up: run these yourself if you want them (refs older than ${KEEP_DAYS} days except pre-apply and applied, which are your undo points):`);
    for (const l of cmds) out(`    ${l}`);
    if (unsafe) out(`    (${unsafe} item${unsafe === 1 ? "" : "s"} with shell characters in the path or name: remove by hand)`);
  } else out("  clean-up: nothing to remove");
  return 0;
}

async function askLine(q) {
  const readline = await import("node:readline/promises");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(q);
  } finally {
    rl.close();
  }
}
