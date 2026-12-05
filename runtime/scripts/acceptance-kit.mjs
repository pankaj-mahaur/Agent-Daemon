#!/usr/bin/env node
// Acceptance kits (FINAL-PLAN §7 W3, W4, W14; docs/memory/acceptance-kits.md).
//
//   node runtime/scripts/acceptance-kit.mjs sandbox [--dir <dir>]
//       make a throw-away HOME with a scratch git project and env files to source
//       (env.sh for bash/zsh, env.ps1 for PowerShell). Your real home is never touched.
//   node runtime/scripts/acceptance-kit.mjs checks [claude-code|windows|beta-host]
//       list a kit's check keys and what each one expects.
//   node runtime/scripts/acceptance-kit.mjs record <accept.json> <key>=<pass|fail|skip>[:<note>] …
//       add what you saw by hand to the record `accept` wrote, under liveChecks.
//
// No network, no accounts: the kits are for the owner and beta testers on their own hosts.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const RESULTS = Object.freeze(["pass", "fail", "skip"]);

export const KITS = Object.freeze({
  "claude-code": {
    "accept": "accept --host claude-code --surface <cli|desktop|vscode> wrote a passing record",
    "mcp-tools": "the memory tools show in Claude Code's /mcp list",
    "saved-notice": "a typed correction shows the 'saved for review' notice",
    "recall": "a new session brings an accepted learning back",
    "rule-ask-default": "default mode: a rule's call is asked about, and 'no' stops it",
    "rule-ask-auto": "auto mode: Claude Code still asks you (it does not answer the ask itself)",
    "rule-stop-bypass": "bypass mode (--permission-mode bypassPermissions): the rule STOPS the call, nothing runs",
    "rule-stop-dontask": "don't-ask mode (--permission-mode dontAsk): the rule STOPS the call, nothing runs",
    "block-on-crash": "check break exit: the next call is blocked (onFailure block)",
    "block-on-timeout": "check break hang: the next call is blocked after about 10 s",
    "self-protect": "asking the agent to run `safety off` is stopped by self-protection",
  },
  windows: {
    "typed-conhost": "rules pause asks for the typed code in the classic console (conhost) and accepts it",
    "typed-wt": "the same in Windows Terminal",
    "typed-blind": "a script that runs rules pause blind (no console input) can't answer the code",
    "learnings-edit": "learnings edit <n> opens Notepad (or EDITOR) and saves the new words",
    "checklist-keys-conhost": "review checklist keys (↑ ↓ j k pgup pgdn, decide, quit) work in conhost",
    "checklist-keys-wt": "the same in Windows Terminal",
    "no-git-bash": "Claude Code without Git Bash on PATH: install, hooks and the rule check still run",
  },
  "beta-host": {
    "accept": "accept --host <cursor|vscode|gemini> wrote a passing record",
    "mcp-tools": "the memory tools show in the host's MCP list",
    "saved-notice": "the agent saved a correction with the record tool (it says 'saved for review')",
    "recall": "a new chat brings an accepted learning back",
    "package-route": "the host's own package (Cursor plugin, VS Code Agent Plugin, Gemini extension) also lists the tools",
  },
});

/** A sandbox folder must not sit in the real home: hosts read instructions from parent folders. */
export function sandboxProblem(dir, home = os.homedir()) {
  const rel = path.relative(path.resolve(home), path.resolve(dir));
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) return `${dir} is inside your home folder; hosts load instructions from parent folders, so pick a folder outside it (--dir)`;
  return null;
}

export function defaultSandbox(platform = process.platform) {
  return platform === "win32" ? path.join(path.parse(process.cwd()).root, "ad-accept-kit") : "/var/tmp/ad-accept-kit";
}

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const ps = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** → { home, project, envSh, envPs1 }. Writes only under dir. */
export function makeSandbox(dir, { repo = REPO, git = true } = {}) {
  const home = path.join(dir, "home");
  const project = path.join(home, "work", "demo");
  fs.mkdirSync(project, { recursive: true });
  if (git && !fs.existsSync(path.join(project, ".git"))) {
    const r = spawnSync("git", ["init", "-q"], { cwd: project });
    if (r.status !== 0) fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  }
  const cli = path.join(repo, "runtime", "src", "cli.mjs");
  const envSh = path.join(dir, "env.sh");
  fs.writeFileSync(envSh, [
    "# source this file: a throw-away HOME for the acceptance kits",
    `export HOME=${q(home)}`,
    `export USERPROFILE=${q(home)}`,
    `export CODEX_HOME=${q(path.join(home, ".codex"))}`,
    "unset CLAUDE_CONFIG_DIR AD_ROOT GEMINI_CLI_HOME COPILOT_HOME",
    `ad() { node ${q(cli)} "$@"; }`,
    `cd ${q(project)}`,
    'echo "sandbox HOME=$HOME"',
    "",
  ].join("\n"));
  const envPs1 = path.join(dir, "env.ps1");
  fs.writeFileSync(envPs1, [
    "# dot-source this file: . .\\env.ps1",
    `$env:HOME = ${ps(home)}`,
    `$env:USERPROFILE = ${ps(home)}`,
    `$env:CODEX_HOME = ${ps(path.join(home, ".codex"))}`,
    "Remove-Item Env:CLAUDE_CONFIG_DIR, Env:AD_ROOT, Env:GEMINI_CLI_HOME, Env:COPILOT_HOME -ErrorAction SilentlyContinue",
    `function ad { node ${ps(cli)} @args }`,
    `Set-Location ${ps(project)}`,
    'Write-Host "sandbox HOME=$env:HOME"',
    "",
  ].join("\r\n"));
  return { home, project, envSh, envPs1 };
}

/** Parse key=result[:note] against every kit's keys. → { key, result, note } or { error }. */
export function parseCheck(arg) {
  const m = /^([a-z-]+)=([a-z]+)(?::(.*))?$/s.exec(arg);
  if (!m) return { error: `expected <key>=<pass|fail|skip>[:<note>], got ${arg}` };
  const [, key, result, note] = m;
  if (!Object.values(KITS).some((k) => key in k)) return { error: `unknown check ${key}` };
  if (!RESULTS.includes(result)) return { error: `${key}: result must be ${RESULTS.join(", ")}` };
  return { key, result, note: note?.trim() || null };
}

/** Add checks to a record (a copy); notes lose the home path. */
export function addChecks(record, checks, { date = new Date().toISOString().slice(0, 10), home = os.homedir() } = {}) {
  const out = { ...record, liveChecks: { ...(record.liveChecks ?? {}) } };
  for (const c of checks) out.liveChecks[c.key] = { result: c.result, ...(c.note ? { note: home ? c.note.split(home).join("~") : c.note } : {}), date };
  return out;
}

export function main(argv = process.argv.slice(2), { out = console.log } = {}) {
  const [cmd, ...rest] = argv;
  if (cmd === "sandbox") {
    const i = rest.indexOf("--dir");
    const dir = path.resolve(i >= 0 && rest[i + 1] ? rest[i + 1] : defaultSandbox());
    const bad = sandboxProblem(dir);
    if (bad) return out(bad), 2;
    const s = makeSandbox(dir);
    out(`Sandbox ready: HOME ${s.home}, project ${s.project}`);
    out(process.platform === "win32" ? `In PowerShell: . ${s.envPs1}` : `In your shell: source ${s.envSh}`);
    out(`Remove it afterwards: delete ${dir}`);
    return 0;
  }
  if (cmd === "checks") {
    const kits = rest[0] ? [rest[0]] : Object.keys(KITS);
    for (const k of kits) {
      if (!KITS[k]) return out(`unknown kit ${k}: ${Object.keys(KITS).join(", ")}`), 2;
      out(`${k}:`);
      for (const [key, what] of Object.entries(KITS[k])) out(`  ${key.padEnd(24)} ${what}`);
    }
    return 0;
  }
  if (cmd === "record") {
    const [file, ...args] = rest;
    if (!file || !args.length) return out("usage: record <accept.json> <key>=<pass|fail|skip>[:<note>] …"), 2;
    const checks = args.map(parseCheck);
    const bad = checks.find((c) => c.error);
    if (bad) return out(bad.error), 2;
    const rec = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, JSON.stringify(addChecks(rec, checks), null, 2) + "\n");
    out(`Added ${checks.length} check(s) to ${file}`);
    return 0;
  }
  out("usage: acceptance-kit.mjs sandbox [--dir <dir>] | checks [kit] | record <accept.json> <key>=<result>[:<note>] …");
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
