// G2.0: hand a PostToolUse payload to the opt-in tool-event log (memory/tool-events.mjs).
// Best-effort: no store, the log off, or any error records nothing and never blocks.

import { db } from "../memory/episodic/connection.mjs";
import { recordToolEvent, toolEventFromHook } from "../memory/tool-events.mjs";

export async function logToolEvent(input) {
  try {
    const handle = await db();
    return handle ? recordToolEvent(handle, toolEventFromHook(input)) : null;
  } catch {
    return null;
  }
}
