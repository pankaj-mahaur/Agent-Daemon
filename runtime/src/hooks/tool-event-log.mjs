// G2.0: hand a PostToolUse payload to the opt-in tool-event log (memory/tool-events.mjs).
// Best-effort: no store, the log off, or any error records nothing and never blocks.

import { db } from "../memory/episodic/connection.mjs";
import { recordToolEvent, toolEventFromHook } from "../memory/tool-events.mjs";
import { recordSessionExtras } from "../memory/session-extras.mjs";

export async function logToolEvent(input) {
  try {
    const handle = await db();
    if (!handle) return null;
    // G4.3: the opt-in session extras (tests run, files touched), off by default.
    recordSessionExtras(handle, input);
    return recordToolEvent(handle, toolEventFromHook(input));
  } catch {
    return null;
  }
}
