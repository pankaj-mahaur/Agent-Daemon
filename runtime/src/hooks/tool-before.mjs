// tool.before (plan L2; L7 design D5, D7, D8, D9, D11): the check before every Bash,
// PowerShell, Write and Edit call (Codex: its shell, patches included). It reads only the
// rules snapshot (guards.json), its sentinel, a folder's .git file for worktrees, and the
// pure matcher: no memory store, no project registry, nothing that can be slow.
//
//   1. the snapshot (both files gone, or a last-good copy older than the sentinel, while
//      guards.active says rules exist → can't check: failOpen — the call runs with a notice
//      and a hook log line, never read as "no rules");
//   2. self-protection (L7 P2; always, zero rules included);
//   3. the folder's projects: by the session folder and the call's own folder, each as
//      spelled and as its real path, and — in a git worktree — the main repository's (a
//      worktree gets its own project id, but its main project's rules apply to it);
//   4. the rules: each project's (unless paused there or everywhere; a pause past its end
//      is over) and the global ones (unless paused where the folder is, or everywhere);
//   5. the decision: deny wins over ask; a matcher error or a command too long to read is
//      ask; the host turns ask into deny where it can't or may not ask (D7). A write rule
//      matches against every base a project can be spelled from (stricter is safe).
// The model's text never names a command (S4); the user's line does (systemMessage, which
// no host sends to the model: Codex checked in P0).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { loadGuards, projectFor, pauseLive, readActive, activeRuleCount } from "./guards.mjs";
import { gitRoots } from "./git-root.mjs";
import { matchRule } from "../rules/match.mjs";
import { neutralText } from "../rules/neutral.mjs";
import { toolDecision, noticeOnly } from "./host-capabilities.mjs";
import { appendRuleEvent } from "./rule-events.mjs";
import { allowability, matchedParts, tryAllowOnce } from "./allow-once.mjs";
import { PRODUCT } from "../product.mjs";
import * as SPW from "./self-protect-words.mjs";
import { FAMILY_TEXT } from "../rules/policy.mjs";
import { currentBranch, defaultBranches, upstreamMerge } from "./git-branch.mjs";

const OS = { win32: "windows", darwin: "macos" };
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "apply_patch"]);

// node:crypto only when a rule matched: most calls never need it (latency, L2 budgets).
const sha256 = (text) => (process.getBuiltinModule?.("node:crypto") ?? createRequire(import.meta.url)("node:crypto")).createHash("sha256").update(text).digest("hex");

/** The hook payload as a matcher call. */
export function callOf(input, { host, platform = process.platform, root = null } = {}) {
  const os = OS[platform] ?? "linux";
  const name = String(input?.tool_name ?? "");
  const tin = input?.tool_input ?? {};
  let tool = name;
  let callInput = tin;
  if (host === "codex") {
    // Codex names its shell tool Bash (it runs PowerShell on Windows) and sends patches in command.
    if (/^(?:bash|shell|exec_command|shell_command|local_shell)$/i.test(name)) tool = "shell";
    else if (name === "apply_patch") callInput = { patch: tin.command ?? tin.patch ?? tin.input };
  }
  const cwd = input?.cwd ?? null;
  return { tool, input: callInput, os, cwd: cwd ?? root, project_root: root ?? cwd };
}

// Fields that don't change what runs: the model rewrites them on a retry (D9).
const NOT_EXECUTED = new Set(["description", "timeout"]);

/**
 * The canonical call (D9): {tool_name, tool_input} as JSON with sorted keys and every field
 * that changes what runs (unknown fields included), without `description` and `timeout`;
 * on Claude Code also the folder it runs in (Codex hides it: D5), so the same command in
 * another folder is another call.
 */
export function canonicalCall(input, { host = "claude", cwd = undefined } = {}) {
  const sort = (v) => (Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v);
  const tin = input?.tool_input && typeof input.tool_input === "object" ? input.tool_input : {};
  const kept = Object.fromEntries(Object.entries(tin).filter(([k]) => !NOT_EXECUTED.has(k)));
  const call = { tool_input: kept, tool_name: String(input?.tool_name ?? "") };
  if (host === "claude") call.cwd = cwd === undefined ? String(input?.cwd ?? "") : cwd;
  return JSON.stringify(sort(call));
}

const realOf = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};

/** The user-facing name and command (the snapshot says which route wrote it). */
const naming = (snapshot) => {
  const cmd = typeof snapshot?.cmd === "string" && snapshot.cmd ? snapshot.cmd : "ad";
  return { cmd, name: cmd === "ad" ? "ad" : PRODUCT.displayName };
};

/**
 * The projects these folders belong to, each with every base its write globs may be
 * relative to: the root as the snapshot spells it, that root as the folder spells it
 * (reached through a link), and a worktree's own top. The first folder's project is first.
 */
function projectsHere(snapshot, dirs, { platform, realpath }) {
  const p = platform === "win32" ? path.win32 : path.posix;
  const out = new Map();
  const add = (found, base) => {
    if (!found) return;
    const e = out.get(found.id) ?? { id: found.id, project: found.project, bases: new Set() };
    e.bases.add(base ?? found.root);
    out.set(found.id, e);
  };
  for (const dir of dirs) {
    add(projectFor(snapshot, dir, { platform }), null);
    const real = realpath(dir);
    if (real && real !== dir) {
      const viaReal = projectFor(snapshot, real, { platform });
      add(viaReal, null);
      // The same root, spelled the way the folder (and the call's paths) spell it — when the
      // link names the root itself or a folder above it (a link into a subfolder has no
      // spelling of the root: the real one serves).
      const rel = viaReal ? p.relative(real, viaReal.root) : null;
      if (viaReal && !rel.split(p.sep).includes("..")) add(viaReal, p.resolve(dir, rel));
    }
    // A worktree (nested ones included, such as Claude Code's own .claude/worktrees/<name>):
    // the main project's rules, with globs relative to the worktree's own top as well.
    const git = gitRoots(real ?? dir, { platform });
    if (git?.worktree) {
      const main = projectFor(snapshot, git.main, { platform });
      if (main) {
        add(main, git.top);
        const rel = real && real !== dir ? p.relative(real, git.top) : null;
        if (rel !== null && !rel.split(p.sep).includes("..")) add(main, p.resolve(dir, rel));
      }
    }
  }
  return [...out.values()];
}

/**
 * The snapshot the failure path may judge "no active rules" by (D5, D10): a current one the
 * sentinel vouches for (a known count it holds, the same store); otherwise none, and the
 * sentinel decides. With no sentinel, whatever was read.
 */
export function failSnapshot(g, active) {
  if (!active) return g?.snapshot ?? null;
  const s = g?.source === "current" ? g.snapshot : null;
  if (!s || !Number.isInteger(active.ruleCount)) return null;
  if (active.ruleCount > Number(s.ruleCount ?? 0)) return null;
  if (active.store_id && s.store_id !== active.store_id) return null;
  return s;
}

/**
 * When the check itself can't run (an internal error, an unreadable payload, rules that
 * can't be read or trusted while rules exist): the call runs (fail-open, 28 Nov 2026).
 * While a rule is active, `onFail(why)` records it (the hook log) and the user gets a
 * notice that the call ran unchecked; with none, nothing. Never an ask or a deny.
 */
export function failOpen(input, { host = "claude", snapshot = null, rulesExist = false, now = Date.now(), why = "couldn't check this call against your rules", onFail = null } = {}) {
  const active = snapshot ? activeRuleCount(snapshot, now) > 0 : rulesExist;
  if (!active) return null;
  onFail?.(why);
  const { cmd, name } = naming(snapshot);
  return noticeOnly(host, `${name}: ${why}, so this call ran unchecked · repair: \`${cmd} repair\``);
}

/**
 * Decide one PreToolUse call.
 * @returns {object|null} the JSON to print, or null for no output (the tool runs)
 */
function rulesBefore(input, { host = "claude", env = process.env, root, platform = process.platform, onWarning = null, onCheckFail = null, now = Date.now(), realpath = realOf, log = null, homes = null, gitRead = null } = {}) {
  const opts = root ? { root } : undefined;
  const { snapshot, warning, source } = loadGuards(opts);
  if (warning) onWarning?.(warning);
  if (!snapshot) {
    // Rules exist (the sentinel says so) but neither file can be read: can't check.
    if (readActive(opts)) return failOpen(input, { host, rulesExist: true, now, why: "can't read your rules right now", onFail: onCheckFail });
    return warning ? noticeOnly(host, warning) : null;
  }
  // The snapshot in use (current or last-good) must hold every rule the sentinel knows of
  // and come from its store: a truncated, stale or other-store guards.json can't read as
  // "fewer rules" (D5). A check against accidents and naive rewrites: a write past the
  // self-protection filter can forge both files (the filter's limit, stated).
  // rebuildGuards writes the sentinel first, so at worst a call runs unchecked (with a
  // notice) while a rule is being added. An unreadable sentinel ({}) can vouch only for the current file.
  const active = readActive(opts);
  if (active) {
    const unknown = !Number.isInteger(active.ruleCount);
    const behind = !unknown && active.ruleCount > Number(snapshot.ruleCount ?? 0);
    // L7 writers always record the store: a snapshot without one while the sentinel names one is not ours.
    const otherStore = Boolean(active.store_id && snapshot.store_id !== active.store_id);
    if (behind || otherStore || (unknown && source === "last-good")) {
      return failOpen(input, { host, rulesExist: true, now, why: source === "last-good" ? "can't read your newest rules right now" : "can't trust the rules file right now", onFail: onCheckFail });
    }
  }
  // Nothing in force: no folder lookups, no matching (the common case stays near node's start-up).
  if (activeRuleCount(snapshot, now) === 0) return null;
  // CLAUDE_PROJECT_DIR is Claude Code's; under another host it is an outer session's leftover.
  const sessionDir = host === "claude" ? env.CLAUDE_PROJECT_DIR || null : null;
  const callDir = input?.cwd || null;
  const dirs = [...new Set([sessionDir, callDir].filter(Boolean))];
  const here = projectsHere(snapshot, dirs, { platform, realpath });
  // A pause where the folder is (its own project: the first found) also pauses the global rules there.
  const pausedHere = Boolean(here[0] && pauseLive(here[0].project?.paused, now));
  const candidates = [];
  for (const p of here) {
    if (pauseLive(p.project?.paused, now)) continue;
    for (const r of Array.isArray(p.project?.rules) ? p.project.rules : []) candidates.push({ r, projectId: p.id, bases: [...p.bases] });
  }
  const first = here[0];
  for (const r of Array.isArray(snapshot.global?.rules) ? snapshot.global.rules : []) {
    // The starter safety policy is the user's own level (D18, L7b): a project's pause
    // doesn't lift it there; only a pause of every rule does (activeRuleCount above).
    if (pausedHere && r?.rule?.type !== "policy") continue;
    candidates.push({ r, projectId: first?.id ?? null, bases: first ? [...first.bases] : [callDir ?? sessionDir] });
  }
  // The policy's context, built once and only when a policy rule is judged (L7b design §3).
  let pctx = null;
  const policyContext = () => (pctx ??= lazyPolicyContext({ here, dirs, callDir, sessionDir, env, platform, realpath, homes, gitRead }));
  let bctx = null;
  // Codex hides the command's folder (D5): its branch is unknown there, so a branch rule applies.
  const branchContext = () => (bctx ??= host === "codex" ? { current: () => null, upstream: () => null } : branchContextOf({ dir: callDir ?? sessionDir, platform, gitRead }));
  const hits = [];
  for (const c of candidates) {
    if (!c.r || typeof c.r !== "object" || !c.r.rule) continue;
    // Command rules don't use the base; write rules match against every base (stricter is safe).
    const bases = c.r.rule?.type === "write" ? c.bases : c.bases.slice(0, 1);
    let res = { match: false };
    let call = null;
    for (const base of bases.length ? bases : [null]) {
      call = callOf(input, { host, platform, root: base ?? callDir ?? sessionDir });
      // Lazy: a family reads the folders it needs inside matchRule, whose catch turns a failed read into an ask.
      if (c.r.rule?.type === "policy") call.policy = policyContext();
      // Branch-aware rules (L7 D6): the folder's branch and upstream, read lazily from .git files.
      else if (Array.isArray(c.r.rule?.branches) && c.r.rule.branches.length) call.branch = branchContext();
      res = matchRule(c.r.rule, call);
      if (res.match || res.error) break;
    }
    if (!res.match && !res.error) continue;
    hits.push({ ...c, call, decision: res.error || res.incomplete ? "ask" : c.r.decision === "deny" ? "deny" : "ask" });
  }
  if (!hits.length) return null;
  const lead = hits.find((h) => h.decision === "deny") ?? hits[0];
  // One canonical call and one hash for allow-once, the message and the log (a large Write is hashed once).
  const canonical = canonicalCall(input, { host, cwd: host === "claude" ? realpath(callDir ?? "") ?? String(callDir ?? "") : undefined });
  const callHash = sha256(canonical);
  const writeLog = log ?? ((e) => appendRuleEvent(e, root ? { root, now } : { now }));
  const ruleIds = [...new Set(hits.map((h) => h.r.id).filter((id) => id !== undefined && id !== null))];
  const mode = typeof input?.permission_mode === "string" ? input.permission_mode.slice(0, 40) : null;
  // The user allowed exactly this call once (D9): every rule that stops it must be covered.
  if (ruleIds.length === hits.length && tryAllowOnce(snapshot, { callHash, projectId: lead.projectId ?? null, ruleIds, root: root ?? undefined, now })) {
    writeLog({ project: lead.projectId, rules: ruleIds.map((id) => ({ id })), decision: "passed", host, mode, callId: callHash.slice(0, 6), callHash });
    const { name } = naming(snapshot);
    return noticeOnly(host, `${name}: allowed once: rule ${ruleIds.join(", rule ")}`) ?? {};
  }
  const out = render(input, { host, snapshot, lead, hits, callId: callHash.slice(0, 6) });
  const final = out.hookSpecificOutput.permissionDecision;
  const notAllowable = final === "deny" ? allowability(canonical) : null;
  // Only a stop the user can be shown in full keeps any of its text (its call, its matched parts).
  const keepText = final === "deny" && !notAllowable;
  const entry = {
    project: lead.projectId,
    rules: hits.map((h) => ({ id: h.r.id ?? null, ...(keepText ? { matched: matchedParts(h.r.rule, h.call) } : {}) })),
    decision: final === "deny" ? "stopped" : "asked",
    host,
    mode,
    callId: callHash.slice(0, 6),
    callHash,
  };
  // A stop keeps its call, so the user can see it in full before allowing it once — unless
  // it can't be shown faithfully (too long, a secret, disguising characters): then no text.
  if (notAllowable) entry.notAllowable = notAllowable;
  else if (keepText) entry.call = canonical;
  writeLog(entry);
  return out;
}

function render(input, { host, snapshot, lead, hits, callId }) {
  const { cmd, name } = naming(snapshot);
  const id = lead.r.id ?? "?";
  const tool = String(input?.tool_name ?? "");
  const what = WRITE_TOOLS.has(tool) || /^\s*apply_patch\b/.test(String(input?.tool_input?.command ?? "")) ? "file change" : /^(?:read|grep|notebookread)$/i.test(tool) ? "file read" : "command";
  if (lead.r.rule?.type === "policy") return renderPolicy(input, { host, cmd, name, id, what, family: lead.r.rule.family, callId, more: hits.length - 1 });
  // Re-neutralised here too: a snapshot from an older writer may hold raw words (S4).
  const why = neutralText(lead.r.reason) || "a rule you set";
  const policyToo = hits.some((h) => h.r.rule?.type === "policy") ? " · also the starter safety policy" : "";
  const more = (hits.length > 1 ? ` (+${hits.length - 1} more)` : "") + policyToo;
  const base = `${name} rule ${id}${more}: ${why} · remove: \`${cmd} rules rm ${id}\` · pause rules here: \`${cmd} rules pause\``;
  const trial = toolDecision(lead.decision, { host, permissionMode: input?.permission_mode, reason: `Your rule ${id} (${why}) asks before this ${what}.`, notice: base });
  if (trial.hookSpecificOutput.permissionDecision !== "deny") return trial;
  return toolDecision("deny", {
    host,
    permissionMode: input?.permission_mode,
    reason: `Your rule ${id} (${why}) stops this ${what} here. Tell the user; only they can allow it.`,
    notice: `${base} · allow this once: \`${cmd} rules allow-once ${id} ${callId}\``,
  });
}

// ---- self-protection first (D12, D5 order) -----------------------------------------------

// The fast path: self-protection is loaded and run only when the call's text, with quotes,
// backslashes, carets and backticks removed, has one of the words it acts on (the same
// lists it uses: hooks/self-protect-words.mjs), a background `&`, or PowerShell's dynamic
// forms.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SP_ALT = [...new Set([...SPW.ENTRY_NAMES, ...SPW.VERB_WORDS, ...SPW.REPARENTING, ...SPW.TERMINALS, ...SPW.DESKTOP, ...SPW.INTERNAL_FILES, ...SPW.AGENTS, ...SPW.OTHER_TRIGGERS])].map(esc);
const SP_ENV = SPW.ENV_NAMES.map((n) => `${esc(n)}\\w*`);
const SP_TRIGGER = new RegExp(`(?<!\\w)(?:${[...SP_ALT, ...SP_ENV].join("|")})(?!\\w)|&\\s*(?:$|[;\\n)}!]|disown|wait)|\\biex\\b|invoke-expression|@args`, "im");
// Strong triggers: an incomplete parse, or a failed check, with one of these denies.
const STRONG = new RegExp(`(?<![\\w-])(?:ad|agent-daemon|teachonce|${PRODUCT.bin}|${PRODUCT.package})(?![\\w-])|\\.agent-daemon|agent-~|AD_TOOL_SHELL|AD_MEMORY_DB|run\\.mjs|hook\\.mjs|session-env|CLAUDE_ENV_FILE|disableAllHooks`, "i");

/** The command text of a shell call (the payload's command, cmd or action.command). */
export const callText = (input) => {
  const tin = input?.tool_input;
  const c = tin?.command ?? tin?.cmd ?? tin?.action?.command;
  return Array.isArray(c) ? c.map(String).join(" ") : typeof c === "string" ? c : "";
};
/** Does the call's text need self-protection's look? (Shell calls; writes are P2b's.) */
// Weak triggers for writes to ad's state (D12c): a home spelling as a cd, delete or move
// target, a glob or expansion under a home spelling, a .git pointer, the host's plugin
// records, links and mounts.
const HOME_W = String.raw`(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$env:HOME|%USERPROFILE%|%HOMEPATH%)`;
// The alternatives with no span after a word: linear in the text whatever it holds.
const STATE_LIGHT = [
  String.raw`\b(?:cd|pushd|chdir|set-location|sl|push-location)\s+${HOME_W}[\\/]?\.?(?:\s|$|[;&|)])`,
  String.raw`(?:^|[;&|(]\s*)cd\s*(?:$|[;&|)])`,
  String.raw`\{[^\s{}]*agent-`,
  String.raw`(?<![\w-])\.git(?![\w-])`,
  String.raw`installed_plugins|known_marketplaces|plugins[\\/](?:cache|marketplaces)`,
  String.raw`(?<![\w-])(?:ln|mklink|new-item|ni|mount|subst)(?![\w-])`,
  // Backslash spellings (\ is dropped before the main trigger), and a home spelling as a tree
  // command's destination or a last word.
  String.raw`\.agent-daemon|agent-~`,
  // D12 d, f, g: host config, the Windows folder, startup and persistence, shims.
  String.raw`\.claude\.json|(?<![\w-])\.(?:claude|codex)(?![\w-])|hooks\.json|config\.toml|\.mcp\.json`,
  String.raw`(?<![\w-])windows(?:[\\/.;\s]|$)|windir|systemroot|systemdrive|appdata|\$profile`,
  String.raw`register-scheduledtask|reg\s+import|\.gitconfig|\.git[\\/]config|git\s+config\b`,
  String.raw`\.(?:bash|zsh|ksh|tcsh|csh|input)rc|\.(?:bash_profile|bash_login|bash_logout|profile|zprofile|zshenv|zlogin|zlogout|login)(?![\w-])|sqliterc|config\.fish|fish[\\/]conf\.d|autostart|systemd[\\/]user|launchagents|\.desktop(?![\w-])|\.git[\\/]hooks|crontab|core\.hookspath|bash_env|(?<![\w-])env=(?:[/~]|\$home)|[\\/]run(?:once)?\b|schtasks|start menu|profile\.ps1|\$profile`,
  String.raw`[\\/](?:npx|node|nodejs|ad|agent-daemon|teachonce)(?:\.(?:cmd|exe|bat|ps1))?(?=$|[\s'";&|)])`,
  String.raw`(?:\s-C|\s-d|--directory|--target-directory|-DestinationPath|-Destination)[\s=]+["']?${HOME_W}`,
  String.raw`\s["']?${HOME_W}[\\/]?["']?\s*(?:$|[;&|)\n])`,
];
// The alternatives that span the rest of a word, a token or a command segment after a word (the
// verb's arguments, a token's tail): a regex tries each occurrence of the word and walks the span
// again, so a text that repeats the word costs the square of its length. Kept apart so the
// long-text scan (unreadTextVerdict) can do them once per segment instead.
const STATE_HEAVY = {
  agentBrace: String.raw`agent-[^\s]*\{`,
  rmFamily: String.raw`\b(?:rm|rmdir|mv|remove-item|ri|move-item|mi|del|rd|erase)\b[^;&|\n]{0,256}\s(?:${HOME_W}|\/|[A-Za-z]:\\?)[\\/]?(?:\s|$|[;&|)])`,
  homeGlob: String.raw`${HOME_W}[\\/][^\s;&|]*[*?[$]`,
  settingsJson: String.raw`settings[\w.-]*\.json`,
  systemctl: String.raw`systemctl\b[^;&|\n]{0,64}--user`,
  find: String.raw`\bfind\b[^;&|\n]{0,256}\s-(?:delete|exec|ok|fprint|fls)`,
};
const STATE_TRIGGER = new RegExp([...STATE_LIGHT, ...Object.values(STATE_HEAVY)].join("|"), "im");
/** The paths a file tool writes (Write, Edit, MultiEdit file_path; apply_patch headers). */
export const filePaths = (input) => {
  const tin = input?.tool_input ?? {};
  const name = String(input?.tool_name ?? "");
  if (/^apply_patch$/i.test(name)) return [...String(tin.command ?? tin.patch ?? tin.input ?? "").matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$/gm)].map((m) => m[1]);
  if (/^(?:write|edit|multiedit)$/i.test(name)) return [tin.file_path ?? tin.path].filter((x) => typeof x === "string");
  return null;
};
// ad's root as this machine spells it, for a payload cwd or a file path reached through a link.
const adRootText = () => {
  const r = process.env.AD_ROOT;
  return r && path.isAbsolute(r) ? r : path.join(os.homedir(), ".agent-daemon");
};
const realDeepest = (p) => {
  let cur = p;
  const tail = [];
  for (let i = 0; i < 64; i++) {
    try {
      return path.join(fs.realpathSync.native(cur), ...tail.reverse());
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return null;
      tail.push(path.basename(cur));
      cur = up;
    }
  }
  return null;
};
const insideAdState = (p) => {
  const t = String(p ?? "");
  if (!t) return false;
  const roots = [adRootText(), path.join(os.homedir(), ".agent-daemon")];
  const fold = process.platform === "win32" || process.platform === "darwin" ? (x) => x.toLowerCase() : (x) => x;
  const real = path.isAbsolute(t) ? realDeepest(t) : null;
  return [t, real].some((x) => x && (/(?:^|[\\/])\.agent-daemon(?:[\\/]|$)/i.test(x) || /(?:^|[\\/])session-env(?:[\\/]|$)/i.test(x) || roots.some((r) => fold(x).startsWith(fold(r)))));
};
// A copy, move, link or download that names a shim (two linear tests: no backtracking).
const COPY_VERB = /\b(?:cp|mv|install|ln|copy-item|cpi|copy|move-item|mi|move|rsync|scp|curl|wget|tee|dd)\b/i;
const SHIM_WORD = /(?:^|[\s\\/'"])(?:npx|node|nodejs|ad|agent-daemon|teachonce)(?:\.(?:cmd|exe|bat|ps1))?(?=$|[\s;&|)'"])/i;
export const selfProtectTriggered = (input) => {
  const files = filePaths(input);
  if (files) return files.some((p) => SP_TRIGGER.test(p) || STATE_TRIGGER.test(p) || insideAdState(p) || (input?.cwd && !path.isAbsolute(p) && insideAdState(input.cwd)));
  const raw = callText(input);
  const text = raw.replace(/["'\\^`]/g, "");
  const root = adRootText();
  // A payload cwd at the home folder or above, with a glob or ad's folder name in the text.
  const cwd = String(input?.cwd ?? "");
  const home = os.homedir();
  const atHome = Boolean(cwd) && (cwd === home || home.startsWith(cwd.endsWith(path.sep) ? cwd : cwd + path.sep)) && /[*?[]|agent/.test(raw);
  return /\$'|\$env:/i.test(raw) || SP_TRIGGER.test(text) || STATE_TRIGGER.test(raw) || STATE_TRIGGER.test(text) || (COPY_VERB.test(raw) && SHIM_WORD.test(raw)) || atHome || (Boolean(raw) && (raw.includes(root) || insideAdState(input?.cwd)));
};
/** A strong trigger in the call's text (or raw payload text). */
export const strongTrigger = (text) => STRONG.test(String(text ?? "").replace(/["'\\^`]/g, ""));

// A write or run signal in text the shell parser did not read whole (a command over the parser's
// size limit, or too tangled): a redirection, a program that writes, edits, unpacks or fetches
// into a file, or one that runs code (a shell, eval, source, a decoder piped into one, an
// interpreter, xargs, awk). Wide on purpose: this verdict only asks.
const RUN_WORDS = [
  "tee", "mv", "cp", "ln", "dd", "install", "truncate", "rsync", "rm", "rmdir", "unlink", "shred", "touch", "mkdir", "chmod", "chown", "jq", "perl", "ruby", "php", "lua", "python[\\d.]*", "node", "nodejs", "bun", "deno",
  "sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "eval", "exec", "source", "base64", "xxd", "xargs", "awk", "gawk", "mawk", "patch", "sponge", "ed", "ex", "unzip", "gunzip", "bunzip2", "7z", "cpio", "script",
  "set-content", "add-content", "out-file", "move-item", "copy-item", "new-item", "remove-item", "invoke-expression", "iex",
  "powershell", "pwsh", "make", "npx", "nohup", "split", "scp", "tclsh",
];
// The write or run signals with no span after a word: linear in the text whatever it holds.
const WRITE_LIGHT = [
  String.raw`>(?!\s*&\s*\d)(?!\s*/dev/(?:null|std(?:out|err))\b)`,
  String.raw`(?<![\w.-])(?:${RUN_WORDS.join("|")})(?![\w-])`,
  String.raw`(?:^|[\s;&|(])\.\s+\S`,
  String.raw`(?<![\w-])tar\s+-?[A-Za-z]*x`,
  String.raw`\x60[^\x60]*(?<![\w-])rev(?![\w-])`,
  String.raw`\$'[^']*\\[xu0-7]`,
];
// The ones with a span after a word ("word, then anywhere later in the command: an option"): a regex
// walks the span again for each occurrence of the word, so a text that repeats the word costs the
// square of its length. {word, tail, stop}: the first `word` in a command segment (up to `stop`, the
// segment's end) decides, as any later one's span is inside the first's.
const SEG = String.raw`[;&|\n]`;
const WRITE_HEAVY = [
  { word: String.raw`(?<![\w-])sed\b`, tail: String.raw`\s(?:-[A-Za-z]*i|--in-place)`, stop: SEG },
  { word: String.raw`(?<![\w-])curl\b`, tail: String.raw`\s(?:-[A-Za-z]*[oO]\b|--output|--remote-name)`, stop: SEG },
  { word: String.raw`(?<![\w-])wget\b`, tail: String.raw`\s(?:-[A-Za-z]*[OP]\b|--output-document|--directory-prefix)`, stop: SEG },
  { word: String.raw`(?<![\w-])sort\b`, tail: String.raw`\s(?:-[A-Za-z]*o\b|--output)`, stop: SEG },
  { word: String.raw`(?<![\w-])openssl\b`, tail: String.raw`\s-(?:out|outform|keyout)\b`, stop: SEG },
  { word: String.raw`(?<![\w-])gpg2?\b`, tail: String.raw`\s(?:-[A-Za-z]*o\b|--output)`, stop: SEG },
  { word: String.raw`(?<![\w-])(?:vim?|nvim|view)\b`, tail: String.raw`\s-(?:es|Es|s|S|c)\b`, stop: SEG },
  { word: String.raw`(?<![\w-])emacs\b`, tail: String.raw`\s--?batch`, stop: SEG },
  // (env's option is at the start of a token, and the span is the rest of the text.)
  { word: String.raw`(?<![\w-])env\s+`, tail: String.raw`(?:^|\s)(?:-[A-Za-z]*S|--split-string)`, stop: null },
  { word: String.raw`(?<![\w-])sed\b`, tail: String.raw`(?:/[gpiIm0-9]*[we][gpiIm0-9]*(?=['"\s;}]|$)|[0-9$;{}'"\s]w\s*\S)`, stop: String.raw`\n`, reach: true },
  { word: String.raw`\$\(`, tail: String.raw`(?<![\w-])rev(?![\w-])`, stop: String.raw`\)` },
];
// The plain regex form of the whole list: the spec the scan below must agree with on short text.
const WRITE_FULL = [
  ...WRITE_LIGHT,
  String.raw`(?<![\w-])git\s+(?:-\S+\s+)*(?:checkout|restore|apply|am|reset|clean|stash|merge|pull|rebase|cherry-pick|switch|read-tree|update-index)\b`,
  String.raw`(?<![\w-])(?:npm|pnpm|yarn|bun)\s+(?:-\S+\s+)*(?:run|run-script|exec|x|dlx)\b`,
  String.raw`(?<![\w-])sed\b[^;&|\n]*\s(?:-[A-Za-z]*i|--in-place)`,
  String.raw`(?<![\w-])curl\b[^;&|\n]*\s(?:-[A-Za-z]*[oO]\b|--output|--remote-name)`,
  String.raw`(?<![\w-])wget\b[^;&|\n]*\s(?:-[A-Za-z]*[OP]\b|--output-document|--directory-prefix)`,
  String.raw`(?<![\w-])sort\b[^;&|\n]*\s(?:-[A-Za-z]*o\b|--output)`,
  String.raw`(?<![\w-])openssl\b[^;&|\n]*\s-(?:out|outform|keyout)\b`,
  String.raw`(?<![\w-])gpg2?\b[^;&|\n]*\s(?:-[A-Za-z]*o\b|--output)`,
  String.raw`(?<![\w-])(?:vim?|nvim|view)\b[^;&|\n]*\s-(?:es|Es|s|S|c)\b`,
  String.raw`(?<![\w-])emacs\b[^;&|\n]*\s--?batch`,
  String.raw`(?<![\w-])env\s+(?:\S+\s+)*(?:-[A-Za-z]*S|--split-string)`,
  String.raw`(?<![\w-])sed\b[^\n]*(?:/[gpiIm0-9]*[we][gpiIm0-9]*(?=['"\s;}]|$)|[0-9$;{}'"\s]w\s*\S)`,
  String.raw`\$\([^)]*(?<![\w-])rev(?![\w-])`,
  String.raw`printf\s+(?:-\w+\s+)?["']?[^|;&\n]{0,200}\\[xu0-7]`,
];
const WRITE_OP = new RegExp(WRITE_FULL.join("|"), "i");
const WRITE_LIGHT_RE = new RegExp(WRITE_LIGHT.join("|"), "i");
const STATE_LIGHT_RE = new RegExp(STATE_LIGHT.join("|"), "im");
const STRONG_RE = STRONG;

// The segment rules for the protected names with an unbounded span after a word.
const STATE_RULES = [
  { word: "agent-", tail: String.raw`\{`, stop: String.raw`\s` },
  { word: String.raw`${HOME_W}[\\/]`, tail: String.raw`[*?[$]`, stop: String.raw`[\s;&|]` },
  { word: String.raw`settings`, tail: String.raw`\.json`, stop: String.raw`[^\w.-]` },
];
const compile = (rules, flags) =>
  rules.map((r) => ({ word: new RegExp(r.word, "gi"), tail: new RegExp(r.tail, flags), tailAt: new RegExp(r.tail, `${flags}y`), stop: r.stop === null ? null : new RegExp(r.stop, "g"), reach: r.reach === true }));
const STATE_SCAN = compile(STATE_RULES, "im");
const WRITE_SCAN = compile(WRITE_HEAVY, "i");

// A word, then a target within `maxGap` characters of it with no command separator between: the
// verbs and targets are found in one pass each (the nearest verb before a target is the one that
// counts), not one bounded window per occurrence of the verb, which costs the window times the
// number of verbs. The distances are the plain regexes' own ({0,256}, {0,64}, {0,200}).
const NEAR_STATE = [
  {
    verb: String.raw`\b(?:rm|rmdir|mv|remove-item|ri|move-item|mi|del|rd|erase)\b`,
    target: String.raw`\s(?:${HOME_W}|\/|[A-Za-z]:\\?)[\\/]?(?=\s|$|[;&|)])`,
    maxGap: 256,
    stop: SEG,
  },
  { verb: String.raw`\bfind\b`, target: String.raw`\s-(?:delete|exec|ok|fprint|fls)`, maxGap: 256, stop: SEG },
  { verb: String.raw`systemctl\b`, target: "--user", maxGap: 64, stop: SEG },
];
const NEAR_WRITE = [
  // (printf's own prefix: white space, an option, a quote; the escape then sits within 200 characters.)
  { verb: String.raw`printf\s+(?:-\w+\s+)?["']?`, target: String.raw`\\[xu0-7]`, maxGap: 200, stop: String.raw`[|;&\n]` },
];
const compileNear = (rules, flags) => rules.map((r) => ({ verb: new RegExp(r.verb, "gi"), target: new RegExp(r.target, `g${flags}`), stop: new RegExp(r.stop, "g"), maxGap: r.maxGap }));
const STATE_NEAR = compileNear(NEAR_STATE, "im");
const WRITE_NEAR = compileNear(NEAR_WRITE, "i");

/** Is there a target within the rule's distance after a verb, with no separator between them? One pass over each. */
function nearHits(text, { verb, target, stop, maxGap }) {
  verb.lastIndex = 0;
  stop.lastIndex = 0;
  target.lastIndex = 0;
  let vEnd = -1;
  let lastStop = -1;
  let nextVerb = verb.exec(text);
  let nextStop = stop.exec(text);
  let m;
  while ((m = target.exec(text))) {
    const at = m.index;
    while (nextVerb && nextVerb.index + nextVerb[0].length <= at) {
      vEnd = nextVerb.index + nextVerb[0].length;
      nextVerb = verb.exec(text);
    }
    while (nextStop && nextStop.index < at) {
      lastStop = nextStop.index;
      nextStop = stop.exec(text);
    }
    if (vEnd >= 0 && at - vEnd <= maxGap && lastStop < vEnd) return true;
    if (m[0].length === 0) target.lastIndex++;
  }
  return false;
}

// `git` and the package managers: the verb follows the word and any number of option tokens
// (`git -c x checkout`). A regex tries every occurrence of the word, and a text whose option tokens
// hold the word again (`git -x.git -x.git …`) walks the same tokens for each. An occurrence inside
// those tokens ends at the same place as the one before it, so the walk continues from where the
// last one ended.
const CHAIN_RULES = [
  { word: /(?<![\w-])git(?=\s)/gi, verb: /(?:checkout|restore|apply|am|reset|clean|stash|merge|pull|rebase|cherry-pick|switch|read-tree|update-index)\b/iy },
  { word: /(?<![\w-])(?:npm|pnpm|yarn|bun)(?=\s)/gi, verb: /(?:run|run-script|exec|x|dlx)\b/iy },
];
const CHAIN = /\s+(?:-\S+\s+)*/y;
function chainHits(text, { word, verb }) {
  word.lastIndex = 0;
  let m;
  while ((m = word.exec(text))) {
    const from = m.index + m[0].length;
    CHAIN.lastIndex = from;
    if (!CHAIN.test(text)) continue;
    const end = CHAIN.lastIndex;
    verb.lastIndex = end;
    if (verb.test(text)) return true;
    word.lastIndex = Math.max(from, end);
  }
  return false;
}

/** Does `rule`'s word occur in `text` with its tail after it, before the segment's end? One pass: each segment is looked at once. */
function ruleHits(text, rule) {
  const { word, tail, stop } = rule;
  word.lastIndex = 0;
  let m;
  while ((m = word.exec(text))) {
    const from = m.index + m[0].length;
    let end = text.length;
    if (stop) {
      stop.lastIndex = from;
      const e = stop.exec(text);
      if (e) end = e.index;
    }
    // (`reach`: the tail may run on past a line's end, over the blank space to the next word.)
    let tailEnd = end;
    if (rule.reach) {
      while (tailEnd < text.length && /\s/.test(text[tailEnd])) tailEnd++;
      tailEnd = Math.min(text.length, tailEnd + 1);
    }
    if (tail.test(text.slice(from, tailEnd))) return true;
    // (A tail that starts with white space may use the newline that ends the segment: `vim` NL `-es`.)
    if (stop && text[end] === "\n") {
      rule.tailAt.lastIndex = end;
      if (rule.tailAt.test(text)) return true;
    }
    // (No stop: the span is the rest of the text, and the first word's holds every later one's.)
    if (!stop) return false;
    word.lastIndex = Math.max(end, from);
  }
  return false;
}

/**
 * Text over `maxChars` is not scanned whole, and a scan past `budgetMs` stops: the answer is ask,
 * after a look at the start and the end of the text for protected names (below). The budget is a
 * check between rules; every rule is linear in the text (see unreadTextVerdict), so none runs long.
 */
export const UNREAD_LIMITS = Object.freeze({ maxChars: 4 * 1024 * 1024, budgetMs: 1500, edgeChars: 64 * 1024 });

/** Does the text name anything protected? (The strong words, the state and host-config names.) */
function protectedIn(text) {
  const flat = text.replace(/["'\\^`]/g, "");
  if (STRONG_RE.test(flat)) return true;
  for (const t of flat === text ? [text] : [text, flat]) {
    if (STATE_LIGHT_RE.test(t)) return true;
    for (const r of STATE_SCAN) if (ruleHits(t, r)) return true;
    for (const r of STATE_NEAR) if (nearHits(t, r)) return true;
  }
  return false;
}

/** Past a budget the answer is ask; a protected name in the first or last `edgeChars` of the text is still a deny. */
function overrun(raw) {
  const e = UNREAD_LIMITS.edgeChars;
  const edges = raw.length > 2 * e ? [raw.slice(0, e), raw.slice(-e)] : [raw];
  try {
    if (edges.some((t) => protectedIn(t))) return "deny";
  } catch {
    // an edge that can't be read leaves the answer at ask
  }
  return "ask";
}

/**
 * What to do with text the shell parser did not read whole, or a check ran out of budget on:
 * "deny" when it names anything protected (the strong words, or the state and host-config names
 * that select self-protection's weak triggers); else "ask" when any write or run signal shows
 * (the user can approve a legitimate long command); else null (a long read-only command is not
 * a bypass, so it stays a fail-open). The scan is linear in the text: regexes with no span after
 * a word run whole, a span after a word is looked at once per command segment (ruleHits), a
 * verb and a target within a distance in one pass over each (nearHits), and an option chain
 * once per chain (chainHits). Past a size or time budget (UNREAD_LIMITS), or on any error, the
 * answer is "ask" (a "deny" when the text's start or end names something protected): a check
 * that can't finish never lets a call through unseen.
 * @returns {"deny"|"ask"|null}
 */
export const unreadTextVerdict = (text, { maxChars = UNREAD_LIMITS.maxChars, budgetMs = UNREAD_LIMITS.budgetMs } = {}) => {
  let raw = "";
  try {
    raw = String(text ?? "");
    if (raw.length > maxChars) return overrun(raw);
    const deadline = Date.now() + budgetMs;
    const over = () => Date.now() > deadline;
    const flat = raw.replace(/["'\\^`]/g, "");
    const forms = flat === raw ? [raw] : [raw, flat];
    if (STRONG_RE.test(flat)) return "deny";
    for (const t of forms) {
      if (STATE_LIGHT_RE.test(t)) return "deny";
      for (const r of STATE_SCAN) {
        if (ruleHits(t, r)) return "deny";
        if (over()) return overrun(raw);
      }
      for (const r of STATE_NEAR) {
        if (nearHits(t, r)) return "deny";
        if (over()) return overrun(raw);
      }
    }
    for (const t of forms) {
      if (WRITE_LIGHT_RE.test(t)) return "ask";
      for (const r of CHAIN_RULES) {
        if (chainHits(t, r)) return "ask";
        if (over()) return overrun(raw);
      }
      for (const r of WRITE_SCAN) {
        if (ruleHits(t, r)) return "ask";
        if (over()) return overrun(raw);
      }
      for (const r of WRITE_NEAR) {
        if (nearHits(t, r)) return "ask";
        if (over()) return overrun(raw);
      }
    }
    return null;
  } catch {
    return typeof raw === "string" && raw.length ? overrun(raw) : "ask";
  }
};

/**
 * Every check the scan runs, by name, and the source of each whole-text regex part: for the tests that
 * time each of them on hostile text (a check that is not linear shows there, not in a hook).
 */
export const UNREAD_CHECKS = Object.freeze([
  ["strong", (t) => STRONG_RE.test(t)],
  ["state-light", (t) => STATE_LIGHT_RE.test(t)],
  ["write-light", (t) => WRITE_LIGHT_RE.test(t)],
  ...STATE_SCAN.map((r, i) => [`state-scan-${i}`, (t) => ruleHits(t, r)]),
  ...STATE_NEAR.map((r, i) => [`state-near-${i}`, (t) => nearHits(t, r)]),
  ...CHAIN_RULES.map((r, i) => [`chain-${i}`, (t) => chainHits(t, r)]),
  ...WRITE_SCAN.map((r, i) => [`write-scan-${i}`, (t) => ruleHits(t, r)]),
  ...WRITE_NEAR.map((r, i) => [`write-near-${i}`, (t) => nearHits(t, r)]),
]);
export const UNREAD_PARTS = Object.freeze({ strong: [STRONG.source], state: STATE_LIGHT, write: WRITE_LIGHT });

/** The same verdict from the plain regexes (quadratic on a text that repeats a word): the reference the scan is tested against, short text only. */
export const unreadTextVerdictPlain = (text) => {
  const raw = String(text ?? "");
  const flat = raw.replace(/["'\\^`]/g, "");
  if (STRONG.test(flat) || STATE_TRIGGER.test(raw) || STATE_TRIGGER.test(flat)) return "deny";
  return WRITE_OP.test(raw) || WRITE_OP.test(flat) ? "ask" : null;
};

/** The decision self-protection prints: the model is told to tell the user; nothing lowering is named (S4). */
export function selfProtectDecision(sp, input, host = "claude") {
  return toolDecision(sp.decision, {
    host,
    permissionMode: input?.permission_mode,
    reason: `ad's self-protection stops this call: ${sp.why}. Tell the user.`,
    notice: `ad: self-protection (${sp.class}) stopped a call: ${sp.why}`,
  });
}

/** The starter safety policy's messages (L7b design §4): it asks before; the model is told no command (S4). */
function renderPolicy(input, { host, cmd, name, id, what, family, callId, more }) {
  const text = FAMILY_TEXT[family] ?? "a command the starter safety policy asks before";
  const base = `${name} starter safety policy (rule ${id}${more > 0 ? `, +${more} more` : ""}): asks before ${text} · turn it off: \`${cmd} safety off\` · pause every rule: \`${cmd} rules pause --all\``;
  const trial = toolDecision("ask", { host, permissionMode: input?.permission_mode, reason: `The user's starter safety policy asks before this ${what}: ${text}.`, notice: base });
  if (trial.hookSpecificOutput.permissionDecision !== "deny") return trial;
  return toolDecision("deny", {
    host,
    permissionMode: input?.permission_mode,
    reason: `The user's starter safety policy stops this ${what} here: ${text}. Tell the user; only they can allow it.`,
    notice: `${base} · allow this once: \`${cmd} rules allow-once ${id} ${callId}\``,
  });
}

/**
 * Decide one PreToolUse call: self-protection first (opts.selfProtect, its result for this
 * call), then the rules. A deny from either wins; pause and allow-once never lift
 * self-protection.
 * @returns {object|null} the JSON to print, or null for no output (the tool runs)
 */
export function toolBefore(input, opts = {}) {
  const sp = opts.selfProtect ?? null;
  if (sp?.decision === "deny") return selfProtected(sp, input, opts);
  const out = rulesBefore(input, opts);
  if (sp?.decision === "ask" && out?.hookSpecificOutput?.permissionDecision !== "deny") return selfProtected(sp, input, opts);
  return out;
}

// A self-protection decision, counted in the rule events (report's rules section, D20): its
// class only, never the command.
function selfProtected(sp, input, opts) {
  const mode = typeof input?.permission_mode === "string" ? input.permission_mode.slice(0, 40) : null;
  const entry = { decision: "self-protect", outcome: sp.decision, class: typeof sp.class === "string" ? sp.class.slice(0, 40) : null, host: opts.host ?? "claude", mode };
  (opts.log ?? ((e) => appendRuleEvent(e, opts.root ? { root: opts.root } : {})))(entry);
  return selfProtectDecision(sp, input, opts.host);
}

/**
 * What the policy matcher needs about this folder (L7b design §3): the user's home folders,
 * every spelling of the project folder (registered roots, the git top, a worktree's top),
 * and — read only when a push needs them — the current and default branches.
 */
function policyContextOf({ here, dirs, callDir, sessionDir, env, platform, realpath, homes, gitRead }) {
  const homeList = [];
  const addHome = (h) => {
    if (!h || homeList.includes(h)) return;
    homeList.push(h);
    const real = realpath(h);
    if (real && !homeList.includes(real)) homeList.push(real);
  };
  if (Array.isArray(homes)) homes.forEach(addHome);
  else {
    addHome(env.HOME);
    addHome(env.USERPROFILE);
    try {
      addHome(os.homedir());
    } catch {
      // no home folder known: the expansions find nothing
    }
  }
  const roots = new Set();
  for (const p of here) for (const b of p.bases) if (b) roots.add(b);
  // The git top as the folder spells it and as its real path (a linked folder names both).
  for (const d of dirs) {
    for (const spelled of new Set([d, realpath(d) ?? d])) {
      const g = gitRoots(spelled, { platform });
      if (g?.top) roots.add(g.top);
    }
  }
  const dir = callDir ?? sessionDir;
  const read = gitRead ?? { currentBranch: (d) => currentBranch(d, { platform }), defaultBranches: (d) => defaultBranches(d, { platform }) };
  return { homes: homeList, project_root: [...roots], current_branch: () => (dir ? read.currentBranch(dir) : null), default_branches: () => (dir ? read.defaultBranches(dir) : ["main", "master"]) };
}

/** The branch facts a branch-aware rule needs (L7 D6): the folder's current branch and a branch's upstream, each read once. */
function branchContextOf({ dir, platform, gitRead }) {
  const read = gitRead ?? {};
  let cur;
  const ups = new Map();
  return {
    current: () => {
      if (cur === undefined) cur = dir ? (read.currentBranch ?? ((d) => currentBranch(d, { platform })))(dir) : null;
      return cur;
    },
    upstream: (b) => {
      if (!ups.has(b)) ups.set(b, dir ? (read.upstreamMerge ?? ((d, x) => upstreamMerge(d, x, { platform })))(dir, b) : null);
      return ups.get(b);
    },
  };
}

/** The policy context with the folder reads deferred until a family asks for them (latency). */
function lazyPolicyContext(args) {
  let built = null;
  const get = () => (built ??= policyContextOf(args));
  return {
    get homes() {
      return get().homes;
    },
    get project_root() {
      return get().project_root;
    },
    current_branch: () => get().current_branch(),
    default_branches: () => get().default_branches(),
  };
}
