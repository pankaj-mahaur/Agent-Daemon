// The hooks' side of G3.1: the argv of the detached `ad handoff from-transcript` job.
// PreCompact always writes (compaction is a checkpoint); SessionEnd writes only when
// the session stopped on a recognised limit (quota.mjs). No imports beyond node
// built-ins: the dispatcher loads this inside a hook's time limit.

import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../cli.mjs", import.meta.url));

/** Dispatcher host ("claude", "codex", …) → handoff.v1 host, or null (the job sniffs it). */
export const handoffHost = (host) => (host === "claude" ? "claude-code" : host === "codex" ? "codex" : null);

/** @returns {string[]|null} null when the host sent no transcript */
export function handoffJobArgs(input, { host = null, reason = "session-end", cwd } = {}) {
  const transcript = typeof input?.transcript_path === "string" ? input.transcript_path : "";
  if (!transcript) return null;
  const args = [CLI, "handoff", "from-transcript", "--transcript", transcript, "--cwd", String(cwd || input.cwd || process.cwd()), "--reason", reason];
  const h = handoffHost(host);
  if (h) args.push("--host", h);
  if (input.session_id) args.push("--session-id", String(input.session_id));
  if (reason === "precompact") args.push("--always");
  return args;
}
