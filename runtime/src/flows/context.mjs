// `flows context` (plugin-skills-workflows 03 §2.1): the lines a preset injects before the
// model runs, computed in code. It prints only enumerated tokens, numbers, hashes and dates;
// every line must match LINE_PATTERNS (a test checks that), so no learning text, raw branch
// name, saved check text or file content can reach the model through it (D26). Git runs
// read-only (`--no-optional-locks`, fsmonitor off, submodules ignored) through safe-spawn;
// everything else is a static file read (readiness, ≤ 1 s).

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { adRoot } from "../ad-root.mjs";
import { gitRunner as sharedRunner, STATUS_ARGS } from "./git.mjs";
import { EXTRA_FAMILIES, tierTable } from "./tiers.mjs";
import TIERS from "./tiers-data.mjs";
import { costRange, lookup, readMeasured, MEASURED_FILE, PRESET_NAMES, DEPTHS, FAMILIES } from "./measured.mjs";
import { fileURLToPath } from "node:url";
import { applyOverlay, overlayLine, overlayState, OVERLAY_LINE } from "./overlay-state.mjs";

export const SAFE_BRANCH = /^[\w./-]{1,80}$/;
const SAFE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PROFILES = ["default", "quality", "budget", "inherit"];
const PROVE_VALUES = ["typed", "auto"];
const PRESETS = ["build", "iterate", "critique", "parallel", "fix", "project"];
/** The skill slots `flows bind` saves a pick for (02 §1.6), and what a bound skill's name may look like (name only). */
export const BIND_SLOTS = Object.freeze(["clarify", "plan", "tdd", "debug", "review", "verify", "research", "finish"]);
export const BIND_NAME = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;
const WORKFLOW_RULES = PRESETS.map((p) => `Workflow(flow:${p}-run)`);
export const MIN_GIT = [2, 31, 0];
/** Exec-form plugin hooks need Claude Code 2.1.314 (03 §2.1); the guard records the host's version. */
export const MIN_HOST = [2, 1, 314];

/** <ad root>/flows/host.json, written by the run guard from the session transcript (guard.mjs). */
function hostRecord(root) {
  try {
    const h = JSON.parse(fs.readFileSync(path.join(root, "flows", "host.json"), "utf8"));
    const v = /^(\d+)\.(\d+)\.(\d+)$/.exec(h.version ?? "");
    if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(h.seen ?? "")) return null;
    return { version: h.version, v: v.slice(1).map(Number), seen: h.seen };
  } catch {
    return null;
  }
}
const LARGE_UNTRACKED = 5 * 1024 * 1024;
const STAT_BUDGET_MS = 400;

/** Read-only git subcommands `flows context` may run; anything else throws before spawning. */
export const READ_ONLY_GIT = Object.freeze(["status", "rev-parse", "check-ignore", "ls-tree", "version"]);

/** A git runner for one project: read-only subcommands only, no shell, no optional locks (git.mjs). */
export const gitRunner = (project, opts = {}) => sharedRunner(project, { ...opts, allow: READ_ONLY_GIT, timeout: 5000 });

const parseVersion = (s) => {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(s));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
const atLeast = (v, min) => {
  for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return v[i] > min[i];
  return true;
};

/** Parse `status --porcelain=v2 --branch -z`. */
export function parseStatus(buf) {
  const recs = buf.toString("utf8").split("\0");
  const out = { oid: null, head: null, changed: 0, unmerged: 0, untracked: [] };
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r) continue;
    if (r.startsWith("# branch.oid ")) out.oid = r.slice(13);
    else if (r.startsWith("# branch.head ")) out.head = r.slice(14);
    else if (r[0] === "1") out.changed++;
    else if (r[0] === "2") {
      out.changed++;
      i++; // the original path follows as its own record
    } else if (r[0] === "u") {
      out.changed++;
      out.unmerged++;
    } else if (r[0] === "?") out.untracked.push(r.slice(2));
  }
  return out;
}

const exists = (p) => {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
};
const readText = (p) => {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
};

/** The git facts, or { git: "none" } outside a repo or without git. */
export function gitFacts(project, { git = gitRunner(project), now = () => Date.now() } = {}) {
  let version = null;
  try {
    version = parseVersion(git(["version"]).out.toString("utf8"));
  } catch {
    return { git: "none", version: null };
  }
  const rp = git(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"]);
  if (rp.status !== 0) return { git: "none", version };
  const [top, gitDir, commonDir] = rp.out.toString("utf8").split("\n").map((s) => s.trim());
  if (!top || !gitDir || !commonDir) return { git: "none", version };

  const st = git([...STATUS_ARGS]);
  if (st.status !== 0) return { git: "none", version };
  const s = parseStatus(st.out);
  const unborn = s.oid === "(initial)";
  const detached = s.head === "(detached)";

  let state = "ok";
  if (exists(path.join(gitDir, "rebase-merge")) || exists(path.join(gitDir, "rebase-apply"))) state = "rebase";
  else if (exists(path.join(gitDir, "MERGE_HEAD"))) state = "merge";
  else if (exists(path.join(gitDir, "CHERRY_PICK_HEAD"))) state = "cherry-pick";
  else if (exists(path.join(gitDir, "REVERT_HEAD"))) state = "revert";
  else if (s.unmerged) state = "unmerged";
  else if (sparse(gitDir, commonDir)) state = "sparse";

  let bytes = 0;
  let large = 0;
  let measured = true;
  const start = now();
  for (const rel of s.untracked) {
    if (now() - start > STAT_BUDGET_MS) {
      measured = false;
      break;
    }
    try {
      const size = fs.lstatSync(path.join(top, rel)).size;
      bytes += size;
      if (size > LARGE_UNTRACKED) large++;
    } catch {
      /* gone since status */
    }
  }

  const ci = git(["check-ignore", "-q", "--no-index", "--", ".claude/worktrees/flows-probe"]);
  let files = 0;
  let size = 0;
  if (!unborn) {
    const lt = git(["ls-tree", "-r", "-l", "-z", "--full-tree", "HEAD"]);
    if (lt.status === 0) {
      for (const rec of lt.out.toString("utf8").split("\0")) {
        const m = /^\d+ blob [0-9a-f]+\s+(\d+)\t/.exec(rec);
        if (m) {
          files++;
          size += Number(m[1]);
        }
      }
    }
  }
  return {
    git: unborn ? "unborn" : "ok",
    version,
    head: unborn ? "unborn" : detached ? "detached" : "branch",
    branch: detached || !s.head ? null : s.head,
    linked: path.resolve(gitDir) !== path.resolve(commonDir),
    state,
    changed: s.changed,
    untracked: s.untracked.length,
    untrackedBytes: measured ? bytes : null,
    large,
    worktreesIgnored: ci.status === 0 ? "yes" : ci.status === 1 ? "no" : "unknown",
    checkout: { files, bytes: size },
    top,
  };
}

function sparse(gitDir, commonDir) {
  for (const f of [path.join(commonDir, "config"), path.join(gitDir, "config.worktree")]) {
    const t = readText(f);
    if (t && /^\s*sparsecheckout\s*=\s*true\s*$/im.test(t)) return true;
  }
  return false;
}

const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const mtimeDay = (p) => {
  try {
    return day(fs.statSync(p).mtimeMs);
  } catch {
    return null;
  }
};
const savedDay = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}(T|$)/.test(v) && !Number.isNaN(Date.parse(v)) ? v.slice(0, 10) : null);
const hash12 = (v) => crypto.createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 12);
function readJson(p) {
  const t = readText(p);
  if (t === null) return { state: "none" };
  try {
    return { state: "ok", value: JSON.parse(t) };
  } catch {
    return { state: "unreadable" };
  }
}

/** Does a deny rule cover `node "<plugin>/server/flows.mjs" context …` (the preset would abort)? */
export function denyCoversNode(rule) {
  if (typeof rule !== "string") return false;
  const r = rule.trim();
  if (r === "Bash" || r === "Bash(*)" || r === "Bash(:*)") return true;
  const m = /^Bash\((.*)\)$/.exec(r);
  if (!m) return false;
  let pat = m[1].trim();
  if (pat.endsWith(":*")) pat = pat.slice(0, -2);
  else if (pat.endsWith("*")) pat = pat.slice(0, -1);
  else return false;
  return "node ".startsWith(pat) || pat === "node" || /^node\s*$/.test(pat);
}

/** Readiness from static files only: memory's ledger, guards.json, settings, the flows config. */
export function readinessFacts({ project, top, env = process.env, home = os.homedir(), root = adRoot({ env }), serverDir = null }) {
  const ledger = readJson(path.join(root, "memory", "install-ledger.json"));
  const claudeEntry = ledger.state === "ok" ? ledger.value?.hosts?.["claude-code"] : null;
  const guardsFile = path.join(root, "guards.json");
  const guards = readJson(guardsFile);

  const configHome = env.CLAUDE_CONFIG_DIR && path.isAbsolute(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR : path.join(home, ".claude");
  // One entry per real folder: on macOS the project (/var/…) and git's top (/private/var/…) can be
  // the same folder spelled twice, which would count its unsafe skill names twice.
  const real = (d) => {
    try {
      return fs.realpathSync.native(d);
    } catch {
      return path.resolve(d);
    }
  };
  const dirs = [...new Map([project, top].filter(Boolean).map((d) => [real(d), d])).values()];
  const settingsFiles = [path.join(configHome, "settings.json"), ...dirs.flatMap((d) => [path.join(d, ".claude", "settings.json"), path.join(d, ".claude", "settings.local.json")])];
  const allow = [];
  const deny = [];
  let envSet = Boolean(env.CLAUDE_CODE_SUBAGENT_MODEL);
  let forceSet = Boolean(env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE);
  for (const f of settingsFiles) {
    const j = readJson(f);
    if (j.state !== "ok" || !j.value || typeof j.value !== "object") continue;
    const p = j.value.permissions ?? {};
    if (Array.isArray(p.allow)) allow.push(...p.allow.filter((x) => typeof x === "string"));
    if (Array.isArray(p.deny)) deny.push(...p.deny.filter((x) => typeof x === "string"));
    const e = j.value.env ?? {};
    if (e.CLAUDE_CODE_SUBAGENT_MODEL) envSet = true;
    if (e.CLAUDE_CODE_SUBAGENT_MODEL_FORCE) forceSet = true;
  }
  const want = [...WORKFLOW_RULES.map((r) => allow.includes(r)), allow.some((r) => /^Bash\(git -C "[^"]*\/\.claude\/worktrees\/flows-\*"/.test(r))];
  const have = want.filter(Boolean).length;

  const cfg = readJson(path.join(root, "flows", "config.json"));
  const c = cfg.state === "ok" && cfg.value && typeof cfg.value === "object" ? cfg.value : {};
  const profileValue = c.profile?.value;
  const profile = cfg.state === "unreadable" ? { name: "default", saved: "invalid" } : profileValue === undefined ? { name: "default", saved: "none" } : PROFILES.includes(profileValue) ? { name: profileValue, saved: savedDay(c.profile.saved) ?? "invalid" } : { name: "default", saved: "invalid" };
  const wave = Number.isInteger(c.caps?.wave) && c.caps.wave >= 1 && c.caps.wave <= 3 ? c.caps.wave : 3;
  const capsSaved = c.caps === undefined ? "none" : Number.isInteger(c.caps?.wave) && c.caps.wave >= 1 && c.caps.wave <= 3 ? savedDay(c.caps.saved) ?? "invalid" : "invalid";
  const list = (v, saved) => {
    const items = Array.isArray(v) ? v : v && typeof v === "object" ? Object.entries(v) : [];
    return items.length ? { count: items.length, sha: hash12(items), saved: savedDay(saved) ?? "invalid" } : { count: 0 };
  };

  const skills = new Set();
  let unsafe = 0;
  const boundItems = c.bindings?.items && typeof c.bindings.items === "object" && !Array.isArray(c.bindings.items) ? Object.entries(c.bindings.items) : [];
  for (const d of dirs) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(d, ".claude", "skills"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      /* none */
    }
    for (const n of names) {
      if (!exists(path.join(d, ".claude", "skills", n, "SKILL.md"))) continue;
      if (SAFE_NAME.test(n)) skills.add(n);
      else unsafe++;
    }
  }

  let versions = "unknown";
  if (serverDir) {
    // the build stamps plugin.json's version with the npm package version (an extra npmVersion key
    // would be an unknown field to `claude plugin validate`)
    const plugin = readJson(path.join(serverDir, "..", ".claude-plugin", "plugin.json"));
    const stamped = plugin.state === "ok" ? plugin.value?.version : null;
    const installed = claudeEntry?.version;
    if (typeof stamped === "string" && typeof installed === "string") versions = stamped === installed ? "match" : "differ";
  }

  // F9: the project's accepted overlay, only ever tighter (overlay.mjs).
  const overlay = overlayState({ project: top ?? project, root });
  const userBound = boundItems.filter(([slot, name]) => BIND_SLOTS.includes(slot) && typeof name === "string" && BIND_NAME.test(name));
  const eff = applyOverlay({ profile, wave, bound: userBound }, overlay);

  return {
    overlay,
    memory: ledger.state === "ok" ? (claudeEntry ? "installed" : "other-hosts") : ledger.state,
    memoryDate: ledger.state === "ok" ? mtimeDay(path.join(root, "memory", "install-ledger.json")) : null,
    rules: guards.state,
    rulesDate: guards.state === "ok" ? mtimeDay(guardsFile) : null,
    allowRules: have === 0 ? "none" : have === want.length ? "ok" : "partial",
    denyCoversNode: deny.some(denyCoversNode),
    subagentEnv: envSet,
    host: hostRecord(root),
    subagentForce: forceSet,
    profile: eff.profile,
    wave: eff.wave,
    capsSaved,
    prove: c.prove?.value === "auto" ? "auto" : "typed",
    proveSaved: c.prove === undefined ? "none" : PROVE_VALUES.includes(c.prove?.value) ? savedDay(c.prove.saved) ?? "invalid" : "invalid",
    checks: list(c.checks?.items, c.checks?.saved),
    bindings: list(c.bindings?.items, c.bindings?.saved),
    bound: eff.bound.sort(([a], [b]) => BIND_SLOTS.indexOf(a) - BIND_SLOTS.indexOf(b)).map(([slot, name]) => ({ slot, name, repo: skills.has(name) })),
    skills: [...skills].sort().slice(0, 20),
    skillCount: skills.size,
    unsafeSkills: unsafe,
    versions,
  };
}

const cell = (c) => `${c.model ?? "-"}/${c.effort ?? "session"}`;
const LITE = (table) => table.roles.filter((r) => r !== "implementer-skills");

/** Format the facts as lines. Pure. */
export function formatContext({ host, g, r, table = TIERS, section = null, measured = null }) {
  const lines = ["flows-context: 1"];
  if (section === "prove") {
    lines.push(`prove: ${r.prove} saved=${r.proveSaved}`);
    return lines;
  }
  lines.push(`host: ${host}`);
  lines.push(`git: ${g.git}`);
  if (g.git !== "none") {
    lines.push(`head: ${g.head}`);
    lines.push(`branch: ${g.branch === null ? "none" : SAFE_BRANCH.test(g.branch) ? g.branch : "hidden"}`);
    lines.push(`linked-worktree: ${g.linked ? "yes" : "no"}`);
    lines.push(`state: ${g.state}`);
    lines.push(`tree: ${g.changed ? `dirty:${g.changed}` : "clean"}`);
    lines.push(`untracked: ${g.untracked} bytes=${g.untrackedBytes ?? "unknown"} large=${g.large}`);
    lines.push(`worktrees-ignored: ${g.worktreesIgnored}`);
    lines.push(`checkout: files=${g.checkout.files} bytes=${g.checkout.bytes}`);
  }
  lines.push(g.version ? `git-version: ${g.version.join(".")} min=${atLeast(g.version, MIN_GIT) ? "ok" : "old"}` : "git-version: none");
  lines.push(r.host ? `host-version: ${r.host.version} min=${atLeast(r.host.v, MIN_HOST) ? "ok" : "old"} seen=${r.host.seen}` : "host-version: unknown");
  lines.push(`memory: ${r.memory}${r.memoryDate ? ` ${r.memoryDate}` : ""}`);
  lines.push(`rules-snapshot: ${r.rules}${r.rulesDate ? ` ${r.rulesDate}` : ""}`);
  lines.push(`allow-rules: ${r.allowRules}`);
  lines.push(`deny-covers-node: ${r.denyCoversNode ? "yes" : "no"}`);
  lines.push(`subagent-model-env: ${r.subagentEnv ? "set" : "unset"}`);
  lines.push(`subagent-model-force: ${r.subagentForce ? "set" : "unset"}`);
  lines.push(`profile: ${r.profile.name} saved=${r.profile.saved}`);
  lines.push(`caps: wave=${r.wave} saved=${r.capsSaved}`);
  lines.push(`prove: ${r.prove} saved=${r.proveSaved}`);
  for (const k of ["checks", "bindings"]) {
    const v = r[k];
    lines.push(v.count ? `${k}: count=${v.count} sha=${v.sha} saved=${v.saved}` : `${k}: count=0`);
  }
  // Bound skills by name (validated when saved, again here); a name that is also a skill of this repo is flagged,
  // never re-ticked (02 §1.6).
  if (r.bound.length) lines.push(`bound: ${r.bound.map((b) => `${b.slot}=${b.name}${b.repo ? "(repo)" : ""}`).join(",")}`);
  lines.push(`repo-skills: count=${r.skillCount}${r.skills.length ? ` names=${r.skills.join(",")}` : ""} unsafe=${r.unsafeSkills}`);
  lines.push(`versions: ${r.versions}`);
  if (r.overlay) lines.push(overlayLine(r.overlay));
  const profiles = ["default", "quality", ...(["budget", "inherit"].includes(r.profile.name) ? [r.profile.name] : [])];
  for (const p of profiles) {
    const t = tierTable(table, p);
    for (const f of [...table.families, ...EXTRA_FAMILIES]) lines.push(`tier ${p} ${f}: ${LITE(table).map((role) => `${role}=${cell(t[f][role])}`).join(" ")}`);
  }
  for (const p of PRESETS) {
    const c = table.presets[p];
    const wave = Math.min(c.wave, r.wave);
    lines.push(`cost ${p}: agents<=${c.perRun} wave=${wave} rounds<=${c.rounds}${c.perRound ? ` per-round<=${c.perRound}` : ""}${c.parts ? ` parts<=${c.parts}` : ""}`);
  }
  lines.push(...measuredLines(measured, r.profile.name));
  return lines;
}

// The measured half of the cost lines (05 F1v). Context can't know the run's depth (the main
// thread picks it at size-up, from this block) or its session family (the main thread's own
// model), but it does know the saved profile. So: every LIVE row at the saved profile, for both
// depths and every family the pass measured, in preset/depth/family order and at most
// MEASURED_MAX lines; the main thread reads the row for its own family and the depth it picks.
// No such row (no file, a mock pass, an unmeasured profile) prints one "not yet measured" line.
export const MEASURED_MAX = 16;
export function measuredLines(doc, profile) {
  const out = [];
  for (const preset of PRESET_NAMES)
    for (const depth of DEPTHS)
      for (const family of FAMILIES) {
        const q = { preset, depth, profile, family };
        if (out.length < MEASURED_MAX && lookup(doc, q)) out.push(`cost-measured ${preset} ${depth} ${profile} ${family}: ${costRange(doc, q)}`);
      }
  return out.length ? out : [`cost-measured: not yet measured`];
}

/** flows/tiers.measured.json: beside the built plugin's server folder, else in the repo's flows/. */
export function readMeasuredFor(serverDir) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const f of [serverDir && path.join(serverDir, "..", MEASURED_FILE), path.join(here, "..", "..", "..", "flows", MEASURED_FILE)].filter(Boolean)) {
    const doc = readMeasured(f);
    if (doc) return doc;
  }
  return null;
}

const TOKEN = "[a-z0-9-]+";
const DATE = "\\d{4}-\\d{2}-\\d{2}";
/** Every line `flows context` may print. A line matching none of these is a bug. */
export const LINE_PATTERNS = Object.freeze([
  /^flows-context: (?:1|error (?:bad-args|internal))$/,
  /^host: [a-z][a-z-]{1,20}$/,
  /^git: (?:ok|none|unborn)$/,
  /^head: (?:branch|detached|unborn)$/,
  /^branch: [\w./-]{1,80}$/,
  /^linked-worktree: (?:yes|no)$/,
  /^state: (?:ok|merge|rebase|cherry-pick|revert|unmerged|sparse)$/,
  /^tree: (?:clean|dirty:\d+)$/,
  /^untracked: \d+ bytes=(?:\d+|unknown) large=\d+$/,
  /^worktrees-ignored: (?:yes|no|unknown)$/,
  /^checkout: files=\d+ bytes=\d+$/,
  /^git-version: (?:none|\d+\.\d+\.\d+ min=(?:ok|old))$/,
  /^host-version: (?:unknown|\d+\.\d+\.\d+ min=(?:ok|old) seen=\d{4}-\d{2}-\d{2})$/,
  new RegExp(`^memory: (?:installed|other-hosts) ${DATE}$|^memory: (?:none|unreadable)$`),
  new RegExp(`^rules-snapshot: ok ${DATE}$|^rules-snapshot: (?:none|unreadable)$`),
  /^allow-rules: (?:none|partial|ok)$/,
  /^deny-covers-node: (?:yes|no)$/,
  /^subagent-model-(?:env|force): (?:set|unset)$/,
  new RegExp(`^profile: (?:default|quality|budget|inherit) saved=(?:none|invalid|${DATE})$`),
  new RegExp(`^caps: wave=[1-3] saved=(?:none|invalid|${DATE})$`),
  new RegExp(`^prove: (?:typed|auto) saved=(?:none|invalid|${DATE})$`),
  new RegExp(`^(?:checks|bindings): (?:count=0|count=\\d+ sha=[0-9a-f]{12} saved=(?:invalid|${DATE}))$`),
  /^bound: [a-z]+=[a-z0-9_.:-]{1,64}(?:\(repo\))?(?:,[a-z]+=[a-z0-9_.:-]{1,64}(?:\(repo\))?){0,7}$/,
  new RegExp(`^repo-skills: count=\\d+(?: names=${TOKEN}(?:,${TOKEN}){0,19})? unsafe=\\d+$`),
  /^versions: (?:match|differ|unknown)$/,
  OVERLAY_LINE,
  /^tier (?:default|quality|budget|inherit) (?:haiku|sonnet|opus|fable|opusplan|unknown):(?: [a-z-]+=(?:-|haiku|sonnet|opus)\/(?:low|medium|high|xhigh|session))+$/,
  /^cost (?:build|iterate|critique|parallel|fix|project): agents<=\d+ wave=[1-3] rounds<=\d+(?: per-round<=\d+)?(?: parts<=\d+)?$/,
  /^cost-measured: not yet measured$/,
  /^cost-measured (?:build|iterate|critique|parallel) (?:light|full) (?:default|quality|budget|inherit) (?:haiku|sonnet|opus|fable|opusplan|unknown): tokens \d+(?:\.\d)?[kM]?-\d+(?:\.\d)?[kM]? \(median \d+(?:\.\d)?[kM]?, n=\d+\), time \d+-\d+ min(?:, first-run prompts (?:\d+|\?) with allow rules, (?:\d+|\?) without)?$/,
]);

/** The lines that match no pattern (empty when the output is safe to inject). */
export const offGrammar = (lines) => lines.filter((l) => !LINE_PATTERNS.some((re) => re.test(l)));

/** Compute the context for a project: { lines, readinessMs }. Never throws for a bad repo. */
export function computeContext({ project, host = "claude-code", section = null, env = process.env, home = os.homedir(), root = adRoot({ env }), serverDir = null, git, now = () => Date.now(), measured }) {
  const g = section === "prove" ? { git: "none" } : gitFacts(project, { git: git ?? gitRunner(project, { env }), now });
  const t0 = now();
  const r = readinessFacts({ project, top: g.top ?? null, env, home, root, serverDir });
  const readinessMs = now() - t0;
  const lines = formatContext({ host, g, r, section, measured: section === "prove" ? null : measured === undefined ? readMeasuredFor(serverDir) : measured });
  return offGrammar(lines).length ? { lines: ["flows-context: error internal"], readinessMs } : { lines, readinessMs };
}
