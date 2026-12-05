// Read a host's session log into the facts a handoff needs (G3.1). Pure over text.
//
// Neither format is a stable interface (Codex's hooks docs say so; Claude Code's is
// undocumented), so every reader is tolerant: an unknown or broken line is skipped,
// and only a few well-known shapes are used. The shapes are in docs/memory/cross-agent-handoff.md
// and in the fixtures under runtime/test/fixtures/handoff/.
//
//   Claude Code  JSONL lines {type:"user"|"assistant"|"system", message:{content}, cwd, sessionId, gitBranch}
//                tool calls are assistant content parts {type:"tool_use", name, input}
//   Codex        rollout JSONL lines {type:"session_meta"|"response_item"|"event_msg"|"turn_context", payload}

const PROMPTS_KEPT = 3;
const EDIT_TOOLS = { Edit: "edit", MultiEdit: "edit", Write: "create", NotebookEdit: "edit" };

function lines(text) {
  const out = [];
  for (const l of String(text ?? "").split(/\r?\n/)) {
    if (!l.trim()) continue;
    try {
      const v = JSON.parse(l);
      if (v && typeof v === "object") out.push(v);
    } catch {
      // a broken line (a log cut mid-write) is skipped
    }
  }
  return out;
}

const textOf = (content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.filter((p) => p && (p.type === "text" || p.type === "input_text" || p.type === "output_text")).map((p) => p.text ?? "").join("\n")
      : "";

// Hook and harness text Claude Code puts in user turns: not something the user typed.
const SYNTHETIC = /^\s*<(?:command-|local-command-|system-reminder|user-prompt-submit-hook|task-notification)/;

function addFile(files, path, change) {
  if (!path) return;
  const at = files.findIndex((f) => f.path === path);
  if (at >= 0) files.splice(at, 1);
  files.push({ path: String(path), change });
}

/** @returns {{host, sessionId, cwd, branch, model, prompts:string[], hostTexts:string[], lastAssistant, files, commands}} */
export function readClaudeTranscript(text) {
  const r = { host: "claude-code", sessionId: null, cwd: null, branch: null, model: null, prompts: [], hostTexts: [], lastAssistant: "", files: [], commands: [] };
  for (const l of lines(text)) {
    r.sessionId ??= l.sessionId ?? null;
    if (l.cwd) r.cwd = l.cwd;
    if (l.gitBranch) r.branch = l.gitBranch;
    const content = l.message?.content;
    if (l.type === "user" && !l.isMeta) {
      const t = textOf(content);
      if (t.trim() && !SYNTHETIC.test(t)) r.prompts.push(t.trim());
    } else if (l.type === "assistant") {
      if (l.message?.model && l.message.model !== "<synthetic>") r.model = l.message.model;
      const t = textOf(content);
      if (t.trim()) {
        // Only the host's own error messages feed the recognisers; the model's prose can mention 429 or a limit.
        if (l.isApiErrorMessage || l.message?.model === "<synthetic>") r.hostTexts.push(t);
        else r.lastAssistant = t.trim();
      }
      for (const p of Array.isArray(content) ? content : []) {
        if (p?.type !== "tool_use") continue;
        if (EDIT_TOOLS[p.name]) addFile(r.files, p.input?.file_path ?? p.input?.notebook_path, EDIT_TOOLS[p.name]);
        else if (p.name === "Bash" && p.input?.command) r.commands.push({ command: String(p.input.command), exitCode: null });
      }
    } else if (l.type === "system" && (l.content || l.message)) {
      r.hostTexts.push(String(l.content ?? textOf(l.message?.content) ?? ""));
    }
  }
  r.prompts = r.prompts.slice(-PROMPTS_KEPT);
  return r;
}

/** Paths an apply_patch body names ("*** Update File: x", "*** Add File: y", "*** Delete File: z"). */
export function patchFiles(patch) {
  const out = [];
  for (const m of String(patch ?? "").matchAll(/^\*\*\* (Update|Add|Delete) File: (.+)$/gm)) out.push({ path: m[2].trim(), change: m[1] === "Add" ? "create" : m[1] === "Delete" ? "delete" : "edit" });
  return out;
}

function parseArgs(a) {
  if (a && typeof a === "object") return a;
  try {
    return JSON.parse(a);
  } catch {
    return {};
  }
}

/** Codex rollout JSONL. */
export function readCodexRollout(text) {
  const r = { host: "codex", sessionId: null, cwd: null, branch: null, model: null, prompts: [], hostTexts: [], lastAssistant: "", files: [], commands: [] };
  for (const l of lines(text)) {
    const p = l.payload ?? {};
    if (l.type === "session_meta") {
      r.sessionId = p.id ?? r.sessionId;
      r.cwd = p.cwd ?? r.cwd;
      r.branch = p.git?.branch ?? r.branch;
    } else if (l.type === "turn_context") {
      if (p.cwd) r.cwd = p.cwd;
      if (p.model) r.model = p.model;
    } else if (l.type === "response_item") {
      if (p.type === "message" && p.role === "user") {
        const t = textOf(p.content);
        // Codex injects its environment and AGENTS.md as user messages.
        if (t.trim() && !/^\s*<(?:environment_context|user_instructions)/.test(t)) r.prompts.push(t.trim());
      } else if (p.type === "message" && p.role === "assistant") {
        const t = textOf(p.content);
        if (t.trim()) r.lastAssistant = t.trim();
      } else if (p.type === "function_call" || p.type === "local_shell_call") {
        const args = parseArgs(p.arguments ?? p.action);
        const cmd = Array.isArray(args.command) ? args.command : args.cmd ? [args.cmd] : null;
        if (p.name === "apply_patch") for (const f of patchFiles(args.input ?? args.patch)) addFile(r.files, f.path, f.change);
        else if (cmd) {
          // `bash -lc "<script>"` shows as the script; apply_patch through the shell names files.
          const shown = cmd.length >= 3 && /^(?:ba|z)?sh$/.test(cmd[0]) && /^-l?c$/.test(cmd[1]) ? cmd.slice(2).join(" ") : cmd.join(" ");
          if (/^apply_patch\b/.test(shown)) for (const f of patchFiles(shown)) addFile(r.files, f.path, f.change);
          else r.commands.push({ command: shown, exitCode: null });
        }
      } else if (p.type === "custom_tool_call" && p.name === "apply_patch") {
        for (const f of patchFiles(p.input)) addFile(r.files, f.path, f.change);
      }
    } else if (l.type === "event_msg") {
      if (p.type === "error" || p.type === "stream_error") r.hostTexts.push(String(p.message ?? ""));
    }
  }
  r.prompts = r.prompts.slice(-PROMPTS_KEPT);
  return r;
}

/** Pick the reader by host, or sniff it from the first lines. */
export function readTranscript(text, host = null) {
  if (host === "codex") return readCodexRollout(text);
  if (host === "claude-code") return readClaudeTranscript(text);
  return /"type"\s*:\s*"session_meta"|"type"\s*:\s*"response_item"/.test(String(text).slice(0, 4000)) ? readCodexRollout(text) : readClaudeTranscript(text);
}
