// G4.2: at `stop`, check the last reply's completion claims against the session's tool
// log (memory/claims.mjs). Best-effort and report-only: off, no store or any error
// returns null and the hook prints nothing.

import { openSync, readSync, fstatSync, closeSync } from "node:fs";
import { db } from "../memory/episodic/connection.mjs";
import { checkReply, claimCheckEnabled, claimReport } from "../memory/claims.mjs";

const TAIL_BYTES = 256 * 1024;

/** The last assistant text in a Claude Code transcript (JSONL), read from its tail. */
export function lastAssistantText(transcriptPath) {
  if (!transcriptPath) return null;
  let fd;
  try {
    fd = openSync(transcriptPath, "r");
    const size = fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString("utf8").split("\n").reverse();
    for (const line of lines) {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (row?.type !== "assistant") continue;
      const content = row.message?.content;
      const text = typeof content === "string" ? content
        : Array.isArray(content) ? content.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : "";
      if (text.trim()) return text;
    }
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return null;
}

/** → the report text, or null. */
export async function claimCheckOnStop(input, { product = "ad", handle = null } = {}) {
  try {
    const h = handle ?? (await db());
    if (!h || !claimCheckEnabled(h)) return null;
    const text = typeof input?.last_assistant_message === "string" ? input.last_assistant_message : lastAssistantText(input?.transcript_path);
    if (!text) return null;
    return claimReport(checkReply(h, { text, sessionId: input?.session_id ?? null, cwd: input?.cwd || "" }), { product });
  } catch {
    return null;
  }
}
