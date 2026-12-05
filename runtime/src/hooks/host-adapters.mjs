// Hook adapters (plan G1.2): Cursor, GitHub Copilot, Gemini CLI and Devin Local (Windsurf
// Cascade) on ad's one dispatcher.
//
//   node <root>/runtime/bin/hook.mjs <event> --host cursor|copilot|gemini|devin [--memory-only]
//
// The dispatcher's handlers read Claude Code's payload shape and print Claude Code's
// answers. An adapter host's payload is mapped onto that shape before any handler reads
// it (toCanonical), and the handler's answer is mapped back to what that host reads
// (fromCanonical). Facts per host, each VERIFIED or not: docs/memory/hook-hosts-spike.md.
//
// Conservative where a host is unverified: an ask the host can't show becomes a deny
// (host-capabilities.mjs HOSTS[..].ask), context goes only where the host documents an
// injection field, and a pass-through prints `{}` — never an allow, which would skip the
// host's own permission prompt.
//
// No imports: the plugin's server/ copies this file with the dispatcher.

/** The hosts with an adapter. */
export const ADAPTER_HOSTS = Object.freeze(["cursor", "copilot", "gemini", "devin"]);
export const isAdapterHost = (h) => ADAPTER_HOSTS.includes(h);

const parseMaybe = (v) => {
  if (typeof v !== "string") return v ?? {};
  try {
    const x = JSON.parse(v);
    return x && typeof x === "object" ? x : { value: x };
  } catch {
    return { value: v };
  }
};
const firstRoot = (roots) => (Array.isArray(roots) && typeof roots[0] === "string" ? roots[0] : null);

// Tool names each host sends → Claude Code's (the rules matcher and the handlers know those).
const TOOL_NAMES = Object.freeze({
  cursor: { Shell: "Bash", Write: "Write", Edit: "Edit", StrReplace: "Edit", Delete: "Write", MultiEdit: "MultiEdit" },
  copilot: { bash: "Bash", shell: "Bash", powershell: "PowerShell", edit: "Edit", create: "Write", write: "Write" },
  gemini: { run_shell_command: "Bash", write_file: "Write", replace: "Edit", edit: "Edit" },
  devin: { exec: "Bash", write: "Write", edit: "Edit" },
});

// A Gemini or Copilot tool input → Claude Code's field names for the same tool.
function canonicalInput(tool, tin) {
  const t = { ...(tin ?? {}) };
  if (t.file_path === undefined) t.file_path = t.path ?? t.absolute_path ?? t.filePath ?? undefined;
  if (tool === "Write" && t.content === undefined && typeof t.file_text === "string") t.content = t.file_text;
  if (tool === "Edit") {
    if (t.old_string === undefined) t.old_string = t.old_str ?? t.oldString;
    if (t.new_string === undefined) t.new_string = t.new_str ?? t.newString;
  }
  for (const k of Object.keys(t)) if (t[k] === undefined) delete t[k];
  return t;
}

// Host event name → Claude Code's (the handlers branch on hook_event_name in a few places).
const EVENT_NAMES = Object.freeze({
  cursor: {
    preToolUse: "PreToolUse",
    beforeShellExecution: "PreToolUse",
    beforeMCPExecution: "PreToolUse",
    beforeReadFile: "PreToolUse",
    postToolUse: "PostToolUse",
    afterShellExecution: "PostToolUse",
    afterMCPExecution: "PostToolUse",
    afterFileEdit: "PostToolUse",
    beforeSubmitPrompt: "UserPromptSubmit",
    sessionStart: "SessionStart",
    stop: "Stop",
  },
  copilot: {
    preToolUse: "PreToolUse",
    postToolUse: "PostToolUse",
    userPromptSubmitted: "UserPromptSubmit",
    sessionStart: "SessionStart",
    sessionEnd: "SessionEnd",
    agentStop: "Stop",
    preCompact: "PreCompact",
    subagentStop: "SubagentStop",
  },
  gemini: {
    BeforeTool: "PreToolUse",
    AfterTool: "PostToolUse",
    BeforeAgent: "UserPromptSubmit",
    SessionStart: "SessionStart",
    SessionEnd: "SessionEnd",
    AfterAgent: "Stop",
    PreCompress: "PreCompact",
  },
  devin: {
    PreToolUse: "PreToolUse",
    PostToolUse: "PostToolUse",
    UserPromptSubmit: "UserPromptSubmit",
    SessionStart: "SessionStart",
    SessionEnd: "SessionEnd",
    Stop: "Stop",
  },
});

// The dispatcher event each route's host event runs (the package's hooks file is built from it).
const DISPATCH = Object.freeze({ PreToolUse: "tool.before", PostToolUse: "tool.after", UserPromptSubmit: "prompt.submit", SessionStart: "session.start", SessionEnd: "session.end", Stop: "stop", PreCompact: "compact.before", SubagentStop: "subagent.stop" });

/** Host event name → dispatcher event, or null when the adapter doesn't route it. */
export function dispatcherEvent(host, hostEvent) {
  const c = EVENT_NAMES[host]?.[hostEvent];
  return c ? DISPATCH[c] : null;
}

/**
 * A host's hook payload → the Claude Code shape the dispatcher's handlers read.
 * @param {string} host  cursor | copilot | gemini
 * @param {object} raw   the parsed stdin
 * @param {string} event the dispatcher event (argv), used when the payload names none
 */
export function toCanonical(host, raw, event) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const hostEvent = String(raw.hook_event_name ?? raw.hookEventName ?? "");
  const claudeEvent = EVENT_NAMES[host]?.[hostEvent] ?? Object.entries(DISPATCH).find(([, d]) => d === event)?.[0] ?? null;
  const out = { host_event_name: hostEvent || null, hook_event_name: claudeEvent };
  if (host === "cursor") {
    out.session_id = raw.conversation_id ?? raw.session_id ?? null;
    out.cwd = raw.cwd ?? firstRoot(raw.workspace_roots);
    if (hostEvent === "beforeShellExecution" || hostEvent === "afterShellExecution") {
      out.tool_name = "Bash";
      out.tool_input = { command: String(raw.command ?? "") };
      if (raw.output !== undefined) out.tool_response = { output: raw.output };
    } else if (hostEvent === "beforeMCPExecution" || hostEvent === "afterMCPExecution") {
      const server = String(raw.server ?? raw.url ?? raw.command ?? "mcp").replace(/[^A-Za-z0-9_-]/g, "_");
      out.tool_name = `mcp__${server}__${raw.tool_name ?? ""}`;
      out.tool_input = parseMaybe(raw.tool_input);
    } else if (hostEvent === "beforeReadFile") {
      out.tool_name = "Read";
      out.tool_input = { file_path: raw.file_path };
    } else if (hostEvent === "afterFileEdit") {
      out.tool_name = "Edit";
      out.tool_input = { file_path: raw.file_path, edits: raw.edits };
    } else if (raw.tool_name !== undefined) {
      const name = String(raw.tool_name);
      out.tool_name = TOOL_NAMES.cursor[name] ?? name;
      out.tool_input = canonicalInput(out.tool_name, parseMaybe(raw.tool_input));
      if (raw.tool_output !== undefined) out.tool_response = { output: raw.tool_output };
    }
    if (typeof raw.prompt === "string") out.prompt = raw.prompt;
  } else if (host === "copilot") {
    out.session_id = raw.sessionId ?? raw.session_id ?? null;
    out.cwd = raw.cwd ?? null;
    if (raw.toolName !== undefined) {
      const name = String(raw.toolName);
      out.tool_name = TOOL_NAMES.copilot[name] ?? name;
      out.tool_input = canonicalInput(out.tool_name, parseMaybe(raw.toolArgs));
      if (raw.toolResult !== undefined) out.tool_response = { output: raw.toolResult?.textResultForLlm ?? raw.toolResult };
    }
    if (typeof raw.prompt === "string") out.prompt = raw.prompt;
    if (typeof raw.source === "string") out.start_source = raw.source;
  } else if (host === "gemini") {
    out.session_id = raw.session_id ?? null;
    out.cwd = raw.cwd ?? null;
    if (raw.transcript_path) out.transcript_path = raw.transcript_path;
    if (raw.tool_name !== undefined) {
      const name = String(raw.tool_name);
      out.tool_name = TOOL_NAMES.gemini[name] ?? name;
      out.tool_input = canonicalInput(out.tool_name, raw.tool_input);
      if (raw.tool_response !== undefined) out.tool_response = raw.tool_response;
    }
    if (typeof raw.prompt === "string") out.prompt = raw.prompt;
    if (typeof raw.source === "string") out.source_start = raw.source;
  } else if (host === "devin") {
    // Claude Code's field names already (docs.devin.ai lifecycle hooks); only tool names differ.
    for (const k of ["session_id", "cwd", "prompt", "transcript_path", "tool_response"]) if (raw[k] !== undefined) out[k] = raw[k];
    if (raw.tool_name !== undefined) {
      const name = String(raw.tool_name);
      out.tool_name = TOOL_NAMES.devin[name] ?? name;
      out.tool_input = canonicalInput(out.tool_name, parseMaybe(raw.tool_input));
    }
  }
  for (const k of Object.keys(out)) if (out[k] === undefined || out[k] === null) delete out[k];
  return out;
}

/**
 * Read a dispatcher answer (Claude Code's shapes: hookSpecificOutput.permissionDecision,
 * {decision:"block"}, systemMessage, additionalContext) into one plain record.
 */
export function readAnswer(text) {
  let o = {};
  try {
    o = JSON.parse(String(text || "{}").trim() || "{}") ?? {};
  } catch {
    o = {};
  }
  const hso = o.hookSpecificOutput ?? {};
  let decision = hso.permissionDecision ?? null;
  let reason = hso.permissionDecisionReason ?? null;
  if (!decision && o.decision === "block") {
    decision = "deny";
    reason = o.reason ?? null;
  }
  if (decision !== "deny" && decision !== "ask") decision = null;
  const context = hso.additionalContext ?? o.additionalContext ?? null;
  return { decision, reason, notice: o.systemMessage ?? null, context: typeof context === "string" && context ? context : null };
}

/**
 * The dispatcher's answer in the host's own output shape. A pass-through is `{}` on every
 * host (never an allow). An ask on a host that can't ask is a deny (asks: false).
 * @param {string} host
 * @param {string} event  the dispatcher event
 * @param {string} text   what the handlers printed
 */
export function fromCanonical(host, event, text) {
  const a = readAnswer(text);
  const why = a.reason ?? a.notice ?? "Blocked by agent-daemon.";
  const decision = a.decision === "ask" && !ASK[host] ? "deny" : a.decision;
  if (host === "cursor") {
    if (event === "tool.before" && decision) return { permission: decision, user_message: a.notice ?? why, agent_message: why };
    if (event === "session.start" && a.context) return { additional_context: a.context };
    return {};
  }
  if (host === "copilot") {
    // ask is a deny on the cloud agent, so every decision is sent as deny.
    if (event === "tool.before" && decision) return { permissionDecision: "deny", permissionDecisionReason: why };
    if (event === "session.start" && a.context) return { additionalContext: a.context };
    return {};
  }
  if (host === "gemini") {
    const out = {};
    if (event === "tool.before" && decision) Object.assign(out, { decision: "deny", reason: why });
    if (a.notice) out.systemMessage = a.notice;
    const ev = event === "prompt.submit" ? "BeforeAgent" : event === "session.start" ? "SessionStart" : null;
    if (ev && a.context) out.hookSpecificOutput = { hookEventName: ev, additionalContext: a.context };
    return out;
  }
  if (host === "devin") {
    // decision approve|block; never approve (it would skip the user's own prompt).
    const out = {};
    if (event === "tool.before" && decision) Object.assign(out, { decision: "block", reason: why });
    const ev = event === "prompt.submit" ? "UserPromptSubmit" : event === "session.start" ? "SessionStart" : null;
    if (ev && a.context) out.hookSpecificOutput = { hookEventName: ev, additionalContext: a.context };
    return out;
  }
  return {};
}

/** Can the host show a hook's ask to the user? (Otherwise an ask is sent as a deny.) */
// Cursor: ask isn't enforced on preToolUse; Copilot's cloud agent treats ask as deny; Gemini
// has allow and deny only; Devin approve and block only.
export const ASK = Object.freeze({ cursor: false, copilot: false, gemini: false, devin: false });
