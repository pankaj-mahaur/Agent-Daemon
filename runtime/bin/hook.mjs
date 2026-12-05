#!/usr/bin/env node
// The hook dispatcher (plan L2): one entry for every host and event, run in
// exec form so no shell sits in front of it:
//
//   node <root>/runtime/bin/hook.mjs <event> [--host claude|codex|ad] [--plugin] [--memory-only]
//
// Events (hooks/routes.mjs maps host events to them): tool.before,
// tool.after, prompt.submit, session.start, session.end, stop, subagent.stop, compact.before,
// skill.use, bash.guard, mcp.audit. Each loads only what it needs (dynamic
// imports): the tool.before path reads the rules snapshot and the matcher,
// never the memory store or the full CLI, to stay near node's own start-up.
//
// --plugin: run as the agent-daemon-memory plugin's hook. Memory only (no
// routing advice, no digest), and a step passes through when ad's own entry
// in Claude Code's settings runs it, so nothing is captured or injected twice.
//
// --memory-only: memory steps only, the same as --plugin without its pass-through
// rule. The memory product's stable launcher (memory/launch/run.mjs) passes it: its
// copy has no repo root, no full CLI for a digest, no routing map.
//
// Memory hooks always exit 0 with valid JSON; a failure never blocks the
// session. tool.before answers ask when it can't check a call that a rule
// may cover. The dispatcher never migrates the store; jobs that need it run
// detached (session-start drains in its own budget, as before).

// Loaded when needed (no static import): a module that fails to load reaches tool.before's
// last resort, which decides while rules are active (L7 D10), instead of failing the start.
const io = () => import("../src/hooks/io.mjs");

const args = process.argv.slice(2);
const event = args[0] ?? "";
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] ?? null : null;
};
const hostFlag = flag("--host");
const plugin = args.includes("--plugin");
const memoryOnly = plugin || args.includes("--memory-only");
// hooks/io.mjs adapts input and output to Codex-protocol hosts by this variable.
if (hostFlag) process.env.AD_HOOK_HOST = hostFlag;
// A hook never migrates the memory store (memory/sqlite.mjs open, memory/no-migrate.mjs);
// jobs it starts detached run without these (hooks/detached.mjs jobEnv).
process.env.AD_HOOK_NO_MIGRATE = "1";
process.env.AD_HOOK_EVENT = event.slice(0, 40);

// G1.2: Cursor, Copilot, Gemini and Devin Local (hooks/host-adapters.mjs). Their payload is
// mapped onto Claude Code's shape before any handler reads stdin, and everything the
// handlers print is mapped back to the host's own answer at exit. Loaded only for them.
let adapted = null;
if (hostFlag === "cursor" || hostFlag === "copilot" || hostFlag === "gemini" || hostFlag === "devin") {
  try {
    const A = await import("../src/hooks/host-adapters.mjs");
    const { Readable } = await import("node:stream");
    const chunks = [];
    for await (const c of process.stdin) chunks.push(typeof c === "string" ? Buffer.from(c) : c);
    const rawText = Buffer.concat(chunks).toString("utf8");
    let payload = null;
    try {
      payload = JSON.parse(rawText);
    } catch {
      payload = null;
    }
    // An unreadable payload goes through as it came: the handlers' own fail-open paths take it.
    const text = payload && typeof payload === "object" ? JSON.stringify(A.toCanonical(hostFlag, payload, event)) : rawText;
    Object.defineProperty(process, "stdin", { value: Readable.from([Buffer.from(text)]), configurable: true });
    const out = [];
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk, enc, cb) => {
      out.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      const fn = typeof enc === "function" ? enc : cb;
      if (fn) queueMicrotask(fn);
      return true;
    };
    adapted = { flush: (cb) => write(JSON.stringify(A.fromCanonical(hostFlag, event, out.join(""))), cb) };
  } catch {
    adapted = null;
  }
}

const log = async (message) => {
  try {
    (await import("../src/hooks/hook-log.mjs")).hookLog(event, message);
  } catch {
    // the log is best-effort
  }
};

const print = (obj) => process.stdout.write(JSON.stringify(obj ?? {}));
const context = (hostEvent, text) => (text ? { hookSpecificOutput: { hookEventName: hostEvent, additionalContext: text } } : {});
const quietly = async (fn) => {
  try {
    return await fn();
  } catch {
    return null;
  }
};

// The plugin's copy of a step passes through when ad's own entry runs it (ad init).
async function pluginSkips(step, host) {
  if (!plugin || host !== "claude") return false;
  const { adStepInClaudeSettings } = await import("../src/hooks/routes.mjs");
  return adStepInClaudeSettings(step);
}

/** The project folder: Claude Code's CLAUDE_PROJECT_DIR (only there: elsewhere it is an outer session's), else the payload's cwd. */
const projectDir = (input, host) => (host === "claude" ? process.env.CLAUDE_PROJECT_DIR : null) || input?.cwd || null;

// tool.before (L7 D5, D10; fail-open since 28 Nov 2026): the whole payload. When the check
// itself breaks — an unreadable payload, rules that can't be read or trusted while
// guards.active exists, an internal error — the call runs: the failure goes to the hook
// log (doctor counts it) and, while rules are active, the user gets a notice that the call
// ran unchecked. Only a check that ran and matched (a rule, self-protection) asks or stops.
async function toolBeforeMain() {
  const { readStdinWhole } = await io();
  const { input, raw, why } = await readStdinWhole();
  const { hostOf } = await import("../src/hooks/host-capabilities.mjs");
  const host = input ? hostOf(input, { flag: hostFlag }) : hostOf(/"turn_id"\s*:/.test(raw) ? { turn_id: "?" } : {}, { flag: hostFlag });
  const tb = await import("../src/hooks/tool-before.mjs");
  const failed = async (reason, payload) => {
    const { loadGuards, readActive } = await import("../src/hooks/guards.mjs");
    const g = loadGuards();
    const active = readActive();
    // Only a current snapshot the sentinel vouches for decides "no active rules" (fewer rules
    // or another store defers to the sentinel, as toolBefore's backstop does).
    return tb.failOpen(payload, { host, snapshot: tb.failSnapshot(g, active), rulesExist: Boolean(active), why: reason });
  };
  let out = null;
  let warning = null;
  let checkFail = null;
  if (!input) {
    await log(`couldn't read a call (it ran unchecked): ${why}`);
    out = await failed("couldn't read this call");
  } else {
    let selfProtect = null;
    try {
      // Self-protection first, loaded only when the text needs it (D12 fast path).
      selfProtect = tb.selfProtectTriggered(input) ? (await import("../src/hooks/self-protect.mjs")).selfProtect(input, { host }) : null;
      out = tb.toolBefore(input, { host, onWarning: (w) => (warning = w), onCheckFail: (w) => (checkFail = w), selfProtect });
      // A `tmux new -s <name>` that runs without an ask: recorded before it runs, so keys sent
      // to that session later aren't asked about (D12b). Not recorded → they ask.
      if (!out && /\btmux\b/.test(tb.callText(input))) {
        try {
          (await import("../src/hooks/self-protect.mjs")).recordTmuxSessions(input, { host });
        } catch (err) {
          await log(`couldn't record a tmux session: ${err?.message ?? err}`);
        }
      }
    } catch (err) {
      await log(`couldn't check a call against the rules (it ran unchecked): ${err?.message ?? err}`);
      out = await failed("couldn't check this call against your rules", input);
      // Self-protection ran and decided before the rules failed: its decision stands.
      if (selfProtect) out = tb.selfProtectDecision(selfProtect, input, host);
    }
  }
  if (checkFail) await log(`couldn't check a call (it ran unchecked): ${checkFail}`);
  if (warning) await log(warning);
  if (out) print(out);
  return 0;
}

// ad's tool.before entry has a 5 s limit and fails open: a check still running near it is
// about to be stopped by the host and the call to run unchecked. Logged first (unref'd: it
// never keeps a finished hook alive), so doctor can count it.
const CHECK_SLOW_MS = 4500;

async function main() {
  if (event === "tool.before") {
    setTimeout(() => void log(`timed out: the rules check was still running after ${CHECK_SLOW_MS / 1000} s; at its time limit the call runs unchecked`), CHECK_SLOW_MS).unref();
    try {
      return await toolBeforeMain();
    } catch (err) {
      // Even the failure path broke: the call runs (fail-open), logged for doctor.
      await log(`tool.before failed (it ran unchecked): ${err?.message ?? err}`);
      print({});
      return 0;
    }
  }
  const input = await (await io()).readStdinJson();
  const { hostOf } = await import("../src/hooks/host-capabilities.mjs");
  const host = hostOf(input, { flag: hostFlag });

  switch (event) {
    case "tool.after": {
      const name = String(input?.tool_name ?? "");
      // CronCreate and ScheduleWakeup prompts come back later as if typed: remember them.
      if (name === "CronCreate" || name === "ScheduleWakeup") {
        if (!(await pluginSkips("scheduled-hashes", host))) {
          const { recordScheduled } = await import("../src/hooks/prompt-source.mjs");
          recordScheduled(input?.tool_input?.prompt, { session: input?.session_id ?? null, kind: "scheduled" });
        }
      } else if (!memoryOnly && name === "Bash") {
        return (await import("../src/hooks/bash-post.mjs")).bashPost(input) ?? 0;
      } else if (!memoryOnly && /^(?:Edit|Write|MultiEdit|apply_patch)$/.test(name)) {
        return (await import("../src/hooks/edit-post.mjs")).editPost(input) ?? 0;
      }
      print({});
      return 0;
    }
    case "subagent.stop": {
      if (!(await pluginSkips("subagent-hashes", host))) {
        const { recordScheduled } = await import("../src/hooks/prompt-source.mjs");
        recordScheduled(input?.last_assistant_message, { session: input?.session_id ?? null, kind: "subagent" });
      }
      print({});
      return 0;
    }
    case "prompt.submit": {
      const { promptSource } = await import("../src/hooks/prompt-source.mjs");
      const source = promptSource(input, { host });
      // A typed remember (L3, D21): saved once, pending, with a receipt. The plugin's
      // copy never passes it through; ad's own Claude Code entries leave it to the
      // plugin (the command is the plugin's); on Codex the entry that captures saves it.
      const { bareRememberIsOurs, looksBare, rememberText } = await import("../src/hooks/remember.mjs");
      let remember = rememberText(input?.prompt, host);
      // The short /remember, when it can only be the plugin's command.
      if (remember === null && host === "claude" && looksBare(input?.prompt) && bareRememberIsOurs({ cwd: projectDir(input, host) || undefined })) remember = rememberText(input.prompt, host, { bare: true });
      // A typed forget or restore (L5): the same forms and the same owner as remember.
      const { memoryVerb, bareVerb } = await import("../src/hooks/remember.mjs");
      let verbCmd = remember === null ? memoryVerb(input?.prompt, host) : null;
      if (remember === null && !verbCmd && host === "claude" && bareVerb(input?.prompt) && bareRememberIsOurs({ cwd: projectDir(input, host) || undefined, name: bareVerb(input.prompt) })) verbCmd = memoryVerb(input.prompt, host, { bare: true });
      // A typed recall (plan L6): answered here like remember and forget, by the same owner.
      const RC = await import("../src/memory/recall-command.mjs");
      let recallCmd = remember === null && !verbCmd ? RC.recallTopic(input?.prompt, host) : null;
      if (recallCmd === null && remember === null && !verbCmd && host === "claude" && RC.looksBareRecall(input?.prompt) && bareRememberIsOurs({ cwd: projectDir(input, host) || undefined, name: "recall" })) recallCmd = RC.recallTopic(input.prompt, host, { bare: true });
      const { contextHost } = await import("../src/hooks/host-capabilities.mjs");
      const recallHost = contextHost(input, { flag: hostFlag, plugin });
      let receipt = null;
      if (recallCmd !== null && (plugin || host !== "claude")) {
        receipt = await quietly(async () => {
          if (recallHost === "unknown") return null;
          const { hookProjectKeys } = await import("../src/memory/scope.mjs");
          const { db } = await import("../src/memory/episodic.mjs");
          const { ownVersion } = await import("../src/memory/own-version.mjs");
          const handle = await db();
          if (!handle) return null;
          const keys = await hookProjectKeys(String(projectDir(input, host) || process.cwd())).catch(() => []);
          const a = await RC.answerRecall(handle, { keys, topic: recallCmd, sessionId: input?.session_id ?? null, host, version: ownVersion(), plugin });
          return { systemMessage: a.systemMessage ?? undefined, context: a.context };
        });
      }
      if (verbCmd && (plugin || host !== "claude")) {
        receipt = await quietly(async () => {
          const { ownVersion } = await import("../src/memory/own-version.mjs");
          const r = await (await import("../src/hooks/memory-command.mjs")).runMemoryVerb({ ...verbCmd, input, source, host, cwd: String(input?.cwd || projectDir(input, host) || process.cwd()), version: ownVersion() });
          return r?.receipt ?? null;
        });
      }
      if (remember !== null && (plugin || host !== "claude")) {
        const R = await import("../src/hooks/remember.mjs");
        const { ownVersion } = await import("../src/memory/own-version.mjs");
        // The extractor goes to an older ad's entry, which would capture the prompt too: one capture, its.
        if (plugin && (await pluginSkips("user-prompt-extract", host)) && !(await R.adEntriesKnowRemember())) receipt = R.rememberReceipt({ text: remember, saved: false, why: R.OLDER_AD, version: ownVersion(), host });
        else receipt = (await R.captureRemember({ text: remember, input, source, host, cwd: String(input?.cwd || projectDir(input, host) || process.cwd()), version: ownVersion() })).receipt;
      }
      if (!(await pluginSkips("user-prompt-extract", host))) {
        // L5: what the user's prompt teaches goes through the capture library (screen,
        // L4a's extractor, dedupe, the store or the journal); the older extractor keeps only
        // the previous assistant turn's notes (no double capture).
        if (remember === null && !verbCmd && recallCmd === null && !receipt) {
          receipt = await quietly(async () => {
            const { capturePrompt, captureReceipt } = await import("../src/memory/capture-prompt.mjs");
            const r = await capturePrompt(input, { source, host, cwd: String(input?.cwd || projectDir(input, host) || process.cwd()) });
            if (!["pending", "provisional", "journal", "quarantined", "said-again", "repeat", "refused-secret", "deleted-before"].includes(r.status)) return null;
            const { PRODUCT, pinnedCommand } = await import("../src/product.mjs");
            const { ownVersion } = await import("../src/memory/own-version.mjs");
            const v = ownVersion();
            const line = captureReceipt({ ...r, review: v ? pinnedCommand("review", v) : `npx -y ${PRODUCT.package} review`, terminalRemember: v ? pinnedCommand("remember", v) : `npx -y ${PRODUCT.package} remember`, product: PRODUCT.displayName, forget: plugin ? `/${PRODUCT.plugin}:forget` : `${v ? pinnedCommand("forget", v) : `npx -y ${PRODUCT.package} forget`}`, remember: `/${PRODUCT.plugin}:remember` });
            return line ? { systemMessage: line, context: null } : null;
          });
        }
        const { userPromptExtract } = await import("../src/hooks/user-prompt-extract.mjs");
        // A remember's words were saved above: the extractor doesn't see them (no double capture).
        await userPromptExtract(remember !== null || verbCmd || recallCmd !== null ? { ...input, prompt: "" } : input, { source, print: false, userHandled: true });
        // The agent's hides and forget requests, once, on the next typed Claude Code prompt.
        if (host === "claude" && source?.typed) {
          const notice = await quietly(async () => {
            const { ownVersion } = await import("../src/memory/own-version.mjs");
            return (await import("../src/hooks/memory-command.mjs")).agentActionsNotice({ cwd: String(input?.cwd || projectDir(input, host) || process.cwd()), version: ownVersion() });
          });
          if (notice) receipt = { systemMessage: receipt?.systemMessage ? `${receipt.systemMessage}\n${notice}` : notice, context: receipt?.context ?? null };
        }
      }
      const parts = receipt?.context ? [receipt.context] : [];
      if (!memoryOnly) parts.push(await quietly(async () => (await import("../src/hooks/capability-route-advice.mjs")).routeAdviceContext(input)));
      // Prompt-time recall (plan L6): only into a host that honours it, named by a positive
      // signal; a typed recall already answered.
      if (recallHost !== "unknown" && recallCmd === null && !(await pluginSkips("query-retrieve", host))) {
        parts.push(await quietly(async () => (await import("../src/query-retrieve.mjs")).queryRetrieveContext(input, { cwd: projectDir(input, host) || undefined })));
      }
      print({ ...(receipt?.systemMessage ? { systemMessage: receipt.systemMessage } : {}), ...context("UserPromptSubmit", parts.filter(Boolean).join("\n\n")) });
      return 0;
    }
    case "session.start": {
      // The plugin, before any skip (L3, D19): the env-file marker, its dists entry, the setup line.
      let pluginNote = null;
      if (plugin && host === "claude") {
        pluginNote = await quietly(async () => {
          const os = await import("node:os");
          const { adRoot } = await import("../src/ad-root.mjs");
          const { ownVersion } = await import("../src/memory/own-version.mjs");
          const { pluginSessionStart } = await import("../src/hooks/plugin-session.mjs");
          return pluginSessionStart({ input, home: os.homedir(), root: adRoot(), version: ownVersion() });
        });
      }
      if (await pluginSkips("session-start", host)) {
        print(pluginNote ? { systemMessage: pluginNote } : {});
        return 0;
      }
      // L7 (D3): the rules snapshot's refresh, detached through the launcher, while rules may exist.
      await quietly(async () => (await import("../src/hooks/guards-refresh-start.mjs")).startGuardsRefresh());
      const path = await import("node:path");
      const { fileURLToPath } = await import("node:url");
      const { runSessionStart } = await import("../src/session-start.mjs");
      const cwd = String(input?.cwd || projectDir(input, host) || process.cwd());
      // The plugin has no repo root (ad's skills and constitution aren't in it).
      const projectRoot = memoryOnly ? undefined : process.env.AGENT_DAEMON_HOME ? path.resolve(process.env.AGENT_DAEMON_HOME) : path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
      // Codex (L3, D22): the marker setup put in config.toml is gone → say how to put it back.
      let systemMessage;
      if (hostFlag === "codex") {
        systemMessage = await quietly(async () => {
          const { adRoot } = await import("../src/ad-root.mjs");
          const gone = (await import("../src/memory/codex-marker.mjs")).codexMarkerMissing(adRoot());
          if (!gone) return undefined;
          const { PRODUCT, pinnedCommand } = await import("../src/product.mjs");
          const cmd = gone.version ? pinnedCommand("setup --host codex", gone.version) : `npx -y ${PRODUCT.package} setup --host codex`;
          return `${PRODUCT.displayName}: AD_TOOL_SHELL is gone from ${gone.file}, so Codex's agent shell isn't marked any more. Run ${cmd} in your own terminal.`;
        });
      }
      // L5: new learnings from the user's prompts wait for review (daily, then weekly). Only a
      // Claude Code session someone attends: a headless run, ad's worker or a child session
      // would use up the day's reminder unseen.
      const attended = host === "claude" && process.env.CLAUDE_CODE_ENTRYPOINT !== "sdk-cli" && process.env.CLAUDE_CODE_SESSION_ATTENDED !== "0" && process.env.AD_WORKER !== "1" && !process.env.CLAUDE_CODE_CHILD_SESSION;
      const reminder = !attended ? null : await quietly(async () => {
        const ep = await import("../src/memory/episodic.mjs");
        const store = await ep.db();
        if (!store) return null;
        const { slugCollides } = await import("../src/memory/safety.mjs");
        if (slugCollides(store, ep.projectSlug(path.resolve(cwd)), path.resolve(cwd))) return null;
        const { projectIdOf } = await import("../src/memory/projects.mjs");
        const { PRODUCT, pinnedCommand } = await import("../src/product.mjs");
        const { ownVersion } = await import("../src/memory/own-version.mjs");
        const v = ownVersion();
        const projectId = projectIdOf(path.resolve(cwd));
        return (await import("../src/memory/reminder.mjs")).reviewReminder(store, { keys: [ep.projectSlug(path.resolve(cwd)), projectId].filter(Boolean), projectId, product: PRODUCT.displayName, review: v ? pinnedCommand("review", v) : `npx -y ${PRODUCT.package} review` });
      });
      // L8 (design decision 14): once a week, last week's numbers, for the same attended session.
      const weekly = !attended ? null : await quietly(async () => {
        const ep = await import("../src/memory/episodic.mjs");
        const store = await ep.db();
        if (!store) return null;
        const { hookProjectKeys } = await import("../src/memory/scope.mjs");
        const keys = await hookProjectKeys(path.resolve(cwd));
        const { idOfKeys } = await import("../src/memory/projects.mjs");
        const { readRuleEvents } = await import("../src/hooks/rule-events.mjs");
        return (await import("../src/memory/weekly.mjs")).weeklyLine(store, { keys, projectId: idOfKeys(keys), ruleEvents: () => readRuleEvents() });
      });
      // L7 (D21): daily while rules are paused, for the same attended session.
      const paused = !attended ? null : await quietly(async () => {
        const ep = await import("../src/memory/episodic.mjs");
        const store = await ep.db();
        if (!store) return null;
        const { projectIdOf } = await import("../src/memory/projects.mjs");
        const { PRODUCT } = await import("../src/product.mjs");
        return (await import("../src/memory/reminder.mjs")).pausedReminder(store, { projectId: projectIdOf(path.resolve(cwd)), product: PRODUCT.displayName });
      });
      const message = [systemMessage ?? pluginNote, reminder, paused, weekly].filter(Boolean).join("\n");
      // Recall (plan L6): only into a host that honours it, named by a positive signal.
      const { contextHost } = await import("../src/hooks/host-capabilities.mjs");
      const recallHost = contextHost(input, { flag: hostFlag, plugin });
      const review = await quietly(async () => {
        const { PRODUCT, pinnedCommand } = await import("../src/product.mjs");
        const { ownVersion } = await import("../src/memory/own-version.mjs");
        const v = ownVersion();
        return v ? pinnedCommand("review", v) : `npx -y ${PRODUCT.package} review`;
      });
      await runSessionStart({ cwd, outputJson: true, projectRoot, sessionId: input?.session_id, source: typeof input?.source === "string" ? input.source : null, transcript: input?.transcript_path, memoryOnly, systemMessage: message || undefined, host: recallHost === "unknown" ? null : recallHost, recall: recallHost !== "unknown", review });
      return 0;
    }
    case "session.end":
    case "stop": {
      // The digest runs detached: the host kills a hook that outlives its timeout.
      // The plugin has no digest (ad's full CLI isn't in it).
      if (event === "session.end" && !memoryOnly) {
        const { digestArgs } = await import("../src/hooks/engine-session-end.mjs");
        const { spawnDetached, jobEnv } = await import("../src/hooks/detached.mjs");
        const a = digestArgs({ ...input, cwd: input?.cwd || projectDir(input, host) || process.cwd() });
        // The session-end digest is deterministic (no API): an LLM fallback set for other commands doesn't apply.
        if (a) spawnDetached(a, { key: `digest-${input?.session_id ?? "x"}`, env: jobEnv(process.env, ["AGENT_DAEMON_FALLBACK_LLM"]) });
      }
      // G3.1: a session that stopped on a usage limit leaves a handoff.v1 packet (the job checks).
      if (event === "session.end" && !memoryOnly) {
        await quietly(async () => {
          const { handoffJobArgs } = await import("../src/handoff/hook-job.mjs");
          const { spawnDetached } = await import("../src/hooks/detached.mjs");
          const a = handoffJobArgs(input, { host, reason: "session-end", cwd: input?.cwd || projectDir(input, host) || undefined });
          if (a) spawnDetached(a, { key: `handoff-${input?.session_id ?? "x"}` });
        });
      }
      // G4.2: report-only claim check of the last reply (opt-in; prints nothing when off).
      if (event === "stop" && !memoryOnly && !(await pluginSkips("claim-check", host))) {
        const report = await quietly(async () => (await import("../src/hooks/claim-check.mjs")).claimCheckOnStop(input));
        if (report) {
          print({ systemMessage: report });
          return 0;
        }
      }
      print({});
      return 0;
    }
    case "compact.before": {
      // G3.1: compaction is a checkpoint; the packet is written detached (the hook never waits).
      if (!memoryOnly && !(await pluginSkips("handoff-precompact", host))) {
        await quietly(async () => {
          const { handoffJobArgs } = await import("../src/handoff/hook-job.mjs");
          const { spawnDetached } = await import("../src/hooks/detached.mjs");
          const a = handoffJobArgs(input, { host, reason: "precompact", cwd: input?.cwd || projectDir(input, host) || undefined });
          if (a) spawnDetached(a, { key: `handoff-compact-${input?.session_id ?? "x"}`, windowMs: 30_000 });
        });
      }
      print({});
      return 0;
    }
    case "skill.use":
      if (memoryOnly) break;
      return (await import("../src/hooks/skill-use.mjs")).skillUse(input) ?? 0;
    case "bash.guard":
      if (memoryOnly) break;
      return (await import("../src/hooks/bash-pre.mjs")).bashPre(input) ?? 0;
    case "mcp.audit":
      if (memoryOnly) break;
      return (await import("../src/hooks/mcp-audit.mjs")).mcpAudit(input) ?? 0;
  }
  print({});
  return 0;
}

// Exit 0 once stdout has drained (a pipe can lose a write cut off by exit).
// Never another code — a decision travels as JSON, and Codex reads exit 2 as a block while
// both hosts report other codes as a failed hook.
const done = () => (adapted ? adapted.flush(() => process.exit(0)) : process.stdout.write("", () => process.exit(0)));
main().then(done, async (err) => {
  await log(`failed: ${err?.message ?? err}`);
  // An adapter host's answer is what the handler already printed (a deny stays a deny); its flush prints {} for nothing.
  if (!adapted) process.stdout.write("{}");
  done();
});
