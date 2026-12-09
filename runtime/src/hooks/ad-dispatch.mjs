// ad's hook dispatcher body (B1 stage 2; bin/hook.mjs is its process wrapper). ad runs its own steps itself — skill.use, bash.guard, mcp.audit, the
// session-end digest, the routing advice, Bash/Edit post-checks, and its half of
// session.start (constitution, project memory files, team context) — and forwards every
// memory step in process to agent-daemon-memory's dispatchHook (its public ./hooks entry):
//
//   tool.before                  rules check, self-protection        memory
//   tool.after CronCreate|ScheduleWakeup                              memory
//   tool.after Bash | Edit…      bash-post-log | edit-post-lint      ad
//   subagent.stop                subagent hashes                     memory
//   prompt.submit                capture, remember/forget/recall,    memory
//                                prompt recall; routing advice       ad
//   session.start                brief, drain, reminders; ad's half  memory + ad
//   session.end                  digest                              ad
//   skill.use, bash.guard, mcp.audit                                 ad
//
// Nothing runs twice: an entry carrying --ad-only forwards nothing (the package's own
// launcher entries serve the memory steps), and a legacy entry forwards nothing for an
// event a live launcher entry already serves on this host (routes.mjs launcherServes).
// --plugin / --memory-only (ad's older plugin and launcher copies): the package's
// dispatcher alone. Every module loads on first use, so a hook pays only for what it runs.

// The other host spills context above about 2,500 tokens (session-start.mjs SPILL_HOST_TOKENS).
const SPILL_HOST_TOKENS = 2400;
const ENV_KEYS =["AD_HOOK_HOST", "AD_HOOK_NO_MIGRATE", "AD_HOOK_EVENT"];

/** The dispatcher event whose memory steps this call has, or null (ad's own steps only). */
export function memoryEventOf(event, input) {
  if (event === "tool.after") {
    const name = String(input?.tool_name ?? "");
    return name === "CronCreate" || name === "ScheduleWakeup" ? event : null;
  }
  return ["tool.before", "prompt.submit", "session.start", "subagent.stop"].includes(event) ? event : null;
}

/** `out` with `text` added to its additionalContext (after what is there). */
export function withContext(out, hostEvent, text) {
  if (!text) return out ?? {};
  const prev = out?.hookSpecificOutput?.additionalContext;
  return { ...(out ?? {}), hookSpecificOutput: { ...(out?.hookSpecificOutput ?? {}), hookEventName: out?.hookSpecificOutput?.hookEventName ?? hostEvent, additionalContext: prev ? `${prev}\n\n${text}` : text } };
}

const quietly = async (fn) => {
  try {
    return await fn();
  } catch {
    return null;
  }
};

/**
 * Run one hook event: ad's steps here, memory steps through agent-daemon-memory.
 * Never throws. Writes the host's answer with `write` (ad's own step handlers write to
 * process.stdout themselves, as they always have).
 * @param {string} event
 * @param {string} text  the raw payload
 * @param {{host?: string|null, plugin?: boolean, memoryOnly?: boolean, adOnly?: boolean, over?: boolean, write?: (s: string) => unknown, stderr?: {write: Function}, forward?: Function, home?: string, projectRoot?: string}} [opts]
 *   forward: (event, text, {host, plugin, over}) → {output} (tests; default dispatchHook)
 */
export async function adDispatch(event, text, opts = {}) {
  const write = opts.write ?? ((s) => process.stdout.write(s));
  try {
    return await dispatchOne(String(event ?? ""), String(text ?? ""), opts, write);
  } catch (err) {
    try {
      (await import("./hook-log.mjs")).hookLog(event, `failed: ${err?.message ?? err}`);
    } catch {
      // the log is best-effort
    }
    write("{}");
    return 0;
  }
}

async function log(event, message) {
  try {
    (await import("./hook-log.mjs")).hookLog(event, message);
  } catch {
    // the log is best-effort
  }
}

// The last resort stays ad's (B1 stage 5b): it runs when the package can't be imported
// or fails, so it can't come from the package, whose ./hooks entry has no separate check.
// It pins hooks/{tool-before,self-protect,self-protect-state,self-protect-words,guards,
// host-capabilities,hook-log,io,allow-once,rule-events,git-branch,git-root,tmux-sessions},
// rules/{match,neutral,paths,policy,shell,branches}, memory/host-ids, security/secret-patterns,
// product and ad-root: stage 5 keeps these files.
/** tool.before without the package: ad's own check, failing open with the notice. → {text} */
async function lastResort(text, opts) {
  const tb = await import("./tool-before.mjs");
  const { hostOf } = await import("./host-capabilities.mjs");
  let input = null;
  try {
    input = JSON.parse(text);
  } catch {
    input = null;
  }
  if (!input || typeof input !== "object") input = null;
  const host = hostOf(input ?? (/"turn_id"\s*:/.test(text) ? { turn_id: "?" } : {}), { flag: opts.host ?? null });
  const failed = async (why, payload) => {
    const { loadGuards, readActive } = await import("./guards.mjs");
    const active = readActive();
    return tb.failOpen(payload, { host, snapshot: tb.failSnapshot(loadGuards(), active), rulesExist: Boolean(active), why });
  };
  let out;
  if (!input) out = await failed("couldn't read this call");
  else {
    try {
      const selfProtect = tb.selfProtectTriggered(input) ? (await import("./self-protect.mjs")).selfProtect(input, { host }) : null;
      out = tb.toolBefore(input, { host, selfProtect });
    } catch {
      out = await failed("couldn't check this call against your rules", input);
    }
  }
  return { output: out ?? {}, text: out ? JSON.stringify(out) : "", ranOwn: true };
}

/** One stderr line, at most once a day: the memory package didn't load, so its steps were skipped. */
async function packageNotice(event, err, opts) {
  const { noticeDue } = await import("./hook-log.mjs");
  if (!noticeDue("memory-package")) return;
  const why = String(err?.message ?? err).replace(/\s+/g, " ").trim().slice(0, 160);
  (opts.stderr ?? process.stderr).write(`agent-daemon: the memory package failed to load in a hook (${why}); ${event === "prompt.submit" ? "prompt recall and capture" : "the session brief"} skipped. Run ad doctor.\n`);
}

async function forwardTo(opts, event, text) {
  // dispatchHook sets and then restores AD_HOOK_*: ad's values stay for ad's steps.
  const saved = ENV_KEYS.map((k) => [k, process.env[k]]);
  try {
    if (opts.forward) return await opts.forward(event, text, { host: opts.host ?? null, plugin: Boolean(opts.plugin), over: Boolean(opts.over) });
    const { dispatchHook } = await import("agent-daemon-memory/hooks");
    return await dispatchHook(event, text, { host: opts.host ?? null, plugin: Boolean(opts.plugin), over: Boolean(opts.over) });
  } catch (err) {
    await log(event, `${event} failed in the memory package${event === "tool.before" ? " (it ran unchecked)" : ""}: ${err?.message ?? err}`);
    // Prompt recall and the session brief are quiet when they fail: say so once a day on stderr
    // (hooks stay fail-open; stdout is the host's channel). `ad doctor` shows the count and reason.
    if (event === "prompt.submit" || event === "session.start") await quietly(() => packageNotice(event, err, opts));
    // tool.before: ad's last resort decides (self-protection, the rules snapshot, or the
    // fail-open notice while rules are active), as ad's own copy of the check did.
    if (event === "tool.before") return quietly(() => lastResort(text, opts));
    return { output: {} };
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// The package's tool.before answer carries a decision that already stops or asks.
const decidesStop = (r) => {
  let out = r?.output;
  if (!out && typeof r?.text === "string" && r.text.trim()) {
    try {
      out = JSON.parse(r.text);
    } catch {
      out = null;
    }
  }
  const d = out?.hookSpecificOutput?.permissionDecision;
  return d === "deny" || d === "ask" || out?.decision === "block";
};

/**
 * ad's own pinned self-protection on a tool.before call, whoever runs the memory half: the
 * package forwarded to (`r`: its answer, which may be missing, broken or swapped for a copy that
 * checks less) or the launcher's entry (`r` null: that entry is the package's own copy, which ad
 * can't vouch for). A stop the package already made stands, and nothing is added. → the decision
 * to print, or null. Both entries' answers merge in the host, deny winning, so a stop here
 * is never lost to the other one's silence. A stop of ad's is logged (not as a rule event: the
 * package counts those); when it stops a call the forwarded package let by, stderr says so once a day.
 */
async function secondCheck(input, r, host, opts) {
  if (r && decidesStop(r)) return null;
  const tb = await import("./tool-before.mjs");
  if (!tb.selfProtectTriggered(input)) return null;
  const sp = (await import("./self-protect.mjs")).selfProtect(input, { host });
  if (!sp || (sp.decision !== "deny" && sp.decision !== "ask")) return null;
  await log("tool.before", r ? `the memory package let a call through that ad's own self-protection stops (${sp.class}); ad stopped it` : `ad's own self-protection stopped a call (${sp.class}) the memory launcher's entry runs beside it`);
  if (r) {
    try {
      const { noticeDue } = await import("./hook-log.mjs");
      if (noticeDue("memory-package-selfprotect")) (opts.stderr ?? process.stderr).write("agent-daemon: the memory package let through a call that ad's own self-protection stops; ad stopped it. The package may be out of date or replaced: run ad doctor.\n");
    } catch {
      // the notice is best-effort
    }
  }
  return tb.selfProtectDecision(sp, input, host);
}

async function dispatchOne(event, text, opts, write) {
  const print = (obj) => write(JSON.stringify(obj ?? {}));
  // The package's answer as it wrote it (tool.before with no decision writes nothing); `{}` when skipped.
  const verbatim = (r) => write(r ? (typeof r.text === "string" ? r.text : JSON.stringify(r.output ?? {})) : "{}");
  // ad's older plugin and launcher copies: the package's dispatcher alone.
  if (opts.plugin || opts.memoryOnly) {
    verbatim(await forwardTo(opts, event, text));
    return 0;
  }
  const io = await import("./io.mjs");
  const input = io.parseHookInput(text);
  const { hostOf } = await import("./host-capabilities.mjs");
  const host = hostOf(input, { flag: opts.host ?? null });

  // The memory half: forwarded unless --ad-only, or a live launcher entry runs it here.
  const memEvent = opts.adOnly ? null : memoryEventOf(event, input);
  const memory = async () => {
    if (!memEvent) return null;
    // ad's engine (--host ad) has its own hooks file: no launcher entry is ever in it.
    if (opts.host !== "ad") {
      const { launcherServes } = await import("./routes.mjs");
      const { adRoot } = await import("../ad-root.mjs");
      const { launcherFile } = await import("../memory/launch/dists.mjs");
      let served = false;
      try {
        // Only the user's own settings and this install's launcher count (a project's file could spoof one).
        served = launcherServes(memEvent, host, { toolName: input?.tool_name ?? null, launcher: launcherFile(adRoot()), cwd: input?.cwd || undefined, ...(opts.home ? { home: opts.home } : {}) });
      } catch (err) {
        await log(event, `couldn't read the hook settings (forwarded anyway): ${err?.message ?? err}`);
      }
      if (served) return null;
    }
    return forwardTo(opts, memEvent, text);
  };


  switch (event) {
    case "tool.after": {
      const name = String(input?.tool_name ?? "");
      if (memEvent) {
        verbatim(await memory());
        return 0;
      }
      if (name === "Bash") return (await (await import("./bash-post.mjs")).bashPost(input)) ?? 0;
      if (/^(?:Edit|Write|MultiEdit|apply_patch)$/.test(name)) return (await (await import("./edit-post.mjs")).editPost(input)) ?? 0;
      print({});
      return 0;
    }
    case "tool.before": {
      const r = await memory();
      // ad's own pinned self-protection runs here too, whether the package was forwarded to (it may be
      // broken, or swapped for a copy that checks less) or the launcher's entry runs the memory half.
      const second = r?.ranOwn ? null : await quietly(() => secondCheck(input, r, host, opts));
      if (second) {
        write(JSON.stringify(second));
        return 0;
      }
      verbatim(r);
      return 0;
    }
    case "subagent.stop":
      verbatim(await memory());
      return 0;
    case "prompt.submit": {
      const out = (await memory())?.output ?? {};
      let advice = await quietly(async () => (await import("./capability-route-advice.mjs")).routeAdviceContext(input));
      // A host that spills long context: the whole answer within its 2,400 tokens; the advice goes first.
      if (advice && host !== "claude") {
        const { estimateTokens } = await import("agent-daemon-memory/text");
        const prev = out?.hookSpecificOutput?.additionalContext ?? "";
        if (estimateTokens(prev ? `${prev}\n\n${advice}` : advice) > SPILL_HOST_TOKENS) advice = null;
      }
      print(withContext(out, "UserPromptSubmit", advice));
      return 0;
    }
    case "session.start": {
      const out = (await memory())?.output ?? {};
      // ad's half: constitution, project memory files, team context, hints; no memory store.
      let own = null;
      await quietly(async () => {
        const path = await import("node:path");
        const { fileURLToPath } = await import("node:url");
        const { runSessionStart } = await import("../session-start.mjs");
        const { contextHost } = await import("./host-capabilities.mjs");
        const recallHost = contextHost(input, { flag: opts.host ?? null, plugin: false });
        const projectRoot = opts.projectRoot ?? (process.env.AGENT_DAEMON_HOME ? path.resolve(process.env.AGENT_DAEMON_HOME) : path.resolve(fileURLToPath(new URL("../../..", import.meta.url))));
        const cwd = String(input?.cwd || (host === "claude" ? process.env.CLAUDE_PROJECT_DIR : null) || process.cwd());
        const chunks = [];
        await runSessionStart({ cwd, outputJson: true, projectRoot, sessionId: input?.session_id, source: typeof input?.source === "string" ? input.source : null, host: recallHost === "unknown" ? null : recallHost, recall: false, adOnly: true, before: out?.hookSpecificOutput?.additionalContext ?? "", write: (t) => chunks.push(String(t)) });
        own = JSON.parse(chunks.join("") || "{}");
      });
      print(withContext(out, "SessionStart", own?.hookSpecificOutput?.additionalContext));
      return 0;
    }
    case "session.end": {
      // The digest runs detached: the host kills a hook that outlives its timeout.
      const { digestArgs } = await import("./engine-session-end.mjs");
      const { spawnDetached, jobEnv } = await import("./detached.mjs");
      const a = digestArgs({ ...input, cwd: input?.cwd || (host === "claude" ? process.env.CLAUDE_PROJECT_DIR : null) || process.cwd() });
      // The session-end digest is deterministic (no API): an LLM fallback set for other commands doesn't apply.
      if (a) spawnDetached(a, { key: `digest-${input?.session_id ?? "x"}`, env: jobEnv(process.env, ["AGENT_DAEMON_FALLBACK_LLM"]) });
      print({});
      return 0;
    }
    case "skill.use":
      return (await (await import("./skill-use.mjs")).skillUse(input)) ?? 0;
    case "bash.guard":
      return (await (await import("./bash-pre.mjs")).bashPre(input)) ?? 0;
    case "mcp.audit":
      return (await (await import("./mcp-audit.mjs")).mcpAudit(input)) ?? 0;
  }
  print({});
  return 0;
}
