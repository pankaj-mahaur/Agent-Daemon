// The `flows` MCP pack (plugin-skills-workflows F2): four tools the memory server lists only
// when started with `--packs flows`, so the default tools/list (and its reviewed golden) is
// unchanged. Each answers with report lines from memory/flow-runs.mjs's grammar. No flows
// code: the memory plugin's server carries none. The pack has its own
// tools/list budget (PACK_BUDGET), checked by a test.

import fs from "node:fs";
import path from "node:path";
import CAPS from "../memory/flow-caps.mjs";
import { finishRun, listRuns, startRun, stepRun, errorLine, MAX_LESSONS, MAX_LESSON_CHARS, MAX_LIST, OUTCOMES, RUN_HOSTS, RUN_PROFILES, STEP_KINDS } from "../memory/flow-runs.mjs";
import { PRODUCT } from "../product.mjs";

export const PACKS = Object.freeze(["flows"]);
/** At most 4 tools and this many characters of tools/list JSON for the whole pack. */
export const PACK_BUDGET = Object.freeze({ tools: 4, chars: 3200 });

const RUN = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9-]{5,63}$", description: "the run id the preset gave the run" };
const closed = (properties, required = []) => ({ type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false });
const WRITES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

export const FLOW_TOOLS = Object.freeze([
  {
    name: "flow_start",
    title: "Start a flows run",
    description: "Start a flows run's counters. Caps are the preset's own, lowered by the user's saved caps; arguments never raise them.",
    inputSchema: closed({ run_id: RUN, preset: { type: "string", enum: Object.keys(CAPS) }, host: { type: "string", enum: [...RUN_HOSTS] } }, ["run_id", "preset", "host"]),
    annotations: { title: "Start a flows run", ...WRITES },
  },
  {
    name: "flow_step",
    title: "Flows brake check",
    description: "Call before every round, spawn or part. Answers go or stop; on stop, end the run and say which cap stopped it.",
    inputSchema: closed({ run_id: RUN, kind: { type: "string", enum: [...STEP_KINDS] }, n: { type: "integer", minimum: 1, maximum: 64, description: "agents in this spawn wave (default 1)" } }, ["run_id", "kind"]),
    annotations: { title: "Flows brake check", ...WRITES },
  },
  {
    name: "flow_finish",
    title: "Finish a flows run",
    description: "Finish a run. Lessons are saved as pending candidates for the user's review; a proposed profile is recorded, never applied.",
    inputSchema: closed(
      {
        run_id: RUN,
        outcome: { type: "string", enum: [...OUTCOMES] },
        lessons: { type: "array", maxItems: MAX_LESSONS, items: { type: "string", maxLength: MAX_LESSON_CHARS } },
        propose_profile: { type: "string", enum: [...RUN_PROFILES] },
      },
      ["run_id", "outcome"],
    ),
    annotations: { title: "Finish a flows run", ...WRITES },
  },
  {
    name: "flow_runs",
    title: "Recent flows runs",
    description: "The newest flows runs with their counters, brakes, lessons and proposals.",
    inputSchema: closed({ limit: { type: "integer", minimum: 1, maximum: MAX_LIST } }),
    annotations: { title: "Recent flows runs", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
]);

export const isFlowTool = (name) => FLOW_TOOLS.some((t) => t.name === name);

/** The user's saved profile and caps (the flows config), or {} when none or unreadable. */
export function savedSettings(root) {
  let v;
  try {
    v = JSON.parse(fs.readFileSync(path.join(root, "flows", "config.json"), "utf8"));
  } catch {
    return {};
  }
  if (!v || typeof v !== "object") return {};
  return { profile: v.profile?.value, caps: v.caps ? { wave: v.caps.wave } : null };
}

/**
 * Answer one pack call. Never throws: an error is its one report line.
 * @param {any} h the memory store handle
 * @param {{root:string, cwd:string|null, now?:Date, journal?:Function}} o
 */
export async function callFlowTool(h, name, args = {}, { root, cwd, now = new Date(), journal = null }) {
  try {
    if (name === "flow_start") return startRun(h, { ...args, saved: savedSettings(root), now }).line;
    if (name === "flow_step") return stepRun(h, args).line;
    if (name === "flow_runs") return listRuns(h, args).lines.join("\n");
    if (name === "flow_finish") {
      const write = journal ?? (async (entries) => (cwd ? (await import("../hooks/journal.mjs")).appendLearnings({ cwd: path.resolve(cwd), entries }) : { ok: false }));
      return (await finishRun(h, { ...args, now, journal: write, pkg: PRODUCT.bin })).lines.join("\n");
    }
    return "flow-error: unknown-tool";
  } catch (e) {
    return errorLine(e);
  }
}
