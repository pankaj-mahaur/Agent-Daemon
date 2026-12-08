// `ad session-start` and `ad query-retrieve`: the hook commands older installs wrote (ad init
// rewrites them to the dispatcher). Both now run as the dispatcher does (B1 stage 5d): ad's
// half here, the memory half (journal drain, brief, profile, prompt recall) through
// agent-daemon-memory's dispatchHook in process, never ad's old in-process copy.

import { adDispatch } from "./hooks/ad-dispatch.mjs";
import { readStdinJson } from "./hooks/io.mjs";

async function payload(cwd) {
  let input = {};
  try {
    input = (await readStdinJson()) ?? {};
  } catch {
    input = {};
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) input = {};
  // --cwd (or CLAUDE_PROJECT_DIR) names the project when the payload doesn't.
  return { ...input, cwd: input.cwd || cwd };
}

async function run(event, hostEvent, opts) {
  const input = await payload(opts.cwd);
  const chunks = [];
  // The older entries were Claude Code's own hooks: recall goes to that host, as it did.
  await adDispatch(event, JSON.stringify(input), { host: "claude", projectRoot: opts.projectRoot, write: (s) => chunks.push(String(s)) });
  const text = chunks.join("") || "{}";
  if (opts.outputJson) {
    process.stdout.write(text);
    return 0;
  }
  let context = "";
  try {
    const out = JSON.parse(text);
    if (out?.hookSpecificOutput?.hookEventName === hostEvent) context = String(out.hookSpecificOutput.additionalContext ?? "");
  } catch {
    context = "";
  }
  if (context) process.stdout.write(`${context}\n`);
  return 0;
}

/** `ad session-start [--output-json]`: ad's half and the memory package's, joined. */
export const legacySessionStart = (opts) => run("session.start", "SessionStart", opts);

/** `ad hook user-prompt-extract` (an older capture entry): the package's prompt.submit, its output dropped. */
export async function legacyPromptCapture() {
  try {
    const input = await payload(process.env.CLAUDE_PROJECT_DIR || process.cwd());
    const { dispatchHook } = await import("agent-daemon-memory/hooks");
    await dispatchHook("prompt.submit", JSON.stringify(input), { host: "claude" });
  } catch {
    // capture is best-effort and never blocks the prompt
  }
  process.stdout.write("{}");
  return 0;
}

/** `ad query-retrieve [--output-json]`: prompt-time recall, through the dispatcher's prompt.submit. */
export const legacyQueryRetrieve = (opts) => run("prompt.submit", "UserPromptSubmit", opts);
