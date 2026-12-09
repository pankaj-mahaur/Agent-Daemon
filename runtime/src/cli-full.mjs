#!/usr/bin/env node
// agent-daemon CLI entry point.
// Subcommand dispatcher. Each subcommand is a small async function — the
// heavy ones live in their own module.

import { parseArgs } from "node:util";
import { PRODUCT } from "./product.mjs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs/promises";
import { LEGACY } from "./engine/attribution.mjs";
import { productValue } from "./product-values.mjs";

import { runDigest } from "./digest/digest.mjs";
import { evolveSkill } from "./digest/gepa/evolve.mjs";
import { runWatcher } from "./daemon/watch.mjs";
import { resolveProfile, listProfiles } from "./profiles.mjs";
import { buildSkillIndex, resolveSkillSource } from "./skills-source.mjs";
import { detectStack, formatStacks, loadStackSkillMap, resolveSkillsForStacks } from "./stack-detect.mjs";
import { renderManagedClaudeBlock, renderAdInstructions } from "./managed-claude-block.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);
// AGENT_DAEMON_HOME has always been documented in HELP as the runtime-root
// override; honor it (tests also use it to point at fixture repos).
const PROJECT_ROOT = process.env.AGENT_DAEMON_HOME
  ? path.resolve(process.env.AGENT_DAEMON_HOME)
  : path.resolve(__dirname, "..", "..");  // .../agent-daemon/
// VERSION is sourced from runtime/package.json so it can never drift from the
// shipped version. Fall back to "0.0.0-dev" if the file is unreachable (e.g.
// running the CLI from a partial checkout).
let VERSION = "0.0.0-dev";
try {
  const pkgPath = path.resolve(__dirname, "..", "package.json");
  VERSION = JSON.parse(await fs.readFile(pkgPath, "utf8")).version || VERSION;
} catch { /* keep fallback */ }

/* ------------------------------------------------------------------ */
/* Help                                                                */
/* ------------------------------------------------------------------ */

const HELP = `agent-daemon ${VERSION} — self-improving memory + skills runtime

Usage:
  agent-daemon <command> [options]

Commands:
  session-start          Inject constitution + project memory into session start hook output (JSON to stdout)
  digest                 Run digest pipeline against a transcript (extract → classify → apply)
                         --force              bypass triage threshold
                         --fallback-to-llm    LLM-extract if agent didn't emit a digest block
  digest-latest          Find the newest transcript for --cwd and digest it (--force on by default)
  digest-sweep           Digest every undigested transcript for --cwd (VS Code SessionEnd fallback;
                         auto-fires detached from session-start, throttled to one run / 10 min)
                         --exclude-session <id>  skip the live session's transcript
  watch                  Watch transcript directories and fire digest on new sessions
                         --once-on-existing   also digest existing transcripts at startup
                         --force              pass --force to each digest run
                         --fallback-to-llm    enable LLM extraction in watcher
                         --log-file <path>    tee output to a rotating log file (for service mode)
  service install        Register "ad watch" as a per-user login service (Scheduled Task / launchd / systemd)
                         --log-dir <path>     log directory (default ~/.agent-daemon/logs)
  service uninstall      Unregister the watch service
  service status         Show whether the watch service is registered
  evolve <skill>         GEPA self-improvement run for a skill (sample → reflect → generate → evaluate → select)
                         --llm <backend>      claude | ad | auto (default: claude, else ad's engine)
                         --list-candidates    list skills with ≥3 failures in 30d (no auth needed)
                         --export-traces      export skill_executions to JSONL for inline GEPA (no auth needed)
                         --json               machine-readable output (use with --list-candidates / --export-traces)
  checkpoint             Save a memory checkpoint before /compact
  init                   Scaffold .agent-daemon/ in current project
                         --profile <name>     install profile: minimal | developer (default) | security
                         --skills-mode <mode> smart (default — stack-detect) | all | minimal | manual (profile-listed only)
                         --plan               print actions without applying
  status                 Show queued proposals (skill diffs, constitution rule additions)
  review [--list | --plain | --accept-all [--with-agent] | --proposals]   Decide what waits for review: a checklist in your own terminal (space use · x delete · enter apply)
                         --accept <file> / --accept-all   accept memory proposals (asks you to type it)
                         --global             notes from older versions that apply in every project
  query-retrieve         Extract keywords from user prompt and inject relevant past learnings (UserPromptSubmit hook)
  memory stats           Episodic store row counts + retrieval telemetry (truncation rate, injected bytes)
  memory scan            Check older memory notes once: hold back rows with a provider key or an injection
  memory held [accept|release|drop <id>]  Notes memory keeps back (agent-written, flagged); accept/release/drop need your own terminal and the typed id
  memory consolidate     Hermes-style evolution pass: near-duplicate merges, stale archive, contradictions
  memory redact <table>:<id>   Replace what looks like a key in one row (your own terminal, typed confirmation)
  state inspect|export|import|verify  Move ad to another computer: one .adstate file (ad state --help)
                         → proposals only; --apply-merges / --apply-stale execute after review
  memory install [--host <id>] [--yes] [--dry-run]   Add ad's memory server to other agents (setup, doctor, accept, repair, status, uninstall)
  memory report [--days 30] [--weeks 4] [--all-projects] [--json] [--share] [--share-link] [--purge]   Is memory working: repeated corrections, what was shown, feedback
                         --all-projects       span every project (default: current --cwd only)
  mistakes [--all-projects] [--share | --json] [--yes]   Read-only report of the corrections you typed to your coding agents (offline, stores nothing)
  mistakes --save [--import-history] [--import-files]   Save this project's repeated corrections and instruction-file rules for review (asks first)
  remember <text>        Save a learning for this project (accepted at once only in your own terminal)
  forget <n> · restore <n>   Remove a learning (restore within 7 days); an accepted one asks you to type its number
  learnings list|show|edit|forget|export|import   Your learnings: see, change, forget, export for a private repo, import for review
  rules list [--json]    The rules that ask before or stop commands and file writes (changes: rules --help in your own terminal)
  config review [strict|auto]   Review-first for every learning, or let typed corrections apply at once where a host can prove them
  route stats            Route-advice effectiveness: advised / followed / diverged / ignored per skill
                         --days <n>           window (default 30); --json for machine output
  route rebuild          Recompile route maps from installed skills (global + project lanes)
  route show             Print the merged compiled route map
  route evolve           Telemetry-backed routing-edit proposals (low follow rate, post-advice failures)
  skill install <spec>   Install a skill on demand: bundled name | local path | git URL
                         --project            install to <cwd>/.claude/skills instead of ~/.claude/skills
                         --skill <name>       pick one skill from a multi-skill source
                         --force              overwrite an existing install / bypass lint errors
                         --dry-run            show what would happen
  skill list             List installed skills (both lanes) with provenance; --available shows the bundle
  skill remove <name>    Remove a daemon-managed skill (--force for unmanaged); --project for project lane
  skill search <query>   Search the bundled skill catalog by name/description
  skill history|diff|undo <name>   Every version of a skill, what changed, roll back (yours alone)
  skill propose|publish  Queue a change for ad review; write accepted skills to other agents
  doctor                 Diagnose the install — settings.json, PATH, dirs
  doctor --tokens        Show token usage + cache stats from recent sessions
  about                  What ad runs on: versions, the engine, licenses, settings path
  viewer                 Render the episodic store to a single self-contained HTML file (zero-dep snapshot)
                         --out <path>         output path (default ~/.agent-daemon/viewer.html)
                         --open               open it in the default browser

Agent harness (ad's engine; ad about):
  chat                   Interactive agent session (approve commands/edits as they come; /help inside)
                         --cwd <dir>  --model <name>  --sandbox <mode>  --resume <thread-id>
  tui                    The terminal UI (inline; bare "ad" opens it): see docs/tui.md
                         --cwd <dir>  --model <name>  --sandbox <mode>  --resume <thread-id>  --last
                         --preview            a minimal preview UI on the same engine instead
  loop "<objective>"     Autonomous loop until done (dual exit, circuit breaker, budgets, STOP file); --fallback: your fallback order
                         --max-iterations 20  --max-minutes 60  --max-tokens <n>  --resume <thread-id>
  run "<prompt>"         One non-interactive agent turn (approvals are declined); --account/--model/--effort pick the target; --fallback: your fallback order (exit 4: paused)
  sessions show [<id>|--last] [--json]  One session's record: bindings, targets, turns and tool calls (read-only)
                         --cwd <dir>  --model <name>  --json
                         --sandbox <mode>     read-only | workspace-write (default) | danger-full-access
                         --account <provider>/<label>  (ad, tui, chat, loop, run, spawn) the account to run on
                                              (AD_ACCOUNT: a default; docs/harness.md)
                         --allow-home-folder  (chat, loop, run, schedule add; the TUI: AD_ALLOW_HOME_FOLDER=1) work in a folder that
                                              would load skills from your own engine install (docs/harness.md)
  auth login <provider>  Add an account (API key at a hidden prompt or --stdin; ChatGPT in the browser or --device; OpenRouter --oauth)
  auth list | use | status | logout | remove | rename | test | repair   Manage accounts: ad auth --help
  auth login chatgpt     Sign in with your ChatGPT subscription (browser; --device for a code)
  auth login openai      Use an OpenAI API key (hidden prompt, or pipe it on stdin)
  auth login openrouter  Store an OpenRouter key and make it active (needs --model <slug>)
  auth use <provider>    Switch active provider: openai | openrouter [--model <slug>]
  auth status            Show the harness login + active provider (no secrets)
  auth repair            Fix interrupted sign-ins and keys without an account (--yes: answer yes)
  auth logout [openrouter]
  fallback [list|add|remove|order|move|set|preview|test|enable|disable]   Where a task continues when a limit runs out: ad fallback --help
  schedule add "<cron>" run|loop "<prompt>"   Recurring job, run by "ad watch" / the service  [--cwd dir] [--fallback]
  schedule list | remove|enable|disable|run <id> | tick | edit <id> --fallback|--no-fallback
  web                    Local web UI: chat with approvals, threads, loops, schedules  [--port <n>]
  acp                    Serve Agent Client Protocol on stdio (use ad as the agent in Zed / JetBrains)
  agy "<prompt>"         Opt-in: ask your own Antigravity CLI (Gemini subscription); needs --accept-risk once
                         --edits (let agy edit files)  --model <m>
  tools list             Optional agent tools and whether they are on
  tools enable <tool>    browser (Playwright MCP) | web-search (live); "tools disable <tool>" turns off
  sandbox setup          Windows: set up the command sandbox for ad's engine (--elevated: stronger; asks first, --yes off a terminal)
  sandbox status         Windows: show sandbox readiness
  migrate [--undo]       Rename ad's engine folder from its older name (optional; --undo reverses it). To move ad to another computer: ad state export / import

  team create     (tc)   Create a new multi-agent team
  team status     (ts)   Show team kanban board
  team list       (tl)   List all teams
  team set <team> fallback on|off   Let the team's workers continue on your fallback order
  team list-templates (tt)  List available team templates
  team inbox      (ti)   Read messages from an agent's inbox
  team cleanup    (tu)   Prune stale worktrees and dangling team data
  team delete     (td)   Delete a team and its data
  team retry      (tr)   Reset a failed task to pending (--team <id> --task <task-id>)
  spawn           (sp)   Spawn a worker agent in a team (--engine ad [default, sandboxed] | claude)

Options:
  --version              Print version and exit
  --help                 Print this help and exit

Common command flags:
  --transcript <path>    Path to a session JSONL transcript
  --session-id <id>      Session id (when not derivable from transcript path)
  --cwd <path>           Project working directory
  --output-json          Output JSON to stdout (for hook integration)
  --dry-run              Show what would happen without making changes
  --verbose              Verbose logging to stderr

Team/spawn flags:
  --template <name>      Team template name (full-stack-feature, bug-triage-team, etc.)
  --task <description>   Task description for team or spawned agent
  --team <id>            Team id
  --role <name>          Role name for spawn
  --agent <name>         Agent name for inbox

Environment:
  CLAUDE_PROJECT_DIR     Project root (set by Claude Code hook)
  CLAUDE_SESSION_ID      Session id (set by Claude Code hook)
  CLAUDE_TRANSCRIPT_PATH Transcript path (set by Claude Code hook)
  AGENT_DAEMON_HOME      Override the runtime root (default: this repo's parent)
`;

/* ------------------------------------------------------------------ */
/* Subcommand implementations                                          */
/* ------------------------------------------------------------------ */

async function cmdInit({ cwd = process.cwd(), dryRun = false, verbose = false, yes = false, profile, plan = false, skillsMode }) {
  // Normalise skills-mode. Default 'smart' (stack-detect-driven).
  const SKILLS_MODES = ["smart", "all", "minimal", "manual"];
  if (!skillsMode) skillsMode = "smart";
  if (!SKILLS_MODES.includes(skillsMode)) {
    console.error(`agent-daemon init: unknown --skills-mode '${skillsMode}'. Valid: ${SKILLS_MODES.join(", ")}`);
    return 1;
  }
  const target = path.join(cwd, ".agent-daemon", "memory");
  const templatesDir = path.join(PROJECT_ROOT, "memory-templates");

  // Resolve the install profile. `--plan` implies dry-run-with-plan-output.
  let resolved;
  try {
    resolved = await resolveProfile(profile);
  } catch (err) {
    const { names, default: def } = await listProfiles();
    console.error(`agent-daemon init: ${err.message}`);
    console.error(`Available profiles: ${names.join(", ")} (default: ${def})`);
    return 1;
  }
  if (plan) dryRun = true;
  console.log(`agent-daemon init — profile: ${resolved.name}`);
  console.log(`  ${resolved.description}\n`);

  // Phase 1: Audit existing agent files
  const AGENT_FILES = [
    { path: ".claude/",               label: "Claude Code project config" },
    { path: ".claude/skills/",        label: "Project-local skills" },
    { path: "CLAUDE.md",              label: "Claude Code project memory" },
    { path: ".cursor/rules/",         label: "Cursor rules" },
    { path: ".cline/rules/",          label: "Cline rules" },
    { path: "AD-INSTRUCTIONS.md",    label: "agent-daemon instructions" },
    { path: "CONVENTIONS.md",        label: "Aider conventions" },
    { path: ".agent-daemon/",        label: "agent-daemon (already initialized)" }
  ];

  console.log("agent-daemon init — project audit\n");
  console.log("  Detected:");
  const detected = [];
  for (const af of AGENT_FILES) {
    const full = path.join(cwd, af.path);
    let exists = false;
    try {
      const stat = await fs.stat(full);
      exists = stat.isFile() || stat.isDirectory();
    } catch { /* not found */ }
    const symbol = exists ? "✓" : "✗";
    console.log(`    ${symbol} ${af.path.padEnd(24)} ${af.label}${exists ? "" : " (not present)"}`);
    if (exists) detected.push(af);
  }

  // Phase 2: Plan what we'll create
  const actions = [];
  try {
    await fs.access(target);
    // Set up before ad recorded which folders are the user's (or the mark is gone): an
    // ad init run here again records it, even when nothing else needs doing.
    if (!(await import("./memory-api.mjs")).memory().projects.ownFolderIsUsers(cwd)) actions.push("+ record this folder's .agent-daemon/ as yours (capture files go in it)");
  } catch {
    actions.push(`+ .agent-daemon/memory/       (new — ${await countTemplates(templatesDir)} memory templates)`);
    actions.push(`+ session-logs/                (new — gitignored local journal directory)`);
  }

  // Check if the AD instruction file needs to be created or refreshed.
  // Named AD-INSTRUCTIONS.md (agent-daemon branded) rather than the generic
  // AGENTS.md so it's unambiguously the daemon's guide. It holds the FULL
  // operating manual (task-complexity gate, skill decision tree, daemon
  // workflow, session-close protocol, multi-agent guide) and is read on demand;
  // the managed CLAUDE.md block carries only a synopsis + a pointer here.
  // Marker-wrapped + refreshed in place (same logic as the CLAUDE.md block) so
  // existing projects pick up content updates without losing user content
  // outside the markers.
  const AD_MANAGED_START = "<!-- agent-daemon:start -->";
  const AD_MANAGED_END = "<!-- agent-daemon:end -->";
  const agentsMdPath = path.join(cwd, "AD-INSTRUCTIONS.md");
  let agentsMdExists = false;
  let agentsMdHasSection = false;
  let agentsMdSectionStale = false;
  try {
    const adContent = await fs.readFile(agentsMdPath, "utf8");
    agentsMdExists = true;
    agentsMdHasSection = adContent.includes(AD_MANAGED_START);
    if (!agentsMdHasSection) {
      actions.push("↻ Add agent-daemon manual block to AD-INSTRUCTIONS.md (additive — existing content preserved)");
    } else {
      const sIdx = adContent.indexOf(AD_MANAGED_START);
      const eIdx = adContent.indexOf(AD_MANAGED_END, sIdx);
      if (sIdx !== -1 && eIdx !== -1) {
        const existing = adContent.slice(sIdx, eIdx + AD_MANAGED_END.length);
        const expected = renderAdInstructions(AD_MANAGED_START, AD_MANAGED_END);
        if (existing !== expected) {
          agentsMdSectionStale = true;
          actions.push("↻ Refresh AD-INSTRUCTIONS.md operating manual");
        }
      }
    }
  } catch {
    actions.push("+ AD-INSTRUCTIONS.md (agent-daemon operating manual — read on demand)");
  }

  // Check if CLAUDE.md exists and needs our managed section
  const claudeMdPath = path.join(cwd, "CLAUDE.md");
  const MANAGED_START = "<!-- agent-daemon:start -->";
  const MANAGED_END = "<!-- agent-daemon:end -->";
  let claudeMdExists = false;
  let claudeMdHasSection = false;
  let claudeMdSectionStale = false;
  try {
    const content = await fs.readFile(claudeMdPath, "utf8");
    claudeMdExists = true;
    claudeMdHasSection = content.includes(MANAGED_START);
    if (!claudeMdHasSection) {
      actions.push("+ Section in CLAUDE.md pointing to .agent-daemon/ (additive — existing content preserved)");
    } else {
      // Block exists — check if it matches the latest rendered template.
      // If not, queue a refresh action so the early-return ("nothing to do")
      // doesn't fire on already-initialized projects with stale managed blocks.
      const startIdx = content.indexOf(MANAGED_START);
      const endIdx = content.indexOf(MANAGED_END, startIdx);
      if (startIdx !== -1 && endIdx !== -1) {
        const existing = content.slice(startIdx, endIdx + MANAGED_END.length);
        const expected = renderManagedClaudeBlock(MANAGED_START, MANAGED_END);
        if (existing !== expected) {
          claudeMdSectionStale = true;
          actions.push("↻ Refresh CLAUDE.md managed block (new content: decision tree / workflow / discipline)");
        }
      }
    }
  } catch {
    actions.push("+ CLAUDE.md (Claude Code managed project instructions)");
  }

  // Check if hooks need installing in ~/.claude/settings.json
  const home = process.env.HOME || process.env.USERPROFILE || "";
  const globalSettingsPath = path.join(home, ".claude", "settings.json");
  const claudeJsonPath = path.join(home, ".claude.json");

  // Detect QMD on PATH so we can offer to register it as an MCP server
  // and create a project collection. Best-effort — failure is non-fatal.
  // Skip the detection entirely if the profile disables the QMD feature.
  const qmdOnPath = resolved.features.qmd === false ? false : (await runQmd(["--version"])).ok;
  let qmdNeedsMcpRegister = false;
  let qmdCollectionMissing = false;
  let qmdProjName = "";
  if (qmdOnPath) {
    qmdProjName = path.basename(cwd).toLowerCase().replace(/[^a-z0-9-]/g, "-") || "project";
    try {
      const cfg = JSON.parse(await fs.readFile(claudeJsonPath, "utf8"));
      const userServers = (cfg.mcpServers || {});
      const projServers = ((cfg.projects || {})[cwd] || {}).mcpServers || {};
      qmdNeedsMcpRegister = !userServers.qmd && !projServers.qmd;
    } catch {
      qmdNeedsMcpRegister = true;
    }
    const list = await runQmd(["collection", "list"]);
    qmdCollectionMissing = list.ok && !list.stdout.includes(`${qmdProjName} (qmd://`);
  }
  let existingSettings = {};
  try {
    existingSettings = JSON.parse(await fs.readFile(globalSettingsPath, "utf8"));
  } catch (e) {
    // Only a missing file starts empty: a settings.json ad can't parse (a
    // hand edit, or Claude Code mid-write) must never be replaced with ad's hooks alone.
    if (e.code !== "ENOENT") {
      console.error(`agent-daemon init: ~/.claude/settings.json couldn't be read (${e.message}). Nothing was changed; fix the file (or close Claude Code) and run ad init again.`);
      return 1;
    }
  }
  // The profile's hooks as dispatcher routes (hooks/routes.mjs): one exec-form
  // entry per host event and dispatcher event; ad's older `ad hook …` entries
  // are replaced, and a step already installed (a guard) is kept.
  const { planClaudeHooks, HOOK_PATH, EXEC_FORM_MIN_VERSION } = await import("./hooks/routes.mjs");
  const hookDoctor = await import("./hooks/hook-doctor.mjs");
  const { cmpVersion } = await import("./hooks/host-capabilities.mjs");
  // Exec form unless Claude Code is known to predate the version it was verified on.
  const ccVersion = await hookDoctor.claudeCodeVersion();
  const hookForm = ccVersion && cmpVersion(ccVersion, EXEC_FORM_MIN_VERSION) < 0 ? "string" : "exec";
  // A memory plugin from before the dispatcher only stands aside for ad's older command
  // words: the prompt and session-start routes then carry them (routes.mjs OLD_PLUGIN_TAGS).
  const memPlugin = hookDoctor.memoryPluginState({ home, cwd });
  // B1 stage 3: with agent-daemon-memory's launcher installed for Claude Code, its entries
  // run the memory steps and ad's entries carry --ad-only. ad's older entries
  // (`ad hook …`, `ad session-start`, `ad query-retrieve`, unmarked dispatcher ones) go
  // through the package's install.adoptLegacy first: its own gate (the user's terminal
  // only) and ad's (rules check: the review token) both hold; a dry run writes nothing.
  const adopt = await adoptLegacyEntries({ settingsPath: globalSettingsPath, hookPath: HOOK_PATH, dryRun });
  if (adopt.note) console.log(`  · ${adopt.note}`);
  if (adopt.action) actions.push(adopt.action);
  if (adopt.written) {
    try {
      existingSettings = JSON.parse(await fs.readFile(globalSettingsPath, "utf8"));
    } catch (e) {
      console.error(`agent-daemon init: ~/.claude/settings.json couldn't be read after adopting ad's older hook entries (${e.message}). Run ad init again.`);
      return 1;
    }
  }
  const hookPlan = planClaudeHooks(existingSettings.hooks, { steps: resolved.hooks.map((h) => h.id), form: hookForm, oldPluginTags: memPlugin?.outdated === true });
  if (adopt.blocked) hookPlan.changed = false;
  // L7 (D10, S2): from the agent's shell (the marker setup puts in Claude Code's env, no
  // terminal, or an agent among this process's ancestors) ad init scaffolds only: no hook
  // entry is written or changed — the hooks are the user's to change, in their own terminal.
  // A plan or dry run writes nothing: it shows the routes either way.
  const fromAgentShell = hookPlan.changed && !dryRun ? await (await import("./init-gate.mjs")).initFromAgentShell() : null;
  if (fromAgentShell) {
    hookPlan.changed = false;
    const gitBash = fromAgentShell === "no terminal" && process.platform === "win32" ? " (in Git Bash, through winpty; or use PowerShell or Windows Terminal)" : "";
    console.log(`  · hooks unchanged (${fromAgentShell}): run \`ad init\` in your own terminal to set them up${gitBash}`);
  }
  // L7 (D16): rewriting ad's own rules-check entry while rules exist changes what checks every
  // call: it takes the review token and the typed code, else the hooks stay as they are.
  const IG = await import("./init-gate.mjs");
  if (hookPlan.changed && !dryRun && IG.rulesCheckChanged(existingSettings.hooks, hookPlan.hooks)) {
    const gate = await IG.initRulesCheckGate();
    if (!gate.ok) {
      hookPlan.changed = false;
      console.log(`  · hooks unchanged: ${gate.why}`);
    }
  }
  const transient = hookDoctor.transientInstall(HOOK_PATH);
  if (transient) console.log(`  ⚠ The hooks would run ${HOOK_PATH}, which is in ${transient}: they stop working when it goes. Run ad init from your installed ad.`);
  if (memPlugin?.outdated) console.log(`  ⚠ ${memPlugin.key}${memPlugin.version ? ` ${memPlugin.version}` : ""} predates ad's hook dispatcher, so ad's prompt and session-start hooks are written in its older form, which it recognises. Update the plugin from Claude Code's /plugin menu, then run ad init again.`);
  if (hookPlan.changed) {
    const replaced = hookPlan.removed.filter((o) => o.info.kind === "legacy").length;
    const summary = hookPlan.routes.map((r) => `${r.hostEvent}/${r.event}`).join(", ");
    actions.push(`${replaced ? "↻" : "+"} ${hookPlan.routes.length} hook route(s) in ~/.claude/settings.json through the dispatcher (${summary})${replaced ? `, replacing ${replaced} older ad hook entr${replaced === 1 ? "y" : "ies"}` : ""}`);
  }

  // The package's own routes (session-end learning loop: Stop, SessionEnd marker, PreCompact; the
  // verify recorder when on) are not ad's: its launcher serves them, from `ad memory setup`,
  // which init offers at its end (offerMemorySetup).
  const pkgMissing = (await packageRoutesState()).missing;
  if (pkgMissing.length) actions.push(`+ the memory package's own hooks, through its launcher (ad memory setup, offered at the end): ${pkgMissing.map((m) => `${m.hostEvent} (${m.what})`).join("; ")}`);

  // Resolve which skills to install — modes:
  //   manual  → profile manifest only (legacy behaviour)
  //   minimal → stack-skill-map.json `always` block only
  //   smart   → stack-detect + map (default; project-local install enabled)
  //   all     → every skill discoverable by buildSkillIndex
  const skillsDst         = path.join(home, ".claude", "skills");        // global
  const skillsDstProject  = path.join(cwd,  ".claude", "skills");        // project-local
  const skillsSrc         = path.join(PROJECT_ROOT, "skills");
  const stackMapPath      = path.join(PROJECT_ROOT, "runtime", "profiles", "stack-skill-map.json");

  let globalSkillsToInstall  = [];
  let projectSkillsToInstall = [];
  let detectedStacks = new Set();

  if (skillsMode === "manual") {
    globalSkillsToInstall  = resolved.skills;
    projectSkillsToInstall = [];
  } else if (skillsMode === "all") {
    const idx = await buildSkillIndex(skillsSrc);
    globalSkillsToInstall  = [...idx.keys()].sort();
    projectSkillsToInstall = [];
  } else {
    // smart or minimal — both need the map
    const map = await loadStackSkillMap(stackMapPath);
    if (skillsMode === "minimal") {
      globalSkillsToInstall  = [...(map.always || [])];
      projectSkillsToInstall = [];
    } else {
      // smart: detect stacks + resolve
      const detection = await detectStack(cwd);
      detectedStacks  = detection.stacks;
      const resolvedSkills = resolveSkillsForStacks(detectedStacks, map);
      globalSkillsToInstall  = resolvedSkills.global;
      projectSkillsToInstall = resolvedSkills.project;
      if (detectedStacks.size > 0) {
        console.log(`  Detected stacks: ${formatStacks(detectedStacks)}`);
      } else {
        console.log("  Detected stacks: (none — falling back to always-block)");
      }
    }
  }

  // Count missing for the plan output (global + project lanes separately)
  let missingGlobal = 0, missingProject = 0;
  for (const skill of globalSkillsToInstall) {
    try { await fs.access(path.join(skillsDst, skill)); } catch { missingGlobal++; }
  }
  for (const skill of projectSkillsToInstall) {
    try { await fs.access(path.join(skillsDstProject, skill)); } catch { missingProject++; }
  }
  if (missingGlobal > 0) {
    actions.push(`+ ${missingGlobal} skill(s) to ~/.claude/skills/ (mode: ${skillsMode})`);
  }
  if (missingProject > 0) {
    actions.push(`+ ${missingProject} skill(s) to <project>/.claude/skills/ (project-local)`);
  }

  if (qmdOnPath) {
    if (qmdNeedsMcpRegister) actions.push("+ QMD MCP server registration (~/.claude.json, user scope)");
    if (qmdCollectionMissing) actions.push(`+ QMD collection '${qmdProjName}' for this project + initial embed (background)`);
  }

  if (actions.length === 0) {
    console.log(fromAgentShell ? "\n  Nothing else to do here; the hooks wait for `ad init` in your own terminal." : "\n  Nothing to do — agent-daemon is fully initialized in this project.");
    return 0;
  }

  console.log("\n  Will create:");
  for (const a of actions) console.log(`    ${a}`);

  if (dryRun) {
    console.log("\n  [dry-run] No changes made.");
    return 0;
  }

  // Phase 3: Apply
  console.log("");

  // Create memory dir + copy templates
  await fs.mkdir(target, { recursive: true });
  // The folder is the user's now: hooks may keep capture files in it (a mark in ad's own
  // registry; a repository's own .agent-daemon/ never gets one).
  try {
    const { gitIgnores } = await import("./git-tracked.mjs");
    // ad's own ignore file first (never over one the folder has).
    (await import("./memory-api.mjs")).memory().projects.ensureIgnore(path.join(cwd, ".agent-daemon"));
    // A repository's own .agent-daemon/.gitignore can un-ignore everything ("!*"): capture
    // files (your prompts) would then go into the next commit. Not recorded until it's fixed.
    const leaks = ["learning-journal.jsonl", "learning-journal.archive.jsonl", "learning-journal.draining-1.jsonl", "proposed/x.md", "applied/x.md"].filter((f) => !gitIgnores(cwd, `.agent-daemon/${f}`));
    if (leaks.length) {
      console.error(`agent-daemon init: git wouldn't ignore .agent-daemon/${leaks[0]} here (the folder's .gitignore, or files the repository tracks there), so capture files stay outside this repository. Add these lines to .agent-daemon/.gitignore, then run ad init again:\n  ${["learning-journal*.jsonl", "*.draining-*.jsonl", "proposed/", "applied/"].join("\n  ")}`);
    } else if ((await import("./memory-api.mjs")).memory().projects.markOwnFolder(cwd)) {
      // Capture files kept outside it so far move in now (the user asked for this folder).
      (await import("./memory-api.mjs")).memory().projects.dataDir(cwd);
    } else {
      console.error("agent-daemon init: this folder can't be recorded as a project (a home or filesystem root folder, or a newer ad's registry); capture files stay outside it");
    }
  } catch (err) {
    console.error(`agent-daemon init: couldn't record this folder as initialised (${err.message}); capture files stay outside it`);
  }
  const entries = await fs.readdir(templatesDir);
  let copied = 0;
  for (const entry of entries) {
    if (!entry.endsWith(".md.template")) continue;
    const src = path.join(templatesDir, entry);
    const dstName = entry.replace(/\.template$/, "");
    const dst = path.join(target, dstName);
    try {
      await fs.access(dst);
    } catch {
      await fs.copyFile(src, dst);
      copied++;
    }
  }
  if (copied > 0) console.log(`  ✓ Created .agent-daemon/memory/ (${copied} templates)`);

  // Add/refresh the AD-INSTRUCTIONS.md operating manual. Rendered (not copied
  // from a static template) so re-running `ad init` refreshes the block in
  // place, mirroring the CLAUDE.md managed-section logic. User content outside
  // the markers is preserved.
  if (!agentsMdExists) {
    const manual = renderAdInstructions(AD_MANAGED_START, AD_MANAGED_END);
    await fs.writeFile(agentsMdPath, manual + "\n", "utf8");
    console.log("  ✓ Created AD-INSTRUCTIONS.md (agent-daemon operating manual)");
  } else if (!agentsMdHasSection || agentsMdSectionStale) {
    const manual = renderAdInstructions(AD_MANAGED_START, AD_MANAGED_END);
    if (!agentsMdHasSection) {
      await fs.appendFile(agentsMdPath, "\n" + manual + "\n", "utf8");
      console.log("  ✓ Added agent-daemon manual block to AD-INSTRUCTIONS.md");
    } else {
      const current = await fs.readFile(agentsMdPath, "utf8");
      const startIdx = current.indexOf(AD_MANAGED_START);
      const endIdx = current.indexOf(AD_MANAGED_END, startIdx);
      if (startIdx !== -1 && endIdx !== -1) {
        const before = current.slice(0, startIdx);
        const after = current.slice(endIdx + AD_MANAGED_END.length);
        const next = before + manual + after;
        if (next !== current) {
          await fs.writeFile(agentsMdPath, next, "utf8");
          console.log("  ✓ Refreshed AD-INSTRUCTIONS.md operating manual");
        }
      }
    }
  }

  // Install skills to BOTH ~/.claude/skills/ (global) AND <cwd>/.claude/skills/
  // (project-local). Idempotent — skips if dest is up-to-date with source.
  //
  // Idempotency rules:
  //   - dest missing       → copy, log `✓ installed`
  //   - source newer       → overwrite, log `↻ updated`
  //   - same mtime/size    → skip silently
  //   - dest user-edited   → preserve, log `⚠ skipped (locally modified)`
  //     detection: presence of <!-- agent-daemon:managed --> marker line in
  //     the source's SKILL.md but not in dest = user removed our marker =
  //     they took ownership. We don't currently write that marker, so all
  //     non-managed copies fall through to mtime compare.
  let skillIndex;
  try { skillIndex = await buildSkillIndex(skillsSrc); } catch { skillIndex = new Map(); }

  const { installSkillLane } = await import("./skill-install.mjs");

  // Global lane
  if (globalSkillsToInstall.length > 0) {
    const r = await installSkillLane(globalSkillsToInstall, skillIndex, skillsDst);
    if (r.installed > 0) console.log(`  ✓ Installed ${r.installed} skill(s) to ~/.claude/skills/`);
    if (r.updated   > 0) console.log(`  ↻ Updated ${r.updated} skill(s) in ~/.claude/skills/ (source was newer)`);
    if (r.missing   > 0 && verbose) console.log(`  · ${r.missing} skill(s) listed in map but not found in repo (skipped)`);
  }

  // Project-local lane (only in smart mode, and only if any project skills)
  if (projectSkillsToInstall.length > 0) {
    const r = await installSkillLane(projectSkillsToInstall, skillIndex, skillsDstProject);
    if (r.installed > 0) console.log(`  ✓ Installed ${r.installed} skill(s) to <project>/.claude/skills/`);
    if (r.updated   > 0) console.log(`  ↻ Updated ${r.updated} skill(s) in <project>/.claude/skills/`);
    if (r.installed > 0 || r.updated > 0) {
      // Also drop a small README so the folder is self-documenting
      const readme = path.join(skillsDstProject, "README.md");
      try { await fs.access(readme); } catch {
        try {
          await fs.writeFile(readme,
            "# Project-local skills\n\nInstalled by `ad init --skills-mode smart` based on detected project stack.\nClaude Code prefers these over the same-named global skill in `~/.claude/skills/`.\n\nRe-run `ad init` to update; `ad uninstall` removes the daemon-managed entries.\n",
            "utf8"
          );
        } catch { /* non-fatal */ }
      }
    }
  }

  // Compile route maps from the freshly installed lanes so the routing hook
  // covers every installed skill (not just the 5 builtin patterns).
  if (!dryRun) {
    try {
      const { rebuildRouteMaps } = await import("./route-map.mjs");
      const counts = await rebuildRouteMaps({ home, cwd });
      console.log(`  ✓ Route map compiled: ${counts.global} global${counts.project !== null ? ` + ${counts.project} project` : ""} skill(s) with triggers`);
    } catch { /* routing degrades to builtin map — non-fatal */ }
  } else {
    console.log("  + route-map.json (generated from installed skills)");
  }

  // Deprecate superseded skills that earlier installs left behind. The stub
  // keeps the folder (never delete user dirs) but removes every trigger
  // phrase so the skill router and Claude's description matching stop
  // double-firing alongside the replacement.
  const DEPRECATED_SKILLS = [
    { name: "session-close-dual", replacedBy: "session-close" }
  ];
  for (const dep of DEPRECATED_SKILLS) {
    const depPath = path.join(skillsDst, dep.name, "SKILL.md");
    try {
      const current = await fs.readFile(depPath, "utf8");
      if (current.includes("status: deprecated")) continue;  // already stubbed
      if (!dryRun) {
        await fs.writeFile(depPath, [
          "---",
          `name: ${dep.name}`,
          `description: "Deprecated — superseded by the ${dep.replacedBy} skill. Do not invoke."`,
          "status: deprecated",
          `replaced-by: ${dep.replacedBy}`,
          "---",
          "",
          `# ${dep.name} (deprecated)`,
          "",
          `This skill is superseded by **${dep.replacedBy}**, which covers the same`,
          "session-close protocol plus GEPA queueing and idempotency. Invoke that",
          "instead. This stub exists only so older references fail soft.",
          ""
        ].join("\n"), "utf8");
      }
      console.log(`  ⚠ Deprecated ${dep.name} (superseded by ${dep.replacedBy}) — stubbed, not deleted`);
    } catch { /* not installed — nothing to deprecate */ }
  }

  // Install the profile's hook routes in ~/.claude/settings.json (merge — the user's own hooks and settings stay)
  if (hookPlan.changed) {
    try {
      existingSettings.hooks = hookPlan.hooks;
      await fs.mkdir(path.join(home, ".claude"), { recursive: true });
      // Atomic: Claude Code reads this file while it runs.
      const { writeJsonAtomic } = await import("./atomic-write.mjs");
      await writeJsonAtomic(globalSettingsPath, existingSettings);
      const replaced = hookPlan.removed.filter((o) => o.info.kind === "legacy").length;
      console.log(`  ✓ ${hookPlan.routes.length} hook route(s) in ~/.claude/settings.json go through the dispatcher${replaced ? ` (${replaced} older ad hook entr${replaced === 1 ? "y" : "ies"} replaced)` : ""}`);
      for (const r of hookPlan.routes) console.log(`      ${r.hostEvent}${r.matcher ? ` [${r.matcher}]` : ""} ← ${r.event}${r.adOnly ? " (ad's steps; the memory package's launcher runs the rest)" : ""}`);
      // Entries the memory product's setup wrote (its launcher) are ad's routes now:
      // they leave its ledger, so its uninstall doesn't touch them (L3, D8).
      const adopted = hookPlan.removed.filter((o) => o.info.launcher);
      if (adopted.length) {
        try {
          const { memory } = await import("./memory-api.mjs");
          await memory().install.adoptLauncher(adopted.map((o) => ({ hostEvent: o.hostEvent, event: o.info.event, script: o.info.script })), { file: globalSettingsPath });
        } catch (err) {
          console.log(`  ⚠ The memory ledger still lists the hooks ad just replaced (${err.message}); its uninstall finds them gone.`);
        }
      }
    } catch (err) {
      console.error(`  ⚠ Could not install hooks: ${err.message}`);
    }
  }

  // Fail-open (28 Nov 2026): a 3.2.0 memory install may hold its rules check raised to
  // onFailure "block" (the values before it in the ledger's orig): the rule switch puts
  // them back (agent-daemon-memory's install.restoreFailOpen), with no token, and never
  // raises. Nothing to do without such an item.
  try {
    const { memory } = await import("./memory-api.mjs");
    if (memory().install.ledger().items.some((i) => i.host === "claude-code" && i.locator?.event === "tool.before" && i.orig?.had && ("onFailure" in i.orig.had || "timeout" in i.orig.had))) {
      const s = await memory().install.restoreFailOpen();
      if (s?.restored) console.log("  ✓ ad's rules check fails open again: the onFailure and timeout it had before 3.2.0 raised them are back");
      if (s?.why) console.log(`  ⚠ ${s.why}`);
    }
  } catch (err) {
    console.log(`  ⚠ ad's rules check couldn't be put back to fail-open (${err?.message ?? err}); run: ad memory repair`);
  }

  // -- Deeper ~/.claude/ integration (WS-3) ---------------------------
  // Three pieces, all idempotent and additive:
  //   1. ~/.claude/commands/  — copy our shipped slash commands (e.g. /evolve)
  //   2. ~/.claude/CLAUDE.md  — append managed block pointing at daemon docs
  // User's existing content is never touched outside the marker block.

  // 1. Global slash commands
  try {
    const cmdSrcDir = path.join(PROJECT_ROOT, "commands");
    const cmdDstDir = path.join(home, ".claude", "commands");
    let entries;
    try { entries = await fs.readdir(cmdSrcDir, { withFileTypes: true }); }
    catch { entries = []; }
    if (entries.length > 0) {
      await fs.mkdir(cmdDstDir, { recursive: true });
      let copied = 0, updated = 0;
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith(".md")) continue;
        const src = path.join(cmdSrcDir, e.name);
        const dst = path.join(cmdDstDir, e.name);
        const srcTxt = await fs.readFile(src, "utf8").catch(() => null);
        if (!srcTxt) continue;
        const dstTxt = await fs.readFile(dst, "utf8").catch(() => null);
        if (dstTxt === null)      { await fs.writeFile(dst, srcTxt, "utf8"); copied++; }
        else if (dstTxt !== srcTxt) { await fs.writeFile(dst, srcTxt, "utf8"); updated++; }
      }
      if (copied  > 0) console.log(`  ✓ Installed ${copied} slash command(s) to ~/.claude/commands/`);
      if (updated > 0) console.log(`  ↻ Updated ${updated} slash command(s) in ~/.claude/commands/`);
    }
  } catch (err) {
    console.error(`  ⚠ Could not install global slash commands: ${err.message}`);
  }

  // 2. Global ~/.claude/CLAUDE.md managed block
  try {
    const globalClaudeMd = path.join(home, ".claude", "CLAUDE.md");
    let existing = "";
    try { existing = await fs.readFile(globalClaudeMd, "utf8"); } catch { /* will create */ }
    const block = [
      "",
      MANAGED_START,
      "## agent-daemon (global)",
      "",
      "This machine has [agent-daemon](https://github.com/pankaj-mahaur/Agent-Daemon) installed — a self-improving local runtime for Claude Code.",
      "",
      "- **Global skills:** `~/.claude/skills/` — installed by `ad init` based on each project's detected stack.",
      "- **Global commands:** `~/.claude/commands/` — slash commands like `/evolve`.",
      "- **Continuous capture:** prompt hooks capture explicit corrections and retrieve relevant local SQLite learnings without an API key.",
      "- **Skill evolution:** Claude skill invocations and high-confidence failures are traced locally; `/evolve` proposes changes and `ad review` is the acceptance gate.",
      "- **Session close:** `session-close` emits a richer digest and handoff. It improves memory quality but is not the only capture path.",
      "",
      "Per-project memory lives in `<project>/.agent-daemon/memory/`. Per-project instructions live in each project's `CLAUDE.md` between the same managed markers.",
      "",
      "Manage:",
      "",
      "```sh",
      "ad doctor          # verify install",
      "ad status          # show queued GEPA proposals",
      "ad review          # accept/reject proposals",
      "```",
      MANAGED_END,
      ""
    ].join("\n");
    if (!existing.includes(MANAGED_START)) {
      await fs.mkdir(path.join(home, ".claude"), { recursive: true });
      await fs.appendFile(globalClaudeMd, block, "utf8");
      console.log(`  ✓ Added agent-daemon section to ~/.claude/CLAUDE.md (global)`);
    } else {
      const startIdx = existing.indexOf(MANAGED_START);
      const endIdx = existing.indexOf(MANAGED_END, startIdx);
      if (endIdx >= 0) {
        const replacement = block.trim();
        const next = existing.slice(0, startIdx) + replacement + existing.slice(endIdx + MANAGED_END.length);
        if (next !== existing) {
          await fs.writeFile(globalClaudeMd, next, "utf8");
          console.log("  ✓ Refreshed agent-daemon section in ~/.claude/CLAUDE.md (global)");
        }
      }
    }
  } catch (err) {
    console.error(`  ⚠ Could not update global ~/.claude/CLAUDE.md: ${err.message}`);
  }

  // QMD auto-setup (idempotent): register MCP server in user scope of
  // ~/.claude.json and create a per-project collection. Failures are non-fatal.
  if (qmdOnPath) {
    if (qmdNeedsMcpRegister) {
      try {
        // Only a missing file starts empty: an unreadable one (Claude Code
        // mid-write) is left alone rather than replaced.
        let cfg = {};
        try {
          cfg = JSON.parse(await fs.readFile(claudeJsonPath, "utf8"));
        } catch (e) {
          if (e.code !== "ENOENT") throw new Error(`~/.claude.json couldn't be read (${e.message}); left unchanged`);
        }
        cfg.mcpServers = cfg.mcpServers || {};
        if (!cfg.mcpServers.qmd) {
          cfg.mcpServers.qmd = { type: "stdio", command: "qmd", args: ["mcp"], env: {} };
          const { writeJsonAtomic } = await import("./atomic-write.mjs");
          await writeJsonAtomic(claudeJsonPath, cfg);
          console.log("  ✓ Registered QMD MCP server in ~/.claude.json (user scope)");
        }
      } catch (err) {
        console.error(`  ⚠ Could not register QMD MCP: ${err.message}`);
      }
    }
    if (qmdCollectionMissing) {
      try {
        // The folder is one argument: no shell reads it.
        const added = await runQmd(["collection", "add", cwd, "--name", qmdProjName]);
        if (!added.ok) throw new Error(added.stderr || "qmd collection add failed");
        console.log(`  ✓ Created QMD collection '${qmdProjName}' for this project`);
        // Background embed — don't block init. User can also run `qmd embed` later.
        runQmd(["embed"], { background: true });
        console.log("  ✓ Triggered background embed (qmd embed)");
      } catch (err) {
        console.error(`  ⚠ Could not set up QMD collection: ${err.message}`);
      }
    }
  }

  // Add/refresh managed section in CLAUDE.md. On re-run of `ad init` the
  // block between MANAGED_START / MANAGED_END is replaced in-place so existing
  // projects pick up content updates (decision tree, workflow diagram, etc.).
  if (!claudeMdExists) {
    const section = renderManagedClaudeBlock(MANAGED_START, MANAGED_END);
    await fs.writeFile(claudeMdPath, section + "\n", "utf8");
    console.log("  ✓ Created CLAUDE.md with agent-daemon instructions");
  } else if (!claudeMdHasSection || claudeMdSectionStale) {
    const section = renderManagedClaudeBlock(MANAGED_START, MANAGED_END);
    if (!claudeMdHasSection) {
      await fs.appendFile(claudeMdPath, "\n" + section + "\n", "utf8");
      console.log("  ✓ Added agent-daemon section to CLAUDE.md");
    } else {
      // Replace in-place between markers (preserve everything outside).
      // String slicing — avoids regex-escape fragility around the markers.
      const current = await fs.readFile(claudeMdPath, "utf8");
      const startIdx = current.indexOf(MANAGED_START);
      const endIdx = current.indexOf(MANAGED_END, startIdx);
      if (startIdx !== -1 && endIdx !== -1) {
        const before = current.slice(0, startIdx);
        const after = current.slice(endIdx + MANAGED_END.length);
        const next = before + section + after;
        if (next !== current) {
          await fs.writeFile(claudeMdPath, next, "utf8");
          console.log("  ✓ Refreshed agent-daemon section in CLAUDE.md");
        }
      }
    }
  }

  // Scaffold session-logs/ directory with README + .gitignore entry
  const sessionLogsDir = path.join(cwd, "session-logs");
  try {
    await fs.access(sessionLogsDir);
  } catch {
    await fs.mkdir(sessionLogsDir, { recursive: true });
    const readme = renderSessionLogsReadme();
    await fs.writeFile(path.join(sessionLogsDir, "README.md"), readme, "utf8");
    // Also drop a .gitkeep so the empty dir is preserved if the user wants to track it
    await fs.writeFile(path.join(sessionLogsDir, ".gitignore"), "# Local-only session logs — not committed.\n*.md\n!README.md\n", "utf8");
    console.log("  ✓ Scaffolded session-logs/ (gitignored — local-only)");
  }

  // Scaffold .agent-daemon/handoffs/ — destination for the handoff skill (per-project).
  // Idempotent: skips silently if already present.
  const handoffsDir = path.join(cwd, ".agent-daemon", "handoffs");
  try {
    await fs.access(handoffsDir);
  } catch {
    await fs.mkdir(handoffsDir, { recursive: true });
    await fs.writeFile(
      path.join(handoffsDir, "README.md"),
      "# Handoffs (per-project)\n\nThe `handoff` skill writes session-end briefs here for the next agent to pick up.\nFilename pattern: `handoff-<ISO-timestamp>.md`.\n\nThese are per-project and committable — keep them in git so the next dev sees the state.\n\nAn identical copy is also written to `~/.agent-daemon/handoffs/<project-slug>/` for your cross-project personal trail.\n",
      "utf8"
    );
    console.log("  ✓ Scaffolded .agent-daemon/handoffs/ (per-project handoff trail)");
  }

  // Scaffold ~/.agent-daemon/handoffs/<project-slug>/ — global handoff trail.
  // Cross-project, your personal record. Indexed by project slug.
  const homeDir = process.env.HOME || process.env.USERPROFILE || "";
  const projectSlug = cwd.replace(/[\\/:\s]+/g, "-").toLowerCase().replace(/^-+|-+$/g, "");
  const globalHandoffsDir = path.join(homeDir, ".agent-daemon", "handoffs", projectSlug);
  try {
    await fs.access(globalHandoffsDir);
  } catch {
    try {
      await fs.mkdir(globalHandoffsDir, { recursive: true });
      // Drop a README at the parent (~/.agent-daemon/handoffs/) only — per-project subdirs are clean
      const globalHandoffsRoot = path.join(homeDir, ".agent-daemon", "handoffs");
      const rootReadme = path.join(globalHandoffsRoot, "README.md");
      try {
        await fs.access(rootReadme);
      } catch {
        await fs.writeFile(
          rootReadme,
          "# Global Handoffs\n\nCross-project handoff trail. Subdirectories are one-per-project, named by lowercased path slug.\nEach handoff is a Markdown file. Same content as the per-project copy at `<project>/.agent-daemon/handoffs/`.\n\nUse this to grep \"what was I doing last week\" across every project at once:\n\n```sh\ngrep -r \"next action\" ~/.agent-daemon/handoffs/ | sort -r | head -10\n```\n",
          "utf8"
        );
      }
      console.log(`  ✓ Scaffolded ~/.agent-daemon/handoffs/${projectSlug}/ (global handoff trail)`);
    } catch (err) {
      // Non-fatal — global is optional. Per-project still works.
      console.error(`  ⚠ Could not create global handoffs dir (${err.message}) — per-project handoffs still work`);
    }
  }

  let memoryNeedsBootstrap = false;
  try {
    const memoryFiles = (await fs.readdir(target)).filter(file => file.endsWith(".md"));
    for (const file of memoryFiles) {
      if ((await fs.readFile(path.join(target, file), "utf8")).includes("{{")) {
        memoryNeedsBootstrap = true;
        break;
      }
    }
  } catch { /* memory directory was already reported during initialization */ }
  const memoryNextStep = memoryNeedsBootstrap
    ? `  "bootstrap the daemon memory using the bootstrap-daemon skill"
                                         Tell Claude in your first session — populates the 7 memory
                                         files with real project context (one-time)
`
    : "  Memory files already contain grounded context; no bootstrap step is required.\n";
  const memoryStatus = memoryNeedsBootstrap
    ? "Memory files contain template placeholders until bootstrapped.\nThe digest pipeline keeps memory updated automatically after bootstrapping."
    : "Memory files contain grounded context. Deterministic hooks and session-close digests keep them updated.";

  console.log(`
agent-daemon: initialized.

Next steps:
  ad doctor                              Verify the install
${memoryNextStep}

Daily workflow:
  ad watch --verbose --force             Background autopilot (run in a dedicated terminal)
  ad digest-latest --verbose             One-shot manual digest after a session ends

Session logs:
  session-logs/                          Local-only journal (gitignored). Claude updates it on
                                         "log tokens" / "close session" / "new session" triggers.

${memoryStatus}`);
  if (!dryRun) await offerMemorySetup({ yes });
  if (!dryRun) await offerMemoryInstall({ yes });
  return 0;
}

/**
 * ad init, B1 stage 3: ad's older hook entries in Claude Code's settings.json rewritten by
 * agent-daemon-memory's install.adoptLegacy (memory steps → its launcher entries, ad's
 * steps → --ad-only entries), only when its launcher is installed there. Gates: the agent's
 * shell changes nothing (init-gate, and adoptLegacy's own guard); an older entry running
 * the rules check while rules exist needs the review token (D16).
 * @returns {Promise<{note?: string, action?: string, written?: boolean, blocked?: boolean}>}
 */
async function adoptLegacyEntries({ settingsPath, hookPath, dryRun }) {
  let mem;
  let ents;
  try {
    mem = (await import("./memory-api.mjs")).memory();
    ents = mem.install.entries({ host: "claude-code" });
  } catch (err) {
    return { note: `the memory package's hook entries couldn't be read (${err.message}): ad's entries forward the memory steps` };
  }
  const { entryAlive } = await import("./hooks/routes.mjs");
  const inSettings = (e) => path.resolve(e.file) === path.resolve(settingsPath);
  const launcher = ents.hooks.some((e) => inSettings(e) && e.info?.launcher && e.handler?.if === undefined && entryAlive(e.info));
  const older = ents.hooks.filter((e) => inSettings(e) && e.legacy);
  if (!launcher || !older.length) return {};
  const what = `${older.length} older ad hook entr${older.length === 1 ? "y" : "ies"} in ~/.claude/settings.json`;
  if (dryRun) return { action: `↻ ${what} → the memory package's launcher (memory steps) and --ad-only entries (ad's steps)` };
  const IG = await import("./init-gate.mjs");
  const agentShell = await IG.initFromAgentShell();
  if (agentShell) return { blocked: true, note: `${what} unchanged (${agentShell}): run \`ad init\` in your own terminal to adopt them` };
  if (older.some((e) => (e.info?.steps ?? []).includes("rules-check"))) {
    const gate = await IG.initRulesCheckGate();
    if (!gate.ok) return { blocked: true, note: `${what} unchanged: ${gate.why}` };
  }
  let r;
  try {
    r = await mem.install.adoptLegacy({ hosts: ["claude-code"], adHook: hookPath });
  } catch (err) {
    return { blocked: true, note: `${what} unchanged: ${err.message}` };
  }
  const row = r.files.find(inSettings);
  if (row?.refused) return { blocked: true, note: `${what} unchanged: ${row.refused}` };
  if (!row?.written) return {};
  return { written: true, note: `${what} adopted: memory steps run from the package's launcher, ad's steps from --ad-only entries${row.backup ? ` (backup: ${row.backup})` : ""}` };
}

/** The package's own Claude Code routes this machine runs and lacks: { installed, missing } (never throws). */
async function packageRoutesState() {
  try {
    const { memory } = await import("./memory-api.mjs");
    const { packageRoutes, verifyRecorderOn } = await import("./memory-hooks-state.mjs");
    return packageRoutes(memory().install.entries({ host: "claude-code" }), { recorder: verifyRecorderOn() });
  } catch {
    return { installed: false, missing: [] };
  }
}

// ad init's step before the MCP offer: the package's own hook routes (Stop, SessionEnd marker,
// PreCompact, the verify recorder when on) that ad's dispatcher doesn't have. They come from the
// package's `setup` (no setup API is exported), which skips any route whose steps ad's entries
// already run, so nothing runs twice. Asked only in a terminal, default yes, once ad's own hooks
// are in place; elsewhere (scripts, an agent's shell) only the hint.
async function offerMemorySetup({ yes }) {
  const { installed, missing } = await packageRoutesState();
  if (!installed || !missing.length) return;
  const list = missing.map((m) => m.hostEvent).join(", ");
  if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    console.log(`\nThe memory package's own hooks (${list}) aren't installed, so no session-end learning or verify Stop check: ad memory setup --host claude-code`);
    return;
  }
  if (!yes) {
    const readline = await import("node:readline/promises");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const a = (await rl.question(`\nAdd the memory package's own hooks (${list}: the session-end learning and verify's Stop check) to Claude Code (ad memory setup)? [Y/n] `)).trim().toLowerCase();
    rl.close();
    if (a && a !== "y" && a !== "yes") return;
  }
  await runMemoryCli(["setup", "--host", "claude-code"]);
}

// ad init's last step (P5.3): offer ad's memory server for Claude Code through the
// installer (claude mcp add, user scope). Asked only in a terminal; default yes.
async function offerMemoryInstall({ yes }) {
  const { resolveClaude } = await import("./safe-spawn.mjs");
  if (!resolveClaude().resolved) return;
  // Already there: the package's memory server in Claude Code's config (install.entries).
  try {
    const { memory } = await import("./memory-api.mjs");
    if (memory().install.entries({ host: "claude-code" }).mcp.some((m) => m.ours)) return;
  } catch {
    return;
  }
  // Scripts and CI (no terminal) only get the hint: nothing runs `claude` behind their back.
  if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    console.log("\nTo let Claude Code search this memory mid-task: ad memory install --host claude-code");
    return;
  }
  if (!yes) {
    const readline = await import("node:readline/promises");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const a = (await rl.question("\nAdd ad's memory server to Claude Code too (claude mcp add, user scope)? [Y/n] ")).trim().toLowerCase();
    rl.close();
    if (a && a !== "y" && a !== "yes") return;
  }
  await runMemoryCli(["install", "--host", "claude-code", "--yes"]);
}

// The memory installer's commands (install, setup, doctor, accept, repair, status,
// uninstall) through agent-daemon-memory's public runCli (B1 stage 4, group 3), named as
// ad's: `ad memory <verb>`. → exit code
async function runMemoryCli(argv) {
  const { runCli } = await import(`${PRODUCT.package}/cli`);
  const { adRoot } = await import("./ad-root.mjs");
  const { code } = await runCli(argv, { root: adRoot(), env: process.env, commandName: "ad memory", appId: "ad" });
  return code;
}

/**
 * Markdown template for session-logs/README.md.
 * Documents the file-naming convention, entry format, and close-workflow.
 */
function renderSessionLogsReadme() {
  return [
    "# Session logs",
    "",
    "Local-only working journal of Claude Code sessions for this project.",
    "Tracks timeline, decisions, token usage, deliverables. **Gitignored** — never committed.",
    "",
    "## File naming",
    "",
    "One file per session: `YYYY-MM-DD_session-NN.md` (e.g. `2026-05-12_session-01.md`).",
    "Incrementing `NN` within a day. Number resets per day.",
    "",
    "## Entry format (example)",
    "",
    "```markdown",
    "# 2026-05-12 — Session 03",
    "",
    "**Started:** 2026-05-12 14:32 IST",
    "**Goal:** Wire SSE streaming for /api/chat",
    "",
    "## Timeline",
    "",
    "- 14:32 — Started by reading `src/app/api/chat/route.ts`",
    "- 14:48 — User said \"log tokens\" → cumulative: 12K input / 4K output (cost $0.18)",
    "- 15:10 — Implemented streaming with `ReadableStream`; lint passes",
    "- 15:24 — Wrote 3 tests, all green",
    "",
    "## Decisions",
    "",
    "- Chose `ReadableStream` over `eventsource-parser` (one less dep)",
    "- Kept JSON fallback for clients without SSE support",
    "",
    "## Files touched",
    "",
    "- `src/app/api/chat/route.ts` (modified)",
    "- `src/app/api/chat/route.test.ts` (new)",
    "",
    "## End of session",
    "",
    "**Closed:** 2026-05-12 15:35 IST",
    "**Outcome:** SSE streaming shipped end-to-end on `feat/chat-page`",
    "**Net deliverables:** 1 feature, 3 tests, 0 reverts",
    "**What works:** SSE flushes incrementally, tests cover happy + error paths",
    "**Pending:** Wire frontend consumer in next session",
    "**Next session must start with:** Read `src/components/chat/ChatWindow.tsx` and switch from JSON fetch to SSE consumer",
    "",
    "## Tokens (final)",
    "",
    "- Input: 18,420",
    "- Output: 6,210",
    "- Cost: $0.27",
    "",
    "<!-- Linked digest block (also emitted by Claude at session close) -->",
    "",
    "```",
    "<agent-daemon-digest>",
    "  ...",
    "</agent-daemon-digest>",
    "```",
    "```",
    "",
    "## Update triggers (what Claude listens for)",
    "",
    "- **\"log tokens\"** + `/cost` output paste → append a timestamped entry to **Tokens** section",
    "- **\"close session\" / \"end session\" / \"session khatam\"** → fill the **End of session** block + emit agent-daemon digest block (mandatory, in the same response)",
    "- **\"new session\"** → create the next-numbered file; link previous one at the top",
    "",
    "Claude cannot read token counts directly — only records what the user pastes.",
    "",
    "## Why local-only",
    "",
    "Session logs contain in-progress thinking, half-formed ideas, and raw token numbers — useful for *you* but noisy in shared git history. Durable learnings get distilled into `.agent-daemon/memory/*.md` (which IS committed) via the digest pipeline.",
    ""
  ].join("\n");
}

async function countTemplates(dir) {
  try {
    const entries = await fs.readdir(dir);
    return entries.filter(e => e.endsWith(".md.template")).length;
  } catch { return 0; }
}

async function cmdStatus({ cwd = process.cwd() }) {
  // The same queues ad review reads: this project's and ad's global folder.
  const { listProposals } = await import("./skills/review-host.mjs");
  const entries = await listProposals(cwd);
  if (entries.length === 0) {
    console.log("No queued proposals.");
    await printHeldLine(cwd);
    return 0;
  }
  console.log(`${entries.length} queued proposal(s):`);
  for (const e of entries) {
    const stat = await fs.stat(e.file);
    console.log(`  ${e.name}  (${stat.size} bytes, ${stat.mtime.toISOString()})`);
  }
  console.log("\nReview with: ad review");
  await printHeldLine(cwd);
  return 0;
}

// "<n> memory notes are waiting or held back. Review: ad memory held" (ad status).
async function printHeldLine(cwd) {
  try {
    const { withStore } = await import("./memory-api.mjs");
    // L5: what waits for review, counted in the store (never from proposal files).
    const c = await (await import("./memory-ops.mjs")).reviewCounts(cwd);
    if (c?.waiting) console.log(`${c.waiting} learning${c.waiting === 1 ? "" : "s"} wait${c.waiting === 1 ? "s" : ""} for review here${c.ownNew ? ` (${c.ownNew} new from your prompts)` : ""}: ad review`);
    const n = await withStore((m) => m.review.heldCount({ cwd }), 0);
    if (n) console.log(`${n} memory notes are waiting or held back. Review: ad memory held`);
  } catch { /* memory store unavailable: nothing to add */ }
}

// ad review: the memory package runs the review (review.interactive: notes, rules, held
// notes, proposal files, its own gates in the user's terminal); skill proposals come back
// to ad's skills/review-host.mjs (shown, decided, applied with the review's token).
async function cmdReview(opts) {
  const { memory, storeAvailable } = await import("./memory-api.mjs");
  const host = await import("./skills/review-host.mjs");
  const out = opts.out ?? ((l) => console.log(l));
  const cwd = opts.cwd ?? process.cwd();
  const readline = await import("node:readline/promises");
  const rl = opts.io ? null : readline.createInterface({ input: process.stdin, output: process.stdout });
  const question = opts.io ? opts.io.ask : (q) => rl.question(q);
  try {
    if (opts.accept && !opts.yes) {
      const entry = await host.skillProposalNamed(cwd, opts.accept);
      if (entry) return await host.acceptSkillByFlag(entry, { cwd, question, out });
    }
    if (opts.reject) {
      const entry = await host.skillProposalNamed(cwd, opts.reject);
      if (entry) return await host.rejectSkillByFlag(entry, { out });
    }
    if (!(await storeAvailable())) {
      out("ad review: the memory store is unavailable (run ad doctor).");
      return 1;
    }
    const color = !opts.out && Boolean(process.stdout.isTTY);
    const { accept, acceptAll, global, yes, reject, list, plain, proposals, withAgent } = opts;
    return await memory().review.interactive({
      cwd, accept, acceptAll, global, yes, reject, list, plain, proposals, withAgent,
      out, io: { ask: question }, command: (v) => `ad ${v}`,
      onSkillProposal: host.skillProposalHandler({ cwd, question, out, color }),
      // The starter safety policy, offered once after the rule step (the package's own offer).
      offerSafety: true,
    });
  } finally {
    rl?.close();
  }
}

async function cmdDoctor({ cwd = process.cwd(), tokens, limit, model } = {}) {
  if (tokens) {
    const { aggregateTokenStats, formatTokenReport } = await import("./instrument.mjs");
    const stats = await aggregateTokenStats({
      limit: limit ? parseInt(limit, 10) : 10,
      model: model || "opus"
    });
    console.log(formatTokenReport(stats));
    return stats.error ? 1 : 0;
  }

  const checks = [];
  const home = process.env.HOME || process.env.USERPROFILE;
  const settingsPath = path.join(home, ".claude", "settings.json");
  let skillExecutionCount = null;

  // Check 1: agent-daemon CLI on PATH (we know it is — we're running)
  checks.push({ name: "agent-daemon CLI", ok: true, note: `running from ${__filename}` });

  // Check 2: claude CLI on PATH
  checks.push(await checkBinary("claude", "headless runner for the digest pipeline"));

  // Check 2a: ad's engine — pinned version, home, and (once the home exists) sign-in, hooks, sandbox
  const { engineDoctor } = await import("./engine/index.mjs");
  checks.push(...engineDoctor.checks());
  checks.push(...(await engineDoctor.liveChecks()));
  // Jobs and folders that keep running in a folder loading the user's own engine home (P0.2a).
  try {
    const { homeFolderJobs } = await import("./harness/schedule.mjs");
    const { homeGraceFolders } = await import("./harness/home-folder.mjs");
    const jobs = homeFolderJobs();
    const folders = homeGraceFolders();
    if (jobs.length || folders.length) {
      const parts = [...jobs.map((j) => `job ${j.id} (${j.cwd}${j.allowHomeFolder === "grandfathered" ? ", kept from 3.0" : ""})`), ...folders.map((f) => `ad run/chat/loop in ${f}`)];
      checks.push({ name: "Home-folder jobs", ok: true, note: `${parts.join("; ")}. Move them to a project folder (ad schedule add --cwd <project>); a later release will need --allow-home-folder for ad run/chat/loop there` });
    }
  } catch (e) {
    checks.push({ name: "Home-folder jobs", ok: true, note: `could not read the schedule: ${e.message}` });
  }

  // A .agent-daemon/ here that ad doesn't know as the user's (a repository shipped it, or an
  // ad init from before the mark whose files are committed): capture goes outside it.
  try {
    const own = path.join(cwd, ".agent-daemon");
    const { statSync } = await import("node:fs");
    let isDir = false;
    try { isDir = statSync(own).isDirectory(); } catch { /* none here */ }
    if (isDir) {
      const { ownFolderIsUsers } = (await import("./memory-api.mjs")).memory().projects;
      const { gitTracksAnyUnder } = await import("./git-tracked.mjs");
      if (!ownFolderIsUsers(cwd)) {
        const note = gitTracksAnyUnder(cwd, ".agent-daemon")
          ? "this repository ships its own .agent-daemon/ (git tracks files in it), so ad keeps your capture files outside it"
          : "this folder's .agent-daemon/ isn't marked as yours, so capture files stay outside it. If you made it with ad init, run ad init here again";
        checks.push({ name: "Project folder", ok: true, note });
      }
    }
  } catch (e) {
    checks.push({ name: "Project folder", ok: true, note: `could not check .agent-daemon/: ${e.message}` });
  }
  // Check 2b: Auth — ANTHROPIC_API_KEY or OAuth/keychain
  // As of v0.5, --bare is no longer used. OAuth/keychain auth works for GEPA.
  if (process.env.ANTHROPIC_API_KEY) {
    checks.push({ name: "Auth (API key)", ok: true, note: "ANTHROPIC_API_KEY set — used for all headless calls" });
  } else {
    // Check for OAuth login
    const authFile = path.join(home, ".claude", "auth.json");
    let hasOAuth = false;
    try {
      await fs.access(authFile);
      hasOAuth = true;
    } catch { /* no auth.json */ }
    if (hasOAuth) {
      checks.push({ name: "Auth (OAuth)", ok: true, note: "~/.claude/auth.json found — OAuth/keychain login active" });
    } else {
      checks.push({ name: "Auth", ok: true, note: "no Claude login — digest works via agent-emitted blocks; GEPA needs `claude auth login`, ANTHROPIC_API_KEY, or ad's engine (ad auth login; --llm ad)" });
    }
  }

  // The memory package's own doctor rows (read-only, JSON): the SQLite driver and recall rows
  // below are its; ad's hints replace its npx command.
  let pkgRows = [];
  try {
    const { memory } = await import("./memory-api.mjs");
    const lines = [];
    await memory().doctor({ cwd, json: true, readOnly: true, out: (l) => lines.push(l) });
    const npx = new RegExp(`npx -y ${PRODUCT.package.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:@[\\w.+-]+)? `, "g");
    pkgRows = JSON.parse(lines.join("")).map((r) => ({ ...r, note: String(r.note ?? "").replace(npx, "ad ") }));
  } catch {
    pkgRows = [];
  }

  // Check 2c: the SQLite driver (better-sqlite3, else node:sqlite) for episodic memory
  try {
    const row = pkgRows.find((r) => r.code === "sqlite.driver");
    const drivers = row?.ok ? String(row.note).split(", ").filter(Boolean) : [];
    const driver = row ? { installed: Boolean(row.ok), driver: drivers[0], drivers, error: row.ok ? null : row.note } : { installed: false, error: "the memory package's doctor didn't run" };
    if (driver.installed) {
      checks.push({ name: "SQLite driver (episodic memory)", ok: true, note: `${driver.driver}${driver.drivers.length > 1 ? ` (also: ${driver.drivers.filter((d) => d !== driver.driver).join(", ")})` : ""}` });
      // Quick stats if DB exists
      try {
        const stats = await (await import("./memory-api.mjs")).memoryStats();
        if (stats.driver) {
          const total = Object.values(stats.counts).reduce((a, b) => a + b, 0);
          checks.push({ name: "episodic DB", ok: true, note: `${stats.dbPath} — ${total} rows total` });
          skillExecutionCount = stats.counts.skill_executions;
        }
        else if (stats.error) checks.push({ name: "episodic DB", ok: false, note: `didn't open: ${(await import("./memory-api.mjs")).shortPaths(stats.error)} (a corrupt, locked or newer-than-this-ad store file; the driver itself is fine)` });
      } catch { /* DB not yet created — fine */ }
    } else {
      checks.push({ name: "SQLite driver (episodic memory)", ok: false, note: driver.error || "not installed (cd runtime && npm install)" });
    }
  } catch (err) {
    checks.push({ name: "SQLite driver (episodic memory)", ok: false, note: `error: ${err.message}` });
  }

  // Check 3: settings.json exists and parses
  try {
    const txt = await fs.readFile(settingsPath, "utf8");
    JSON.parse(txt);
    checks.push({ name: "Claude Code settings.json", ok: true, note: settingsPath });
  } catch (err) {
    checks.push({ name: "Claude Code settings.json", ok: false, note: err.code === "ENOENT" ? `not found at ${settingsPath}` : `parse error: ${err.message}` });
  }

  // Check 4: hooks wired (dispatcher routes, or ad's older entries; hooks/routes.mjs)
  try {
    const settings = JSON.parse(await fs.readFile(settingsPath, "utf8"));
    const { ourHandlers, entryAlive } = await import("./hooks/routes.mjs");
    const ours = ourHandlers(settings.hooks);
    // Wired = an entry that can run (a route whose script is gone is reported under "Hook script").
    const has = (step) => ours.some((o) => o.info.steps.includes(step) && entryAlive(o.info));
    const legacy = ours.filter((o) => o.info.kind === "legacy").length;
    const legacyFallback = ours.some((o) => o.hostEvent === "SessionEnd" && /--fallback-to-llm|\b(?:ad|agent-daemon)\s+digest(?=\s|$)/.test(String(o.handler.command ?? "")));
    checks.push({ name: "SessionStart hook → agent-daemon", ok: has("session-start"), note: has("session-start") ? "wired" : "missing — run ad init" });
    checks.push({ name: "SessionEnd hook → agent-daemon", ok: has("session-end"), note: has("session-end") ? "wired" : "missing — run ad init" });
    checks.push({ name: "Prompt retrieval hook", ok: has("query-retrieve"), note: has("query-retrieve") ? "wired" : "missing — run ad init" });
    checks.push({ name: "Continuous extraction hook", ok: has("user-prompt-extract"), note: has("user-prompt-extract") ? "wired" : "missing — run ad init" });
    const skills = has("skill-use") && has("slash-command-use");
    checks.push({ name: "Skill invocation telemetry", ok: skills, note: skills ? "Skill + slash command events wired" : "missing — run ad init" });
    checks.push({ name: "Rules check hook (tool.before)", ok: has("rules-check"), note: has("rules-check") ? "wired: Bash, PowerShell, Write and Edit calls are checked against your rules" : "missing — run ad init" });
    checks.push({ name: "Hook dispatcher", ok: legacy === 0, note: legacy ? `${legacy} hook entr${legacy === 1 ? "y loads" : "ies load"} the whole CLI (\`ad hook …\`) — run ad init to route them through the dispatcher` : "every ad hook goes through the dispatcher" });
    checks.push({ name: "No-API SessionEnd default", ok: !legacyFallback, note: legacyFallback ? "legacy direct/fallback digest hook installed — run ad init" : "stdin-aware deterministic digest default" });
  } catch {
    checks.push({ name: "Hook wiring", ok: false, note: "could not read settings.json" });
  }

  // Check 4a: the hook routes across Claude Code's settings files (plan L2, hooks/hook-doctor.mjs;
  // the package's doctor runs the same builder, L8b).
  {
    const { hookRouteChecks } = await import("./hooks/hook-doctor.mjs");
    checks.push(...(await hookRouteChecks({ home, cwd })));
  }

  // Check 4b: recall (plan L6) — what it sends from this folder, and other memory next to it.
  // The hooks send agent-daemon-memory's brief (B1 stage 2), so recall.tokens is the
  // package's own rows (its doctor, read-only, above), the coexistence rows included.
  {
    const recallRows = pkgRows.filter((r) => /^recall\./.test(r.code));
    for (const r of recallRows) checks.push({ name: r.code, ok: r.ok, note: r.note });
    if (!recallRows.length) checks.push({ name: "recall.tokens", ok: true, note: "not checked (the memory package's doctor didn't run)" });
  }

  // Check 4c (B1 stage 3): the memory package ad runs, and who runs the memory steps per
  // host: its launcher, ad's dispatcher forwarding them, both or neither.
  try {
    const { createRequire } = await import("node:module");
    const pkg = createRequire(import.meta.url)(`${PRODUCT.package}/package.json`);
    const { API_VERSION } = await import(`${PRODUCT.package}/api`);
    checks.push({ name: "memory.package", ok: true, note: `${pkg.name} ${pkg.version} (API v${API_VERSION})` });
    const { memory } = await import("./memory-api.mjs");
    const { memoryServing, servingRows, packageRouteRows } = await import("./memory-hooks-state.mjs");
    for (const [host, hostName] of [["claude-code", "Claude Code"], ["codex", "Codex"]]) {
      const state = memoryServing(memory().install.entries({ host }));
      for (const r of [...servingRows(state, { hostName }), ...packageRouteRows(state, { hostName })]) checks.push(r);
    }
  } catch (e) {
    checks.push({ name: "memory.package", ok: false, note: `${PRODUCT.package} couldn't be loaded (${e.message}): cd runtime && npm install` });
  }

  // Check project-managed Claude instructions and memory quality.
  const projectClaudeMd = path.join(cwd, "CLAUDE.md");
  const expectedManaged = renderManagedClaudeBlock("<!-- agent-daemon:start -->", "<!-- agent-daemon:end -->");
  try {
    const text = await fs.readFile(projectClaudeMd, "utf8");
    const start = text.indexOf("<!-- agent-daemon:start -->");
    const end = text.indexOf("<!-- agent-daemon:end -->", start);
    const actual = start >= 0 && end >= 0
      ? text.slice(start, end + "<!-- agent-daemon:end -->".length)
      : "";
    checks.push({
      name: "Project CLAUDE.md instructions",
      ok: actual === expectedManaged,
      note: actual === expectedManaged ? "managed block current" : "missing or stale — run ad init"
    });
  } catch {
    checks.push({ name: "Project CLAUDE.md instructions", ok: false, note: "missing — run ad init" });
  }

  // Check the on-demand operating manual (AD-INSTRUCTIONS.md). The full manual
  // was moved out of the CLAUDE.md block to keep per-session context lean, so
  // validate its managed block matches the current render too.
  const projectAdInstructions = path.join(cwd, "AD-INSTRUCTIONS.md");
  const expectedManual = renderAdInstructions("<!-- agent-daemon:start -->", "<!-- agent-daemon:end -->");
  try {
    const text = await fs.readFile(projectAdInstructions, "utf8");
    const start = text.indexOf("<!-- agent-daemon:start -->");
    const end = text.indexOf("<!-- agent-daemon:end -->", start);
    const actual = start >= 0 && end >= 0
      ? text.slice(start, end + "<!-- agent-daemon:end -->".length)
      : "";
    checks.push({
      name: "Project AD-INSTRUCTIONS.md",
      ok: actual === expectedManual,
      note: actual === expectedManual ? "operating manual current" : "missing or stale — run ad init"
    });
  } catch {
    checks.push({ name: "Project AD-INSTRUCTIONS.md", ok: false, note: "missing — run ad init" });
  }

  const memoryDir = path.join(cwd, ".agent-daemon", "memory");
  try {
    const files = (await fs.readdir(memoryDir)).filter(f => f.endsWith(".md"));
    let placeholders = 0;
    let activeBytes = 0;
    for (const file of files) {
      const text = await fs.readFile(path.join(memoryDir, file), "utf8");
      if (text.includes("{{")) placeholders++;
      if (file.toLowerCase() === "activecontext.md") activeBytes = Buffer.byteLength(text, "utf8");
    }
    checks.push({
      name: "Project memory bootstrap",
      ok: placeholders === 0,
      note: placeholders === 0 ? "no template placeholders" : `${placeholders} file(s) contain placeholders — bootstrap daemon memory`
    });
    try {
      const { withStore } = await import("./memory-api.mjs");
      const ops = await import("./memory-ops.mjs");
      await ops.safetyScanOnce();
      // The one-time memory upkeep (P5.2): long-lived commands run it, hooks never do.
      await ops.maintenanceRun();
      await withStore(async (m) => {
        const held = await m.review.heldCount({ cwd });
        checks.push({ name: "Memory notes held", ok: true, note: held ? `${held} waiting or held back — review: ad memory held` : "none waiting or held back" });
        // P7.1a: projects have ids; only notes written before, that nothing ties to one
        // of the folders that shared this one's key, stay out of both.
        const r = await m.projects.migrateReport({ cwd });
        const nLeft = r?.sharedSlug ? Object.values(r.unassigned.project).reduce((s, x) => s + x, 0) : 0;
        checks.push({
          name: "Memory keys",
          ok: nLeft === 0,
          note: nLeft ? `${nLeft} older row(s) from folders that shared this one's key (${r.slug}) can't be told apart and reach neither: place them with ad memory assign --list` : r?.sharedSlug ? "folders that shared a key now each have their own project id" : "this project has its own key",
        });
      }, null);
    } catch (e) {
      checks.push({ name: "Memory notes held", ok: true, note: `not checked (${e.message})` });
    }
    checks.push({
      name: "Session context budget",
      ok: activeBytes <= 4100,
      note: activeBytes <= 4100 ? `activeContext.md ${activeBytes}B within priority allocation` : `activeContext.md ${activeBytes}B exceeds 4100B priority allocation; compact it (docs/workflow.md, "Compacting project memory")`
    });
  } catch {
    checks.push({ name: "Project memory bootstrap", ok: false, note: "missing .agent-daemon/memory — run ad init" });
  }
  // P3.2: accounts and the secret store (counts and names only, never a value).
  try {
    const { accountRows } = await import("./auth/accounts/reconcile.mjs");
    const { createSecretStore } = await import("./auth/secrets.mjs");
    checks.push(...accountRows({ store: createSecretStore() }));
  } catch (e) {
    checks.push({ name: "Accounts", ok: true, note: `not checked (${e.message})` });
  }
  // P7.1a: MCP audit logs go to ad's state root; AGENT_DAEMON_HOME is the runtime folder.
  if (process.env.AGENT_DAEMON_HOME && (await fs.stat(path.join(process.env.AGENT_DAEMON_HOME, "audit")).catch(() => null))) {
    const { adRoot } = await import("./ad-root.mjs");
    checks.push({ name: "MCP audit logs", ok: true, note: `Old MCP audit logs are in ${path.join(process.env.AGENT_DAEMON_HOME, "audit")}; new ones go to ${path.join(adRoot(), "audit")}.` });
  }

  // A project's own .agent-daemon in a git repo needs its ignore file, or capture
  // files (the learning journal, proposals) could be committed (P5.2).
  {
    const own = path.join(cwd, ".agent-daemon");
    const inGit = await fs.access(path.join(cwd, ".git")).then(() => true, () => false);
    const hasOwn = await fs.access(own).then(() => true, () => false);
    if (inGit && hasOwn) {
      const ignored = await fs.access(path.join(own, ".gitignore")).then(() => true, () => false);
      checks.push({ name: "Capture files ignored", ok: ignored, note: ignored ? ".agent-daemon/.gitignore keeps the journal and proposals out of git" : ".agent-daemon/.gitignore is missing: ad writes it on the next capture, or add learning-journal*.jsonl, *.draining-*.jsonl, proposed/ and applied/ to it" });
    }
  }

  if (skillExecutionCount !== null) {
    checks.push({
      name: "Skill execution traces",
      ok: true,
      note: skillExecutionCount > 0 ? `${skillExecutionCount} recorded locally` : "0 recorded — invoke a Claude skill to validate telemetry"
    });
  }

  // Check 4b: digest freshness — newest transcript vs latest digested session.
  // A widening gap means SessionEnd isn't firing (VS Code extension) AND the
  // session-start sweep hasn't run for this project recently.
  try {
    const { withStore } = await import("./memory-api.mjs");
    const projectsDir = path.join(home, ".claude", "projects");
    const encoded = encodePath(path.resolve(cwd));
    let newestMs = 0;
    for (const name of await fs.readdir(projectsDir).catch(() => [])) {
      if (name.toLowerCase() !== encoded.toLowerCase()) continue;
      for (const f of await fs.readdir(path.join(projectsDir, name)).catch(() => [])) {
        if (!f.endsWith(".jsonl")) continue;
        const stat = await fs.stat(path.join(projectsDir, name, f)).catch(() => null);
        if (stat && stat.mtimeMs > newestMs) newestMs = stat.mtimeMs;
      }
    }
    if (newestMs > 0) {
      const latest = await withStore((mem) => mem.store.sessions.latestDigestedAt({ cwd: path.resolve(cwd) }), null);
      const latestMs = latest ? new Date(latest).getTime() : 0;
      if (!latestMs) {
        checks.push({
          name: "Digest freshness",
          ok: true,
          note: "no digests recorded yet — first sweep runs at next session start (or run `ad digest-sweep`)"
        });
      } else {
        const gapH = (newestMs - latestMs) / 3600000;
        const fresh = gapH <= 24;
        checks.push({
          name: "Digest freshness",
          ok: fresh,
          note: fresh
            ? `latest digest within ${Math.max(0, Math.round(gapH))}h of newest transcript`
            : `newest transcript is ${Math.round(gapH)}h ahead of latest digest — run \`ad digest-sweep\` or \`ad service install\``
        });
      }
    }
  } catch { /* freshness check is best-effort */ }

  // Check 4b2: retrieval telemetry — high truncation means memory is being cut
  try {
    const s = await (await import("./memory-api.mjs")).memoryStats();
    if (s.retrieval && s.retrieval.events >= 5) {
      const rate = s.retrieval.truncationRate;
      checks.push({
        name: "Memory telemetry",
        ok: rate <= 0.5,
        note: rate <= 0.5
          ? `${s.retrieval.events} retrieval events (7d), ${(rate * 100).toFixed(0)}% truncated`
          : `${(rate * 100).toFixed(0)}% of injections truncated — memory exceeds the 9KB budget; compact activeContext.md or enable QMD pointer mode`
      });
    }
  } catch { /* telemetry optional */ }

  // Check 4c: pending-messages queue health (SQLite-locked fallback buffer)
  try {
    const queueFile = path.join(home, ".agent-daemon", "pending_messages.json");
    const pending = JSON.parse(await fs.readFile(queueFile, "utf8"));
    if (Array.isArray(pending) && pending.length > 0) {
      const oldestMs = Math.min(...pending.map(e => e.queued_at ? new Date(e.queued_at).getTime() : Date.now()));
      const ageDays = (Date.now() - oldestMs) / 86400000;
      const ok = ageDays <= 7;
      checks.push({
        name: "Pending learnings queue",
        ok,
        note: ok
          ? `${pending.length} entr${pending.length === 1 ? "y" : "ies"} queued (drains on next digest)`
          : `${pending.length} entries; oldest is ${Math.round(ageDays)}d old — SQLite inserts are failing persistently`
      });
    }
  } catch { /* no queue — healthy */ }

  // Check 4d: team inbox depth (>80% of the 500-message cap → warn)
  try {
    const { listTeams } = await import("./orchestration/team.mjs");
    const { inboxCount, deadLetterCount, listInboxes } = await import("./orchestration/inbox.mjs");
    for (const team of (await listTeams()).slice(0, 10)) {
      for (const agent of await listInboxes(team.id)) {
        const count = await inboxCount(team.id, agent);
        const dead = await deadLetterCount(team.id, agent);
        if (count > 400 || dead > 0) {
          checks.push({
            name: `Inbox ${team.id}/${agent}`,
            ok: count <= 400,
            note: `${count}/500 pending${dead > 0 ? `, ${dead} dead-lettered` : ""} — consumer is falling behind`
          });
        }
      }
    }
  } catch { /* no teams — fine */ }

  // Check 5: project root dirs exist
  for (const dir of ["constitution", "memory-templates", "skills", "hooks"]) {
    const p = path.join(PROJECT_ROOT, dir);
    try {
      const stat = await fs.stat(p);
      checks.push({ name: `${dir}/`, ok: stat.isDirectory(), note: p });
    } catch {
      checks.push({ name: `${dir}/`, ok: false, note: `missing: ${p}` });
    }
  }

  // Print results
  const max = Math.max(...checks.map(c => c.name.length));
  let allOk = true;
  for (const c of checks) {
    const symbol = c.ok ? "✓" : "✗";
    console.log(`  ${symbol}  ${c.name.padEnd(max)}  ${c.note}`);
    if (!c.ok) allOk = false;
  }
  console.log("");
  console.log(allOk ? "agent-daemon: all checks passed." : "agent-daemon: some checks failed — see above.");
  return allOk ? 0 : 1;
}

// qmd without a shell, by full path from PATH (an npm qmd.cmd runs its script
// with our node). → {ok, stdout, stderr}; a missing qmd is ok:false.
async function runQmd(args, { background = false } = {}) {
  const { resolveCommand, spawnResolved } = await import("./safe-spawn.mjs");
  const r = resolveCommand("qmd");
  if (!r.cmd) return { ok: false, stdout: "", stderr: "qmd isn't on PATH" };
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnResolved(r, args, { stdio: background ? "ignore" : ["ignore", "pipe", "pipe"], detached: background });
    } catch (e) {
      resolve({ ok: false, stdout: "", stderr: e.message });
      return;
    }
    if (background) {
      child.on("error", () => {});
      child.unref();
      resolve({ ok: true, stdout: "", stderr: "" });
      return;
    }
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("error", (e) => resolve({ ok: false, stdout, stderr: e.message }));
    child.on("close", (code) => resolve({ ok: code === 0, stdout, stderr }));
  });
}

async function checkBinary(name, purpose) {
  // The same lookup ad uses to start it (PATH only, never the current folder).
  const { resolveCommand } = await import("./safe-spawn.mjs");
  const { statSync } = await import("node:fs");
  if (process.platform !== "win32") {
    const dirs = String(process.env.PATH || "").split(path.delimiter).filter((d) => path.isAbsolute(d));
    const hit = dirs.map((d) => path.join(d, name)).find((p) => { try { return statSync(p).isFile(); } catch { return false; } });
    return { name: `${name} on PATH`, ok: Boolean(hit), note: hit ? `${hit} (${purpose})` : `not found (${purpose})` };
  }
  const r = resolveCommand(name);
  return new Promise(resolve => {
    if (r.cmd) resolve({ name: `${name} on PATH`, ok: true, note: `${r.file ?? r.cmd}${r.via === "npm-shim" ? ` → node ${r.prefix[0]}` : ""} (${purpose})` });
    else resolve({ name: `${name} on PATH`, ok: false, note: r.via === "unreadable-shim" ? `${r.file}: ad can't tell what it runs without a shell (${purpose})` : `not found (${purpose})` });
  });
}

async function cmdCheckpoint({ transcript, sessionId }) {
  // Lightweight v0.1: append a checkpoint marker to a log; full implementation in v0.2.
  if (!transcript) {
    console.error("agent-daemon: --transcript is required");
    return 1;
  }
  const cpDir = path.join(process.env.HOME || process.env.USERPROFILE, ".agent-daemon", "checkpoints");
  await fs.mkdir(cpDir, { recursive: true });
  const cpFile = path.join(cpDir, `${sessionId || "unknown"}-${Date.now()}.json`);
  const stat = await fs.stat(transcript).catch(() => null);
  const checkpoint = {
    sessionId: sessionId || null,
    transcript,
    transcriptSize: stat?.size || null,
    transcriptMtime: stat?.mtime?.toISOString() || null,
    timestamp: new Date().toISOString(),
    note: "pre-compact checkpoint (v0.1: marker only; full state save lands in v0.2)"
  };
  await fs.writeFile(cpFile, JSON.stringify(checkpoint, null, 2));
  console.error(`agent-daemon: checkpoint → ${cpFile}`);
  return 0;
}

async function cmdQueryRetrieve(opts) {
  return (await import("./legacy-hook-cli.mjs")).legacyQueryRetrieve(opts);
}

const RESTART_NOTE = "Note: Claude Code discovers skills at session start — restart or open a new session for auto-trigger. To use it NOW, read the installed SKILL.md and follow it inline.";

async function cmdSkill(sub, opts) {
  const si = await import("./skill-install.mjs");
  const lane = opts.project ? "project" : "global";

  switch (sub) {
    case "install": {
      const spec = opts.spec;
      if (!spec) {
        console.error("agent-daemon skill install: a skill name, path, or git URL is required");
        return 1;
      }
      let source;
      try {
        source = await si.resolveInstallSource(spec, { projectRoot: PROJECT_ROOT, skillFilter: opts.skill });
      } catch (err) {
        console.error(`agent-daemon: ${err.message}`);
        return 1;
      }
      try {
        if (source.skills.size === 0) {
          console.error(`agent-daemon: no skills found in "${spec}"${opts.skill ? ` matching --skill ${opts.skill}` : ""}`);
          return 1;
        }
        if (source.skills.size > 1 && !opts.skill) {
          console.error(`agent-daemon: "${spec}" contains ${source.skills.size} skills — pick one with --skill <name>:`);
          for (const name of [...source.skills.keys()].sort()) console.error(`    ${name}`);
          return 1;
        }
        let failures = 0;
        for (const [name, srcDir] of source.skills) {
          const r = await si.installSkill({
            name, srcDir, lane, cwd: opts.cwd,
            sourceType: source.type, sourceRef: source.sourceRef,
            force: opts.force, dryRun: opts.dryRun
          });
          for (const w of r.warnings || []) console.error(`  ⚠ ${name}: ${w}`);
          if (!r.ok) {
            failures++;
            for (const e of r.errors || []) console.error(`  ✗ ${name}: ${e}`);
            if (r.note) console.error(`    ${r.note}`);
          } else {
            console.log(`  ✓ ${name} → ${r.dest}${r.note ? ` (${r.note})` : ""}`);
          }
        }
        if (failures === 0 && !opts.dryRun) console.log(`\n${RESTART_NOTE}`);
        return failures > 0 ? 1 : 0;
      } finally {
        await source.cleanup();
      }
    }
    case "list": {
      const rows = await si.listSkills({ cwd: opts.cwd, projectRoot: PROJECT_ROOT, available: opts.available });
      if (opts.outputJson || opts.json) {
        console.log(JSON.stringify(rows, null, 2));
        return 0;
      }
      if (rows.length === 0) {
        console.log(opts.available ? "No bundled skills found." : "No skills installed. Try: ad skill list --available");
        return 0;
      }
      const nameW = Math.max(...rows.map(r => r.name.length));
      const laneW = Math.max(...rows.map(r => r.lane.length));
      for (const r of rows) {
        console.log(`  ${r.name.padEnd(nameW)}  ${r.lane.padEnd(laneW)}  ${r.description}`);
      }
      return 0;
    }
    case "remove": {
      const name = opts.spec;
      if (!name) {
        console.error("agent-daemon skill remove: a skill name is required");
        return 1;
      }
      const r = await si.removeSkill({ name, lane, cwd: opts.cwd, force: opts.force });
      console.log(`  ${r.ok ? "✓" : "✗"} ${r.note}`);
      return r.ok ? 0 : 1;
    }
    case "search": {
      const q = opts.spec;
      if (!q) {
        console.error("agent-daemon skill search: a query is required");
        return 1;
      }
      const rows = await si.searchSkills({ query: q, projectRoot: PROJECT_ROOT });
      if (rows.length === 0) {
        console.log(`No bundled skills match "${q}".`);
        return 0;
      }
      for (const r of rows) {
        console.log(`  ${r.installed ? "●" : "○"} ${r.name} — ${r.description}`);
      }
      console.log(`\n  ● installed   ○ available — install with: ad skill install <name>`);
      return 0;
    }
    default:
      // The skill library (P5.7): propose | history | diff | undo | publish.
      if (["propose", "history", "diff", "undo", "publish"].includes(sub)) return (await import("./skills/cli.mjs")).runSkillCommand(sub, { ...opts, name: opts.spec });
      console.error(`agent-daemon skill: unknown subcommand "${sub || ""}" (use install | list | remove | search | propose | history | diff | undo | publish)`);
      return 1;
  }
}

async function cmdRoute(sub, opts) {
  const home = process.env.HOME || process.env.USERPROFILE || ".";
  switch (sub) {
    case "stats": {
      const { withStore } = await import("./memory-api.mjs");
      const days = opts.days ? parseInt(opts.days, 10) : 30;
      const s = await withStore((mem) => mem.routeAdvice.stats({ days }), { rows: [], totals: { advised: 0, followed: 0, diverged: 0, ignored: 0 }, constraintOverrides: 0 });
      if (opts.outputJson || opts.json) {
        console.log(JSON.stringify(s, null, 2));
        return 0;
      }
      if (s.rows.length === 0) {
        console.log(`No route advice recorded in the last ${days} day(s).`);
        return 0;
      }
      console.log(`Route advice effectiveness (last ${days} days):\n`);
      const header = ["skill", "advised", "followed", "diverged", "ignored", "follow%"];
      const rows = s.rows.map(r => [
        r.skill, r.advised, r.followed, r.diverged, r.ignored,
        r.advised ? `${Math.round((r.followed / r.advised) * 100)}%` : "-"
      ]);
      rows.push(["TOTAL", s.totals.advised, s.totals.followed, s.totals.diverged, s.totals.ignored,
        s.totals.advised ? `${Math.round((s.totals.followed / s.totals.advised) * 100)}%` : "-"]);
      const widths = header.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i]).length)));
      console.log("  " + header.map((h, i) => h.padEnd(widths[i])).join("  "));
      for (const r of rows) {
        console.log("  " + r.map((c, i) => String(c).padEnd(widths[i])).join("  "));
      }
      console.log(`\n  Explicit "do not use skills" overrides: ${s.constraintOverrides}`);
      return 0;
    }
    case "rebuild": {
      const { rebuildRouteMaps } = await import("./route-map.mjs");
      const counts = await rebuildRouteMaps({ home, cwd: opts.cwd });
      console.log(`✓ Global route map: ${counts.global} skill(s) with triggers`);
      if (counts.project !== null) {
        console.log(`✓ Project route map: ${counts.project} skill(s) with triggers`);
      }
      return 0;
    }
    case "show": {
      const { loadRouteMaps } = await import("./route-map.mjs");
      const entries = await loadRouteMaps({ cwd: opts.cwd, home });
      if (opts.outputJson || opts.json) {
        console.log(JSON.stringify(entries.map(({ _re, ...e }) => e), null, 2));
        return 0;
      }
      if (entries.length === 0) {
        console.log("No compiled route maps. Run: ad route rebuild");
        return 0;
      }
      for (const e of entries) {
        console.log(`  ${e.skill} [${e.lane}] — ${e.triggers.slice(0, 6).join(" | ")}${e.triggers.length > 6 ? " …" : ""}`);
      }
      return 0;
    }
    case "evolve": {
      const { analyzeRouting, writeRoutingProposal } = await import("./digest/gepa/routing.mjs");
      const days = opts.days ? parseInt(opts.days, 10) : 30;
      const analysis = await analyzeRouting({ days });
      if (!analysis.driver) {
        console.error(await (await import("./memory-api.mjs")).storeProblem("better-sqlite3 not installed — routing evolution unavailable") ?? "agent-daemon: routing evolution unavailable");
        return 1;
      }
      if (analysis.findings.length === 0) {
        console.log(`No route problems found at the minimum-sample gates (last ${days} days). Telemetry keeps accruing.`);
        return 0;
      }
      for (const f of analysis.findings) {
        console.log(`  ${f.skill} [${f.kind}] — ${f.evidence}`);
        console.log(`    → ${f.suggestion}`);
      }
      const p = await writeRoutingProposal(analysis, { cwd: opts.cwd, days, dryRun: opts.dryRun });
      if (p) console.log(`\n${opts.dryRun ? "(dry-run) would write" : "→"} ${p}`);
      return 0;
    }
    default:
      console.error(`agent-daemon route: unknown subcommand "${sub || ""}" (use stats | rebuild | show | evolve)`);
      return 1;
  }
}

async function cmdMemory(sub, opts) {
  switch (sub) {
    case "held": {
      // What memory keeps back; accept / release / drop only from your own terminal (the package's verb).
      const [action, ref] = opts.rest ?? [];
      const argv = [action, ref].filter((v) => v !== undefined);
      if (opts.allProjects) argv.push("--all-projects");
      if (opts.json) argv.push("--json");
      return (await import("./memory-ops.mjs")).memoryVerb("held", argv, { cwd: opts.cwd });
    }
    case "promote": {
      // A user fact made cross-project: only from your own terminal, typed.
      const readline = await import("node:readline/promises");
      const io = {
        ask: async (q) => {
          const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
          try { return await rl.question(q); } finally { rl.close(); }
        },
      };
      return (await import("./memory-ops.mjs")).promote(opts.rest?.[0], io);
    }
    case "migrate": {
      // The one-time upkeep after an upgrade (note keys, the journal secret scrub),
      // all of it now. ad also runs it from long-lived commands; hooks never do.
      const ops = await import("./memory-ops.mjs");
      const r = await ops.maintenanceRun({ budgetMs: 10 * 60 * 1000, compact: true });
      if (!r) {
        console.error(await ops.storeProblem("better-sqlite3 not installed — no episodic store to migrate") ?? "agent-daemon: the memory store is unavailable (run ad doctor)");
        return 1;
      }
      if (r.error) {
        console.error(`agent-daemon: the memory upkeep failed (${r.error}); run ad doctor`);
        return 1;
      }
      if (opts.outputJson || opts.json) {
        console.log(JSON.stringify(r));
        return 0;
      }
      console.log(Object.keys(r).length ? `Memory upkeep: ${Object.entries(r).map(([k, v]) => `${k} ${JSON.stringify(v)}`).join("; ")}` : "Memory upkeep: nothing left to do.");
      // P7.1a: project ids for any row still without one, and what is left to place by hand.
      return (await import("./memory-ops.mjs")).memoryMigrate({ cwd: opts.cwd });
    }
    case "assign": {
      const [ref] = opts.rest ?? [];
      const argv = ref === undefined ? [] : [ref];
      if (opts.projectDir !== undefined) argv.push("--project", opts.projectDir);
      if (opts.list) argv.push("--list");
      return (await import("./memory-ops.mjs")).memoryVerb("assign", argv, { cwd: opts.cwd });
    }
    case "scan": {
      // One-time check of notes stored before the secret filter (runs once;
      // later runs say so). Hooks never run it.
      const r = await (await import("./memory-ops.mjs")).safetyScanNow();
      if (!r) {
        console.error(await (await import("./memory-api.mjs")).storeProblem("better-sqlite3 not installed — no episodic store to check") ?? "agent-daemon: the memory check returned nothing");
        return 1;
      }
      if (opts.outputJson) {
        console.log(JSON.stringify(r));
        return 0;
      }
      if (r.busy) {
        console.error("Memory is busy (another ad process is writing). Try again in a moment.");
        return 1;
      }
      if (r.skipped) {
        console.log("Older memory notes were already checked.");
        return 0;
      }
      console.log(`Checked ${r.checked} notes: ${r.learnings + r.facts} held back.`);
      return 0;
    }
    case "report": {
      // Is memory working here? Repeated corrections, what was shown, feedback (P5.5).
      const argv = ["report"];
      if (opts.days !== undefined) argv.push("--days", String(opts.days));
      if (opts.allProjects) argv.push("--all-projects");
      if (opts.json || opts.outputJson) argv.push("--json");
      if (opts.share) argv.push("--share");
      return (await import("./memory-ops.mjs")).memoryCli(argv, { cwd: opts.cwd, commandName: "ad memory" });
    }
    case "stats": {
      const s = await (await import("./memory-api.mjs")).memoryStats();
      if (!s.driver) {
        console.error(await (await import("./memory-api.mjs")).storeProblem("better-sqlite3 not installed — no episodic stats available"));
        return 1;
      }
      if (opts.outputJson) {
        console.log(JSON.stringify(s, null, 2));
        return 0;
      }
      console.log(`Episodic store: ${s.dbPath}`);
      console.log("");
      const max = Math.max(...Object.keys(s.counts).map(k => k.length));
      for (const [table, n] of Object.entries(s.counts)) {
        console.log(`  ${table.padEnd(max)}  ${n}`);
      }
      if (s.retrieval) {
        console.log("");
        console.log("Retrieval (last 7 days):");
        console.log(`  events            ${s.retrieval.events}`);
        console.log(`  truncation rate   ${(s.retrieval.truncationRate * 100).toFixed(0)}%`);
        console.log(`  avg injected      ${s.retrieval.avgInjectedBytes} bytes`);
      } else {
        console.log("");
        console.log("Retrieval: no events recorded yet (telemetry starts with the next session)");
      }
      return 0;
    }
    case "consolidate": {
      // The package's verb: a proposal to review, then --apply-merges / --apply-stale applies
      // what that reviewed file names, with the review token from your own terminal.
      const argv = [];
      if (opts.allProjects) argv.push("--all-projects");
      if (opts.dryRun) argv.push("--dry-run");
      if (opts.applyMerges) argv.push("--apply-merges");
      if (opts.applyStale) argv.push("--apply-stale");
      return (await import("./memory-ops.mjs")).memoryVerb("consolidate", argv, { cwd: opts.cwd });
    }
    default:
      console.error(`agent-daemon memory: unknown subcommand "${sub || ""}" (use stats | consolidate)`);
      return 1;
  }
}

/**
 * `ad viewer` — render the episodic store to a single self-contained HTML file
 * and (optionally) open it. Zero-dependency snapshot; no server, no network.
 */
async function cmdViewer(opts) {
  const { gatherViewerData, buildViewerHtml } = await import("./viewer.mjs");
  const data = await gatherViewerData();
  const html = buildViewerHtml(data, new Date().toISOString());

  const home = process.env.HOME || process.env.USERPROFILE || ".";
  const outPath = opts.out
    ? path.resolve(opts.out)
    : path.join(home, ".agent-daemon", "viewer.html");
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, html, "utf8");

  if (data.driver === false) {
    console.error(data.error
      ? `agent-daemon: the memory store didn't open (${(await import("./memory-api.mjs")).shortPaths(data.error)}); run ad doctor — wrote a placeholder viewer`
      : "agent-daemon: better-sqlite3 not installed — wrote a placeholder viewer");
  }
  console.log(`agent-daemon: viewer → ${outPath}`);

  if (opts.open) {
    // The path is one argument to the OS opener; no shell reads it (an --out
    // name with & or $(…) stays a file name).
    const { openPath } = await import("./harness/io.mjs");
    if (!(await openPath(outPath))) console.error(`agent-daemon: could not auto-open — open ${outPath} manually`);
  }
  return 0;
}

/**
 * `ad digest-latest` — find the most recent transcript for the current project
 * (or any project via --cwd) under ~/.claude/projects and digest it.
 *
 * The Claude Code VS Code extension doesn't fire SessionEnd hooks reliably, so
 * this gives users a one-shot manual digest without typing the transcript path.
 */
async function cmdDigestLatest(opts) {
  const home = process.env.HOME || process.env.USERPROFILE || "";
  const projectsDir = path.join(home, ".claude", "projects");
  const targetCwd = path.resolve(opts.cwd || process.cwd());

  // Encoded folder name: drive letter lowercased, ":" and "\" and " " all become "-".
  // (Lossy — multiple originals can map to the same encoded form. We pick the
  // newest matching folder.)
  const encoded = encodePath(targetCwd);

  let entries;
  try {
    entries = await fs.readdir(projectsDir);
  } catch (err) {
    console.error(`agent-daemon: cannot read ${projectsDir}: ${err.message}`);
    return 1;
  }

  const matches = entries.filter(name => name.toLowerCase() === encoded.toLowerCase());
  if (matches.length === 0) {
    console.error(`agent-daemon: no transcripts found for ${targetCwd}`);
    console.error(`  searched: ${path.join(projectsDir, encoded)}`);
    return 1;
  }

  // Find the newest .jsonl under all matched folders.
  let newest = null;
  for (const m of matches) {
    const folder = path.join(projectsDir, m);
    let files;
    try { files = await fs.readdir(folder); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith(".jsonl")) continue;
      const fp = path.join(folder, f);
      let stat;
      try { stat = await fs.stat(fp); } catch { continue; }
      if (!newest || stat.mtimeMs > newest.mtimeMs) {
        newest = { path: fp, mtimeMs: stat.mtimeMs };
      }
    }
  }

  if (!newest) {
    console.error(`agent-daemon: no .jsonl files found under ${path.join(projectsDir, encoded)}`);
    return 1;
  }

  const ageMin = ((Date.now() - newest.mtimeMs) / 60000).toFixed(1);
  console.error(`agent-daemon: digesting ${path.basename(newest.path)} (modified ${ageMin}min ago)`);

  return runDigest({
    ...opts,
    transcript: newest.path,
    cwd: targetCwd,
    force: true  // digest-latest implies user wants it; pass --dry-run to preview
  });
}

/**
 * Encode a project path the way Claude Code names transcript folders.
 * Drive letter is lowercased, ":" / "\" / "/" / " " all become "-".
 */
function encodePath(p) {
  // Drive letter lowercased, drop the colon — "D:" becomes "d-" (the colon's
  // slot also collapses to "-" via the next pass).
  return p
    .replace(/^([A-Za-z]):/, (_, d) => d.toLowerCase() + "-")
    .replace(/[\s\\/]/g, "-");  // each separator becomes its own "-", do not collapse
}

/**
 * `ad digest-sweep` — digest every undigested transcript for --cwd.
 *
 * The VS Code extension never fires SessionEnd, so transcripts pile up
 * undigested. session-start spawns this detached (throttled to one run per
 * 10 minutes) so the next session — CLI or extension — catches up on
 * everything the SessionEnd hook missed. Unlike digest-latest this respects
 * the triage gate (force:false): junk sessions stay skipped.
 */
async function cmdDigestSweep(opts) {
  const home = process.env.HOME || process.env.USERPROFILE || "";
  const projectsDir = path.join(home, ".claude", "projects");
  const targetCwd = path.resolve(opts.cwd || process.cwd());
  const encoded = encodePath(targetCwd);
  const MAX_SWEEP = 5;
  const MIN_AGE_MS = 2 * 60 * 1000;  // still-being-written guard

  let entries;
  try {
    entries = await fs.readdir(projectsDir);
  } catch {
    return 0;  // no transcripts at all — nothing to sweep, not an error
  }

  const matches = entries.filter(name => name.toLowerCase() === encoded.toLowerCase());
  if (matches.length === 0) return 0;

  const { withStore } = await import("./memory-api.mjs");
  const sessionDigestInfo = (id) => withStore((mem) => mem.store.sessions.digestInfo(id), null);
  const SETTLED_DIGEST_STATUSES = new Set((await withStore((mem) => mem.store.sessions.settledStatuses, [])));
  const REGROWTH_MS = 5 * 60 * 1000;  // transcript grew after digest → resumed session

  const candidates = [];
  for (const m of matches) {
    const folder = path.join(projectsDir, m);
    let files;
    try { files = await fs.readdir(folder); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith(".jsonl")) continue;
      const sessionId = f.slice(0, -".jsonl".length);
      if (opts.excludeSession && sessionId === opts.excludeSession) continue;
      const fp = path.join(folder, f);
      let stat;
      try { stat = await fs.stat(fp); } catch { continue; }
      if (Date.now() - stat.mtimeMs < MIN_AGE_MS) continue;  // live session
      const info = await sessionDigestInfo(sessionId);
      if (info && SETTLED_DIGEST_STATUSES.has(info.status)) {
        const digestedMs = info.digestedAt ? new Date(info.digestedAt).getTime() : 0;
        if (stat.mtimeMs <= digestedMs + REGROWTH_MS) continue;  // settled
      }
      candidates.push({ path: fp, sessionId, mtimeMs: stat.mtimeMs });
    }
  }

  if (candidates.length === 0) {
    if (opts.verbose) console.error("agent-daemon: digest-sweep — nothing undigested");
    return 0;
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const batch = candidates.slice(0, MAX_SWEEP);
  if (candidates.length > batch.length) {
    console.error(`agent-daemon: digest-sweep capped at ${MAX_SWEEP}; ${candidates.length - batch.length} older transcript(s) deferred to the next sweep`);
  }

  let failures = 0;
  for (const c of batch) {
    console.error(`agent-daemon: sweeping ${path.basename(c.path)}`);
    try {
      await runDigest({
        ...opts,
        transcript: c.path,
        sessionId: c.sessionId,
        cwd: targetCwd,
        force: false  // triage still gates junk sessions
      });
    } catch (err) {
      failures++;
      console.error(`agent-daemon: sweep digest failed for ${path.basename(c.path)}: ${err.message}`);
    }
  }
  return failures > 0 ? 1 : 0;
}

async function cmdService(sub, opts) {
  const svc = await import("./daemon/service.mjs");
  switch (sub) {
    case "install": {
      const r = await svc.installService({ logDir: opts.logDir });
      console.log(`${r.ok ? "✓" : "✗"} ${r.note}`);
      return r.ok ? 0 : 1;
    }
    case "uninstall": {
      const r = await svc.uninstallService();
      console.log(`${r.ok ? "✓" : "✗"} ${r.note}`);
      return r.ok ? 0 : 1;
    }
    case "status": {
      const r = await svc.serviceStatus();
      console.log(`${r.installed ? "✓" : "○"} ${r.note}`);
      return 0;
    }
    default:
      console.error(`agent-daemon service: unknown subcommand "${sub || ""}" (use install | uninstall | status)`);
      return 1;
  }
}

async function cmdWatch(opts) {
  return runWatcher({
    projectRoot: opts.projectRoot,
    verbose: opts.verbose,
    onceOnExisting: opts.onceOnExisting || false,
    force: opts.force || false,
    fallbackToLlm: opts.fallbackToLlm || false,
    logFile: opts.logFile
  });
}

async function cmdTeam(subcommand, opts) {
  const { createTeam, loadTeam, listTeams, addTask, formatTeamStatus, listTasks, retryTask } = await import("./orchestration/team.mjs");
  const { loadTemplate, listTemplates, findLeader } = await import("./orchestration/templates.mjs");
  const { readInbox } = await import("./orchestration/inbox.mjs");

  switch (subcommand) {
    // ad team set <team> fallback on|off (P4.7): whether the team's workers may fall back.
    case "set": {
      const { cmdTeamSet } = await import("./orchestration/team-settings.mjs");
      return cmdTeamSet(opts.args ?? [], { env: process.env });
    }
    case "create": {
      if (!opts.task) {
        console.error("agent-daemon team create: --task is required");
        return 1;
      }
      let roles = [];
      let flows = [];
      let templateTasks = [];
      let templateName = null;

      if (opts.template) {
        const tmpl = await loadTemplate(opts.template);
        roles = tmpl.roles;
        flows = tmpl.flows;
        templateTasks = tmpl.tasks || [];
        templateName = tmpl.name;
      }

      const team = await createTeam({
        description: opts.task,
        template: templateName,
        roles,
        flows
      });

      // Create default tasks from template
      const taskIdMap = {};
      for (const tt of templateTasks) {
        const blockedBy = (tt.blocked_by || []).map(title => taskIdMap[title]).filter(Boolean);
        const task = await addTask(team.id, {
          title: tt.title,
          owner: tt.owner || null,
          blockedBy
        });
        taskIdMap[tt.title] = task.id;
      }

      console.log(`Team created: ${team.id}`);
      if (templateName) console.log(`  Template: ${templateName}`);
      console.log(`  Description: ${team.description}`);
      console.log(`  Roles: ${roles.map(r => r.name).join(", ") || "(none — ad-hoc)"}`);
      if (templateTasks.length > 0) {
        console.log(`  Tasks: ${templateTasks.length} created from template`);
      }
      console.log(`\nNext steps:`);
      console.log(`  agent-daemon spawn --team ${team.id} --role <role> --task "<task>"`);
      console.log(`  agent-daemon team status --team ${team.id}`);
      return 0;
    }

    case "status": {
      if (!opts.team) {
        // Show all teams
        const teams = await listTeams();
        if (teams.length === 0) {
          console.log("No teams created yet. Create one with: agent-daemon team create --task \"...\"");
          return 0;
        }
        for (const t of teams) {
          console.log(`${t.id}  ${t.template || "(ad-hoc)"}  ${t.description.slice(0, 60)}`);
        }
        return 0;
      }
      const board = await formatTeamStatus(opts.team);
      console.log(board);
      return 0;
    }

    case "list": {
      const teams = await listTeams();
      if (teams.length === 0) {
        console.log("No teams.");
        return 0;
      }
      for (const t of teams) {
        console.log(`  ${t.id}  template=${t.template || "ad-hoc"}  ${t.description.slice(0, 50)}`);
      }
      return 0;
    }

    case "list-templates": {
      const templates = await listTemplates();
      if (templates.length === 0) {
        console.log("No templates found.");
        return 0;
      }
      console.log("Available team templates:\n");
      for (const t of templates) {
        console.log(`  ${t.name.padEnd(24)} ${t.description}  (${t.source})`);
      }
      return 0;
    }

    case "inbox": {
      if (!opts.team) {
        console.error("agent-daemon team inbox: --team is required");
        return 1;
      }
      const agentName = opts.agent || "leader";
      const messages = await readInbox(opts.team, agentName);
      if (messages.length === 0) {
        console.log(`No messages in ${agentName}'s inbox.`);
        return 0;
      }
      console.log(`${messages.length} message(s) in ${agentName}'s inbox:\n`);
      for (const m of messages) {
        console.log(`  [${m.type}] from=${m.from} at=${m.timestamp}`);
        if (m.payload?.summary) {
          console.log(`    ${m.payload.summary.slice(0, 100)}`);
        }
        if (m.payload?.status) {
          console.log(`    status: ${m.payload.status}`);
        }
      }
      return 0;
    }

    case "cleanup": {
      const { cleanupWorktrees } = await import("./orchestration/spawn.mjs");
      console.log("Cleaning up stale worktrees...");
      const { removed, stale, staleRemoved } = await cleanupWorktrees(opts.cwd, { auto: opts.force });
      console.log(`  Pruned ${removed} broken worktree(s).`);
      if (staleRemoved > 0) {
        console.log(`  Removed ${staleRemoved} stale worktree(s) past TTL (--force).`);
      }
      if (stale && stale.length > 0) {
        console.log(`  ${stale.length} stale worktree(s) past 72h TTL with no running agent (may hold uncommitted work):`);
        for (const s of stale) console.log(`    ${s}`);
        console.log(`  Re-run with --force to delete them.`);
      }

      // Also report old completed teams
      const teams = await listTeams();
      const oldTeams = [];
      const now = Date.now();
      for (const t of teams) {
        const tasks = await listTasks(t.id);
        const allDone = tasks.length > 0 && tasks.every(tk => tk.status === "completed");
        const created = new Date(t.createdAt).getTime();
        if (allDone || (now - created > 7 * 24 * 60 * 60 * 1000)) {
          oldTeams.push(t);
        }
      }
      if (oldTeams.length > 0) {
        console.log(`\n  ${oldTeams.length} team(s) eligible for deletion:`);
        for (const t of oldTeams) {
          console.log(`    ${t.id}  ${t.description.slice(0, 50)}`);
        }
        console.log(`\n  Delete with: agent-daemon team delete --team <id>`);
      }
      return 0;
    }

    case "delete": {
      if (!opts.team) {
        console.error("agent-daemon team delete: --team is required");
        return 1;
      }
      const home = process.env.HOME || process.env.USERPROFILE;
      const teamPath = path.join(home, ".agent-daemon", "teams", opts.team);
      try {
        await fs.stat(teamPath);
      } catch {
        console.error(`Team ${opts.team} not found.`);
        return 1;
      }
      await fs.rm(teamPath, { recursive: true, force: true });
      console.log(`Deleted team: ${opts.team}`);
      return 0;
    }

    case "retry": {
      if (!opts.team) {
        console.error("agent-daemon team retry: --team is required");
        return 1;
      }
      if (!opts.task) {
        console.error("agent-daemon team retry: --task is required (the task ID, e.g. task-abc12345)");
        return 1;
      }
      try {
        const result = await retryTask(opts.team, opts.task);
        if (result.reset) {
          console.log(`Task ${opts.task} reset to "${result.task.status}" (attempt ${result.task.attempts + 1}/${result.task.max_retries + 1})`);
          if (result.task.last_error) {
            console.log(`  Previous error: ${result.task.last_error}`);
          }
        } else {
          console.error(`Cannot retry task ${opts.task}: ${result.reason}`);
          return 1;
        }
      } catch (err) {
        console.error(`agent-daemon team retry: ${err.message}`);
        return 1;
      }
      return 0;
    }

    default:
      console.error(`agent-daemon team: unknown subcommand "${subcommand}". Use: create, status, list, list-templates, inbox, cleanup, delete, retry`);
      return 1;
  }
}

async function cmdSpawn(opts) {
  if (!opts.team) {
    console.error("agent-daemon spawn: --team is required");
    return 1;
  }
  if (!opts.role) {
    console.error("agent-daemon spawn: --role is required");
    return 1;
  }
  if (!opts.task) {
    console.error("agent-daemon spawn: --task is required");
    return 1;
  }
  {
    const { checkModel, checkName } = await import("./safe-spawn.mjs");
    try {
      checkName(opts.team, "--team");
      checkName(opts.role, "--role");
      if (opts.model) checkModel(opts.model);
    } catch (e) {
      console.error(`agent-daemon spawn: ${e.message}`);
      return 1;
    }
  }

  const { loadTeam, listTasks } = await import("./orchestration/team.mjs");
  const { spawnAgent, getActiveAgentCount } = await import("./orchestration/spawn.mjs");
  const { detectConflicts, formatConflicts } = await import("./orchestration/conflict-detect.mjs");

  let team;
  try {
    team = await loadTeam(opts.team);
  } catch (err) {
    console.error(`agent-daemon spawn: cannot load team ${opts.team}: ${err.message}`);
    return 1;
  }

  const roleDef = team.roles.find(r => r.name === opts.role);
  const leader = team.roles.find(r => r.is_leader);

  // WS-7c — File-conflict pre-detection. Compare the new task's file paths
  // against active tasks (pending / in_progress / retrying). TTY → prompt,
  // non-TTY → stderr warn and proceed.
  try {
    const existingTasks = await listTasks(opts.team);
    const activeTasks = existingTasks.filter(t =>
      ["pending", "in_progress", "retrying"].includes(t.status)
    );
    const newTaskShim = {
      id: `new:${opts.role}`,
      title: opts.task,
      description: opts.task,
      instructions: roleDef?.instructions || ""
    };
    const reports = detectConflicts([...activeTasks, newTaskShim]);
    const involvingNew = reports.filter(r => r.taskA === newTaskShim.id || r.taskB === newTaskShim.id);
    if (involvingNew.length > 0) {
      console.error("\n" + formatConflicts(involvingNew));
      if (process.stdout.isTTY) {
        // Hard prompt only on TTY. Default = abort.
        process.stderr.write("\nProceed anyway? (y/N): ");
        const answer = await new Promise(resolve => {
          process.stdin.once("data", buf => resolve(String(buf).trim().toLowerCase()));
        });
        if (answer !== "y" && answer !== "yes") {
          console.error("Aborted by user (file-conflict pre-detection).");
          return 1;
        }
      } else {
        console.error("(Non-TTY — proceeding with warning. Set ad team retry or re-task to fix.)");
      }
    }
  } catch (err) {
    // Best-effort — conflict detection failure must not block spawning
    if (opts.verbose) console.error(`[conflict-detect] skipped: ${err.message}`);
  }

  console.log(`Spawning agent: role=${opts.role} team=${opts.team}`);
  console.log(`  Task: ${opts.task}`);

  const result = await spawnAgent({
    teamId: opts.team,
    role: opts.role,
    task: opts.task,
    instructions: roleDef?.instructions,
    skills: roleDef?.skills,
    model: opts.model,
    account: opts.account,
    cwd: opts.cwd,
    worktree: true,
    leader: leader?.name || null,
    verbose: opts.verbose,
    engine: opts.engine
  });

  if (result.ok) {
    console.log(`\nAgent spawned successfully:`);
    console.log(`  Name: ${result.agentName}`);
    console.log(`  Branch: ${result.branch}`);
    console.log(`  Worktree: ${result.worktreePath}`);
    console.log(result.threadId ? `  Thread: ${result.threadId}${result.commit ? `\n  Commit: ${result.commit}` : ""}` : `  PID: ${result.pid}`);
  } else {
    console.error(`\nSpawn failed: ${result.error}`);
  }

  return result.ok ? 0 : 1;
}

/* ------------------------------------------------------------------ */
/* Dispatcher                                                          */
/* ------------------------------------------------------------------ */

async function main(argv) {
  // ad's CLI runs in the user's own terminal: git-tracked may use the git on their PATH there
  // (hooks and background jobs use a trusted git only, L7 D12b).
  // (Only a command typed in a terminal: never serve, watch or a scheduled job, which run in the background.)
  if (process.stdin.isTTY && process.stdout.isTTY && !["serve", "watch"].includes(argv[0]) && !process.env.AD_SCHEDULE_JOB) try {
    const [{ setGitFinder }, { resolveGit }] = await Promise.all([import("./git-tracked.mjs"), import("./safe-spawn.mjs")]);
    setGitFinder(() => {
      try {
        return resolveGit();
      } catch {
        return null;
      }
    });
  } catch {
    // the trusted git only
  }
  // Show help if no args or --help
  // Only before "--": after it everything is a positional (e.g. a scheduled
  // job's prompt that happens to be "-h").
  const flagsPart = argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv;
  // `ad auth --help` is the auth command's own help (P3.8a).
  if (argv.length === 0 || ((flagsPart.includes("--help") || flagsPart.includes("-h")) && !["auth", "state"].includes(flagsPart[0]))) {
    console.log(HELP);
    return 0;
  }
  if (flagsPart.includes("--version") || flagsPart.includes("-v")) {
    console.log(VERSION);
    return 0;
  }

  // Expand short aliases → full commands
  const ALIASES = {
    tc: ["team", "create"],
    ts: ["team", "status"],
    tl: ["team", "list"],
    tt: ["team", "list-templates"],
    ti: ["team", "inbox"],
    td: ["team", "delete"],
    tu: ["team", "cleanup"],
    tr: ["team", "retry"],
    sp: ["spawn"]
  };

  let expanded = argv;
  if (ALIASES[argv[0]]) {
    expanded = [...ALIASES[argv[0]], ...argv.slice(1)];
  }

  const [command, ...rest] = expanded;

  // The hand-off to the engine's own UI left the product in 3.0 (design C4): a tombstone says what replaced it.
  if (command === LEGACY.command) {
    const { tombstoneEngineUiCommand } = await import("./engine/attribution.mjs");
    const { engineHome } = await import("./engine/index.mjs");
    process.stderr.write(`${tombstoneEngineUiCommand({ settingsPath: engineHome.settingsPath() ?? "(see ad doctor)" })}\n`);
    return 2;
  }

  // ad state (P7.2): its own options (--project <dir> repeats, unlike the shared boolean).
  if (command === "state") return (await import("./portability/state-cli.mjs")).cmdState(rest, { appVersion: VERSION });

  // Parse remaining args generically (each command interprets what it needs)
  let parsed;
  try {
    parsed = parseArgs({
      // ad auth list --refresh=all (P4.6): its own flag, since --refresh alone takes no value.
      args: rest.map((a) => (command === "auth" && a === "--refresh=all" ? "--refresh-all" : a)),
      options: {
        transcript:   { type: "string" },
        "session-id": { type: "string" },
        cwd:          { type: "string" },
        "output-json":{ type: "boolean" },
        "dry-run":    { type: "boolean" },
        verbose:      { type: "boolean" },
        tokens:       { type: "boolean" },
        limit:        { type: "string" },
        model:        { type: "string" },
        account:      { type: "string" },
        label:        { type: "string" },
        owner:        { type: "string" },
        "base-url":   { type: "string" },
        preset:       { type: "string" },
        oauth:        { type: "boolean" },
        insecure:     { type: "boolean" },
        stdin:        { type: "boolean" },
        "no-test":    { type: "boolean" },
        "no-key":     { type: "boolean" },
        provider:     { type: "string" },
        effort:       { type: "string" },
        global:       { type: "boolean" },
        session:      { type: "boolean" },
        digest:       { type: "boolean" },
        wide:         { type: "boolean" },
        "refresh-all": { type: "boolean" },
        fallback:     { type: "boolean" },
        "no-fallback": { type: "boolean" },
        "show-emails": { type: "boolean" },
        "delete-conversations": { type: "boolean" },
        help:         { type: "boolean", short: "h" },
        template:     { type: "string" },
        task:         { type: "string" },
        team:         { type: "string" },
        role:         { type: "string" },
        agent:        { type: "string" },
        profile:      { type: "string" },
        plan:         { type: "boolean" },
        "skills-mode": { type: "string" },
        "fallback-to-llm": { type: "boolean" },
        force:        { type: "boolean" },
        undo:         { type: "boolean" },
        yes:          { type: "boolean" },
        "once-on-existing": { type: "boolean" },
        "list-candidates": { type: "boolean" },
        "export-traces": { type: "boolean" },
        json:         { type: "boolean" },
        refresh:      { type: "boolean" },
        "exclude-session": { type: "string" },
        "log-file":   { type: "string" },
        "log-dir":    { type: "string" },
        days:         { type: "string" },
        project:      { type: "boolean" },
        available:    { type: "boolean" },
        skill:        { type: "string" },
        "apply-merges": { type: "boolean" },
        "apply-stale":  { type: "boolean" },
        "all-projects": { type: "boolean" },
        out:          { type: "string" },
        open:         { type: "boolean" },
        sandbox:      { type: "string" },
        device:       { type: "boolean" },
        host:         { type: "string" },
        resume:       { type: "string" },
        llm:          { type: "string" },
        elevated:     { type: "boolean" },
        preview:      { type: "boolean" },
        last:         { type: "boolean" },
        engine:       { type: "string" },
        "max-iterations": { type: "string" },
        "max-minutes":    { type: "string" },
        "max-tokens":     { type: "string" },
        "accept-risk":    { type: "boolean" },
        port:             { type: "string" },
        edits:            { type: "boolean" },
        "allow-home-folder": { type: "boolean" },
        accept:           { type: "string" },
        "accept-all":     { type: "boolean" },
        import:       { type: "string" },
        global:           { type: "boolean" },
        share:            { type: "boolean" },
        reject:           { type: "string" },
        list:             { type: "boolean" },
        plain:            { type: "boolean" },
        proposals:        { type: "boolean" },
        "with-agent":     { type: "boolean" },
        to:               { type: "string" },
        from:             { type: "string" },
        bundled:          { type: "boolean" },
        file:             { type: "string" },
        origin:           { type: "string" },
        replace:          { type: "boolean" },
        remove:           { type: "boolean" },
        at:               { type: "string" },
        error:            { type: "string" },
        live:             { type: "boolean" }
      },
      allowPositionals: true,
      strict: false
    });
  } catch (err) {
    console.error(`agent-daemon: ${err.message}`);
    return 1;
  }

  // `--host ad` (set in the harness hooks.json; the old value is still read)
  // makes hooks/io.mjs adapt hook input/output to the engine. Default is Claude Code.
  if (parsed.values.host) process.env.AD_HOOK_HOST = parsed.values.host;
  const SANDBOX_MODES = ["read-only", "workspace-write", "danger-full-access"];
  if (parsed.values.sandbox !== undefined && !SANDBOX_MODES.includes(parsed.values.sandbox)) {
    console.error(`agent-daemon: --sandbox must be one of ${SANDBOX_MODES.join(", ")}`);
    return 1;
  }
  // Backend for ad's own LLM calls (digest fallback, GEPA) — see llm.mjs.
  if (parsed.values.llm) process.env.AD_LLM_BACKEND = parsed.values.llm;
  // Under the engine, CLAUDE_* vars are leftovers from an outer Claude Code
  // session (e.g. `ad chat` started from inside one) and name the wrong
  // project; hooks get cwd/session from their stdin payload instead.
  const claudeEnv = productValue(process.env.AD_HOOK_HOST) === "ad" ? {} : process.env;

  const opts = {
    transcript:  parsed.values.transcript    || claudeEnv.CLAUDE_TRANSCRIPT_PATH,
    sessionId:   parsed.values["session-id"] || claudeEnv.CLAUDE_SESSION_ID,
    cwd:         parsed.values.cwd           || claudeEnv.CLAUDE_PROJECT_DIR || process.cwd(),
    outputJson:  parsed.values["output-json"] || false,
    dryRun:      parsed.values["dry-run"]    || false,
    verbose:     parsed.values.verbose       || false,
    fallbackToLlm: parsed.values["fallback-to-llm"] || process.env.AGENT_DAEMON_FALLBACK_LLM === "1",
    force:       parsed.values.force          || false,
    onceOnExisting: parsed.values["once-on-existing"] || false,
    projectRoot: PROJECT_ROOT
  };

  switch (command) {
    case "session-start":  return (await import("./legacy-hook-cli.mjs")).legacySessionStart(opts);
    case "digest":         return runDigest(opts);
    case "digest-latest":  return cmdDigestLatest(opts);
    case "digest-sweep":   return cmdDigestSweep({ ...opts, excludeSession: parsed.values["exclude-session"] });
    case "service":        return cmdService(parsed.positionals?.[0], { ...opts, logDir: parsed.values["log-dir"] });
    case "evolve":         return cmdEvolve({
      ...opts,
      skillName:       parsed.positionals?.[0],
      listCandidates:  parsed.values["list-candidates"] || false,
      exportTraces:    parsed.values["export-traces"]   || false,
      json:            parsed.values.json               || false
    });
    case "checkpoint":     return cmdCheckpoint(opts);
    case "init":           return cmdInit({ ...opts, profile: parsed.values.profile, plan: parsed.values.plan, skillsMode: parsed.values["skills-mode"] });
    case "status":         return cmdStatus(opts);
    // L7b: the starter safety policy (on and off only in your own terminal).
    case "safety":         return (await import("./memory-ops.mjs")).memoryCli(["safety", ...(parsed.positionals ?? [])], { cwd: opts.cwd });
    // ad review --import <id> (P7.3): imported lessons and facts, under the same gate.
    case "review":         if (parsed.values.import) return (await import("./portability/state-cli.mjs")).cmdReviewImport(parsed.values.import, { acceptAll: Boolean(parsed.values["accept-all"]) });
                           return cmdReview({ ...opts, accept: parsed.values.accept, acceptAll: parsed.values["accept-all"] || false, global: parsed.values.global || false, yes: parsed.values.yes || false, reject: parsed.values.reject, list: parsed.values.list || false, plain: parsed.values.plain || false, proposals: parsed.values.proposals || false, withAgent: parsed.values["with-agent"] || false });
    case "watch":          return cmdWatch({ ...opts, logFile: parsed.values["log-file"] });
    case "query-retrieve": return cmdQueryRetrieve(opts);
    case "memory":
      // ad memory redact <table>:<id> (P7.2): one row's key-shaped spans, confirmed by typing.
      if (parsed.positionals?.[0] === "redact") {
        const { cmdMemoryRedact } = await import("./portability/state-cli.mjs");
        const { createInterface } = await import("node:readline/promises");
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        try {
          return await cmdMemoryRedact(parsed.positionals[1], { ask: (q) => rl.question(q) });
        } finally {
          rl.close();
        }
      }
      // The memory installer for other hosts (same code as npx agent-daemon-memory; P5.3).
      if (["install", "setup", "doctor", "accept", "repair", "status", "uninstall"].includes(parsed.positionals?.[0])) {
        const sub = parsed.positionals[0];
        return runMemoryCli([sub, ...rest.slice(rest.indexOf(sub) + 1)]);
      }
      return cmdMemory(parsed.positionals?.[0], {
      ...opts,
      applyMerges: parsed.values["apply-merges"] || false,
      applyStale: parsed.values["apply-stale"] || false,
      allProjects: parsed.values["all-projects"] || false,
      json: parsed.values.json || false,
      days: parsed.values.days,
      share: parsed.values.share || false,
      list: parsed.values.list || false,
      // ad memory assign <ref> --project <folder>: --project is a flag elsewhere, so its folder is the next word.
      projectDir: typeof parsed.values.project === "string" ? parsed.values.project : parsed.values.project ? parsed.positionals?.[2] : undefined,
      rest: parsed.positionals?.slice(1) ?? []
    });
    case "route":          return cmdRoute(parsed.positionals?.[0], { ...opts, days: parsed.values.days, json: parsed.values.json });
    case "skill":          return cmdSkill(parsed.positionals?.[0], {
      ...opts,
      spec: parsed.positionals?.[1],
      project: parsed.values.project || false,
      available: parsed.values.available || false,
      skill: parsed.values.skill,
      json: parsed.values.json,
      to: parsed.values.to,
      from: parsed.values.from,
      bundled: parsed.values.bundled || false,
      file: parsed.values.file,
      origin: parsed.values.origin,
      yes: parsed.values.yes || false,
      host: parsed.values.host,
      replace: parsed.values.replace || false,
      remove: parsed.values.remove || false,
      dryRun: parsed.values["dry-run"] || false
    });
    case "doctor":         return cmdDoctor({ ...opts, tokens: parsed.values.tokens, limit: parsed.values.limit, model: parsed.values.model });
    case "about": {
      const { cmdAbout } = await import("./harness/about.mjs");
      return cmdAbout();
    }
    case "viewer":         return cmdViewer({ ...opts, out: parsed.values.out, open: parsed.values.open || false });
    case "fallback": {
      // P4.4: the fallback order and its rules (changes refuse in the agent's shell).
      const { cmdFallback } = await import("./routing/cli.mjs");
      return cmdFallback(parsed.positionals[0], parsed.positionals.slice(1), {
        model: parsed.values.model,
        effort: parsed.values.effort,
        at: parsed.values.at,
        error: parsed.values.error,
        from: parsed.values.from,
        live: Boolean(parsed.values.live),
        json: Boolean(parsed.values.json),
        yes: Boolean(parsed.values.yes),
        help: Boolean(parsed.values.help),
        clientVersion: VERSION
      });
    }
    case "auth": {
      // P3.2: fix interrupted sign-ins and keys without an account.
      // `ad auth repair -h` is help, never a repair (P3.8a).
      if (parsed.positionals[0] === "repair" && !parsed.values.help) return (await import("./harness/auth-repair.mjs")).cmdAuthRepair({ yes: parsed.values.yes || false });
      const { cmdAuth } = await import("./harness/auth.mjs");
      return cmdAuth(parsed.positionals[0], parsed.positionals.slice(1), {
        model: parsed.values.model,
        device: parsed.values.device || false,
        force: parsed.values.force || false,
        label: parsed.values.label,
        owner: parsed.values.owner,
        baseUrl: parsed.values["base-url"],
        oauth: Boolean(parsed.values.oauth),
        insecure: Boolean(parsed.values.insecure),
        noTest: Boolean(parsed.values["no-test"]),
        noKey: Boolean(parsed.values["no-key"]),
        provider: parsed.values.provider,
        effort: parsed.values.effort,
        // use: one scope (the default is global)
        scope: ["global", "project", "session", "digest"].filter((s) => parsed.values[s]).length > 1 ? "conflict" : parsed.values.project ? "project" : parsed.values.session ? "session" : parsed.values.digest ? "digest" : "global",
        wide: Boolean(parsed.values.wide),
        json: Boolean(parsed.values.json),
        refresh: Boolean(parsed.values.refresh || parsed.values["refresh-all"]),
        refreshAll: Boolean(parsed.values["refresh-all"]),
        yes: Boolean(parsed.values.yes),
        help: Boolean(parsed.values.help),
        width: process.stdout.columns ?? 80,
        // A key typed as a flag (--key …) is refused, never echoed (P3.5).
        rawValues: parsed.values,
        clientVersion: VERSION
      });
    }
    case "web": {
      const { cmdWeb } = await import("./harness/web.mjs");
      return cmdWeb({ cwd: parsed.values.cwd || process.cwd(), port: parsed.values.port ? Number(parsed.values.port) : 0, clientVersion: VERSION });
    }
    case "acp": {
      const { serveAcp } = await import("./harness/acp.mjs");
      return serveAcp({ clientVersion: VERSION });
    }
    case "agy": {
      const { cmdAgy } = await import("./harness/agy.mjs");
      return cmdAgy(parsed.positionals.join(" "), {
        cwd: parsed.values.cwd || process.cwd(),
        model: parsed.values.model,
        edits: parsed.values.edits || false,
        acceptRisk: parsed.values["accept-risk"] || false
      });
    }
    case "schedule": {
      const { cmdSchedule } = await import("./harness/schedule.mjs");
      return cmdSchedule(parsed.positionals[0], parsed.positionals.slice(1), { cwd: parsed.values.cwd || process.cwd(), allowHomeFolder: Boolean(parsed.values["allow-home-folder"]), fallback: parsed.values.fallback ? true : parsed.values["no-fallback"] ? false : undefined });
    }
    case "tools": {
      const { cmdTools } = await import("./harness/tools.mjs");
      return cmdTools(parsed.positionals[0], parsed.positionals[1], { force: parsed.values.force || false, clientVersion: VERSION });
    }
    case "loop": {
      const { cmdLoop } = await import("./harness/loop.mjs");
      const num = (k) => (parsed.values[k] === undefined ? undefined : Number(parsed.values[k]));
      return cmdLoop(parsed.positionals.join(" "), {
        cwd: parsed.values.cwd || process.cwd(),
        model: parsed.values.model,
        account: parsed.values.account,
        effort: parsed.values.effort,
        resume: parsed.values.resume,
        limits: { maxIterations: num("max-iterations"), maxMinutes: num("max-minutes"), maxTokens: num("max-tokens") },
        fallback: Boolean(parsed.values.fallback),
        allowHomeFolder: Boolean(parsed.values["allow-home-folder"]),
        clientVersion: VERSION
      });
    }
    case "sandbox": {
      const { cmdSandbox } = await import("./harness/sandbox.mjs");
      return cmdSandbox(parsed.positionals[0], {
        elevated: parsed.values.elevated || false,
        force: parsed.values.force || false,
        yes: Boolean(parsed.values.yes),
        cwd: parsed.values.cwd || process.cwd(),
        clientVersion: VERSION
      });
    }
    case "migrate": {
      const { cmdMigrate } = await import("./harness/migrate.mjs");
      return cmdMigrate({ undo: Boolean(parsed.values.undo) });
    }
    case "tui": {
      if (!parsed.values.preview) {
        // The one-time check of older memory notes (never from a hook).
        const ops = await import("./memory-ops.mjs");
        await ops.safetyScanOnce();
        await ops.maintenanceRun();
        const { cmdTui } = await import("./tui/main.mjs");
        return cmdTui({
          cwd: parsed.values.cwd || process.cwd(),
          model: parsed.values.model,
          account: parsed.values.account,
          sandbox: parsed.values.sandbox,
          resume: parsed.values.resume,
          last: parsed.values.last,
          allowHomeFolder: Boolean(parsed.values["allow-home-folder"]),
          clientVersion: VERSION
        });
      }
      const { cmdTuiPreview } = await import("./tui/preview.mjs");
      return cmdTuiPreview({
        cwd: parsed.values.cwd || process.cwd(),
        model: parsed.values.model,
        sandbox: parsed.values.sandbox,
        clientVersion: VERSION
      });
    }
    case "chat": {
      const { chatHintOnce } = await import("./tui/flip.mjs");
      const hint = chatHintOnce();
      if (hint) process.stderr.write(`${hint}\n`);
      const { cmdChat } = await import("./harness/chat.mjs");
      return cmdChat({
        cwd: parsed.values.cwd || process.cwd(),
        model: parsed.values.model,
        account: parsed.values.account,
        sandbox: parsed.values.sandbox,
        resume: parsed.values.resume,
        allowHomeFolder: Boolean(parsed.values["allow-home-folder"]),
        clientVersion: VERSION
      });
    }
    case "sessions": {
      const { cmdSessions } = await import("./sessions/show.mjs");
      return cmdSessions(parsed.positionals?.[0], { id: parsed.positionals?.[1], last: Boolean(parsed.values.last), json: Boolean(parsed.values.json) });
    }
    case "run": {
      const { cmdRun } = await import("./harness/run.mjs");
      return cmdRun(parsed.positionals.join(" "), {
        // Not opts.cwd: that falls back to CLAUDE_PROJECT_DIR, and the
        // workspace-write sandbox must be rooted where the user actually is.
        cwd: parsed.values.cwd || process.cwd(),
        model: parsed.values.model,
        account: parsed.values.account,
        effort: parsed.values.effort,
        sandbox: parsed.values.sandbox,
        json: parsed.values.json || false,
        fallback: Boolean(parsed.values.fallback),
        allowHomeFolder: Boolean(parsed.values["allow-home-folder"]),
        clientVersion: VERSION
      });
    }
    case "team":           return cmdTeam(parsed.positionals?.[0], { ...opts, template: parsed.values.template, task: parsed.values.task, team: parsed.values.team, agent: parsed.values.agent, model: parsed.values.model, args: parsed.positionals.slice(1) });
    case "spawn":          return cmdSpawn({ ...opts, team: parsed.values.team, role: parsed.values.role, task: parsed.values.task, model: parsed.values.model, account: parsed.values.account, engine: parsed.values.engine });
    case "hook":           return cmdHook(parsed.positionals?.[0]);
    default:
      console.error(`agent-daemon: unknown command "${command}"`);
      console.error(HELP);
      return 2;
  }
}

async function cmdEvolve(opts) {
  // Mode 1: --list-candidates — emit skills needing evolution. No LLM, no auth needed.
  // Used by the gepa-evolve-inline skill to pick a target.
  if (opts.listCandidates) {
    const { withStore } = await import("./memory-api.mjs");
    const candidates = await withStore((mem) => mem.skills.needingEvolution({ minFailures: 3, dayWindow: 30 }), []);
    if (opts.json) {
      console.log(JSON.stringify({ candidates }, null, 2));
    } else {
      if (candidates.length === 0) {
        console.log("agent-daemon evolve: no candidates (no skills with ≥3 failures in the last 30 days)");
      } else {
        console.log(`agent-daemon evolve: ${candidates.length} candidate(s) needing evolution:`);
        for (const c of candidates) {
          console.log(`  - ${c.skill_name}  (${c.failure_count} failure(s) in 30d)`);
        }
        console.log("\nTo evolve one inline (no API key needed), say in any Claude Code session:");
        console.log("  evolve skill <name>");
      }
    }
    return 0;
  }

  // Mode 2: --export-traces — write JSONL of executions for one skill.
  // The active Claude session reads this and does reflection inline.
  if (opts.exportTraces) {
    if (!opts.skillName) {
      console.error("agent-daemon evolve --export-traces: requires a skill name. Usage: agent-daemon evolve <skill-name> --export-traces");
      return 1;
    }
    const { exportSkillTraces } = await import("./digest/gepa/export-traces.mjs");
    const result = await exportSkillTraces({
      skillName: opts.skillName,
      cwd: opts.cwd,
      total: 50,
      verbose: true
    });
    if (!result.ok) {
      console.error(`agent-daemon evolve --export-traces: ${result.error}`);
      return 1;
    }
    if (opts.json) {
      console.log(JSON.stringify({ ok: true, path: result.path, count: result.count }));
    } else {
      console.log(`agent-daemon evolve: exported ${result.count} traces → ${result.path}`);
      console.log("\nNow in any Claude Code session, say 'evolve skill <name>' and the");
      console.log("`gepa-evolve-inline` skill will read these traces and propose changes.");
    }
    return 0;
  }

  // Mode 3 (default): run the full GEPA pipeline (requires headless claude auth or ANTHROPIC_API_KEY).
  if (!opts.skillName) {
    console.error("agent-daemon evolve: requires a skill name. Usage: agent-daemon evolve <skill-name>");
    console.error("  --list-candidates    show which skills need evolution (no auth needed)");
    console.error("  --export-traces      export skill traces for inline evolution (no auth needed)");
    return 1;
  }
  // Evolve the copy hosts load (the project's .claude/skills, else ~/.claude/skills,
  // else the bundled source): the proposal's checksum is that file's, so ad review
  // applies it there (P5.7).
  const skillsSrc = path.join(opts.projectRoot, "skills");
  const bundledDir = await resolveSkillSource(skillsSrc, opts.skillName);
  const { loadedCopy } = await import("./skills/library.mjs");
  const { isSkillName } = await import("./skills/proposal.mjs");
  if (!isSkillName(opts.skillName)) {
    console.error(`agent-daemon evolve: "${opts.skillName}" isn't a skill name (kebab-case)`);
    return 1;
  }
  const loaded = loadedCopy(opts.skillName, { cwd: opts.cwd, bundled: new Map(bundledDir ? [[opts.skillName, bundledDir]] : []) });
  if (!loaded) {
    console.error(`agent-daemon evolve: no such skill "${opts.skillName}" (not installed, not under ${skillsSrc})`);
    return 1;
  }
  const skillPath = path.join(loaded.dir, "SKILL.md");

  const result = await evolveSkill({
    skillPath,
    skillName: opts.skillName,
    dryRun: opts.dryRun,
    verbose: opts.verbose,
    proposedDir: path.join((await import("./memory-api.mjs")).memory().projects.dataDir(opts.cwd), "proposed")
  });

  // Auth-fallback messaging: if GEPA failed because of missing auth, surface
  // the no-API path so the user isn't stuck.
  if (result.status === "error" && /auth|api[-_ ]?key|anthropic|claude.*not.*logged|spawn.*EOF|ENOENT/i.test(result.reason || "")) {
    console.error(`\nagent-daemon evolve: GEPA stage failed — likely missing auth.`);
    console.error(`  ${result.reason}`);
    console.error(`\nOptions:`);
    console.error(`  1. Run \`claude auth login\` (preferred — uses Claude Code's existing OAuth)`);
    console.error(`  2. Set ANTHROPIC_API_KEY environment variable`);
    console.error(`  3. **No-API path** — in your active Claude Code session, say:`);
    console.error(`        "evolve skill ${opts.skillName}"`);
    console.error(`     The \`gepa-evolve-inline\` skill will export traces and reflect inline.`);
    return 0;  // not a hard error — guidance given
  }

  console.error(`\nagent-daemon evolve: ${result.status} — ${result.reason}`);
  console.error(`  cost: $${result.totalCostUsd.toFixed(4)}`);
  if (result.proposalPath) {
    console.error(`  proposal: ${result.proposalPath}`);
    console.error(`  review with: agent-daemon review`);
  }
  return result.status === "error" ? 1 : 0;
}

async function cmdHook(name) {
  switch (name) {
    case "bash-pre":            return (await import("./hooks/bash-pre.mjs")).bashPre();
    case "bash-post":           return (await import("./hooks/bash-post.mjs")).bashPost();
    case "edit-post":           return (await import("./hooks/edit-post.mjs")).editPost();
    case "mcp-pre":             return (await import("./hooks/mcp-audit.mjs")).mcpAudit();
    // An older install's capture entry: the memory package's prompt.submit captures (its own
    // dedup keeps a prompt once); its recall output is dropped, the query-retrieve entry sends it.
    case "user-prompt-extract":     return (await import("./legacy-hook-cli.mjs")).legacyPromptCapture();
    case "capability-route-advice": return (await import("./hooks/capability-route-advice.mjs")).capabilityRouteAdvice();
    case "skill-use":               return (await import("./hooks/skill-use.mjs")).skillUse();
    case "session-end-digest":      return (await import("./hooks/session-end-digest.mjs")).sessionEndDigest();
    default:
      console.error(`agent-daemon hook: unknown handler "${name}". Known: bash-pre, bash-post, edit-post, mcp-pre, user-prompt-extract, capability-route-advice, skill-use, session-end-digest`);
      return 2;
  }
}

main(process.argv.slice(2)).then(code => process.exit(code || 0)).catch(err => {
  console.error(`agent-daemon: fatal: ${err.stack || err.message}`);
  process.exit(1);
});
