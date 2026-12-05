// `flows runs …` (F2): the run ledger and brakes from a shell, for hosts whose presets run the
// steps in the main thread (Codex). Same code and lines as the `flows` MCP pack (memory/flow-runs.mjs):
//   flows runs start <run-id> <preset> [--host codex|claude-code]
//   flows runs step <run-id> round|spawn|part [<n>]      exit 0 go, 3 stop
//   flows runs finish <run-id> done|stopped|dropped [--lesson "<text>"]… [--propose <profile>] [--skill <name>]…
//   flows runs list [<n>]
// Exit 2 with a `flow-error:` line on anything off. Nothing here changes a setting.

import path from "node:path";
import { finishRun, listRuns, startRun, stepRun, errorLine, RunError } from "../memory/flow-runs.mjs";
import { savedSettings } from "../mcp/flow-tools.mjs";
import { checkSkillNames, recordSkillUses } from "../memory/flow-skills.mjs";
import { PRODUCT } from "../product.mjs";

export const STOP_EXIT = 3;

function parseFinish(words) {
  const [runId, outcome, ...rest] = words;
  const lessons = [];
  const skills = [];
  let propose = null;
  for (let i = 0; i < rest.length; i += 2) {
    const [k, v] = [rest[i], rest[i + 1]];
    if (typeof v !== "string") return null;
    if (k === "--lesson") lessons.push(v);
    else if (k === "--propose" && propose === null) propose = v;
    else if (k === "--skill") skills.push(v);
    else return null;
  }
  return { run_id: runId, outcome, lessons, propose_profile: propose, skills };
}

/**
 * @param {string[]} rest the words after `flows runs`
 * @param {{out:Function, root:string, cwd:string, now?:Date, handle?:any, journal?:Function}} o
 */
export async function runsMain(rest, { out, root, cwd, now = new Date(), handle = null, journal = null }) {
  const [sub, ...words] = rest;
  let h = handle;
  try {
    if (!h) {
      const { open } = await import("../memory/sqlite.mjs");
      h = await open();
      if (!h) throw new RunError("no-store");
    }
    if (sub === "start") {
      const [runId, preset, flag, host] = words;
      if (words.length !== 2 && !(words.length === 4 && flag === "--host")) throw new RunError("bad-args");
      out(startRun(h, { run_id: runId, preset, host: host ?? "codex", saved: savedSettings(root), now }).line);
      return 0;
    }
    if (sub === "step") {
      const [runId, kind, n] = words;
      if (words.length < 2 || words.length > 3 || (n !== undefined && !/^\d{1,2}$/.test(n))) throw new RunError("bad-args");
      const r = stepRun(h, { run_id: runId, kind, n: n === undefined ? 1 : Number(n) });
      out(r.line);
      return r.go ? 0 : STOP_EXIT;
    }
    if (sub === "finish") {
      const a = parseFinish(words);
      if (!a) throw new RunError("bad-args");
      const write = journal ?? (async (entries) => (await import("../hooks/journal.mjs")).appendLearnings({ cwd: path.resolve(cwd), entries }));
      const { skills, ...fin } = a;
      const names = checkSkillNames(skills);
      for (const l of (await finishRun(h, { ...fin, now, journal: write, pkg: PRODUCT.bin })).lines) out(l);
      // F5: skill.use events for this run (names only).
      if (names.length) for (const l of recordSkillUses(h, { run_id: fin.run_id, skills: names, source: "finish", now }).lines) out(l);
      return 0;
    }
    if (sub === "list") {
      if (words.length > 1 || (words[0] !== undefined && !/^\d{1,2}$/.test(words[0]))) throw new RunError("bad-args");
      for (const l of listRuns(h, { limit: words[0] === undefined ? 10 : Number(words[0]) }).lines) out(l);
      return 0;
    }
    throw new RunError("bad-args");
  } catch (e) {
    out(errorLine(e));
    return 2;
  } finally {
    if (h && !handle) {
      try {
        h.close();
      } catch {
        // already closed
      }
    }
  }
}
