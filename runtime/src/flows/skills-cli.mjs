// `flows skills …` (F5 "Skills that learn"):
//   flows skills use <run-id> <skill>…                      record skill.use events (names only)
//   flows skills evidence <skill>                           the skill's runs and lesson decisions
//   flows skills propose <skill> --file <draft> [--host claude-code|codex]
//                                                           queue an improved copy for `ad review`
// /flow:evolve calls evidence, drafts the copy, then propose. Nothing here writes a skill
// folder: propose writes one proposal file into the review queue; the copy is written only
// when the user accepts it in their own terminal (review.mjs, skills/copy.mjs).
// Exit 2 with a `flow-error:` line on anything off.

import fs from "node:fs/promises";
import path from "node:path";
import { errorLine, RunError } from "../memory/flow-runs.mjs";
import { evidenceLines, recordSkillUses, skillEvidence } from "../memory/flow-skills.mjs";
import { globalProposedDir } from "../memory/project-dir.mjs";
import { proposeCopy } from "../skills/copy.mjs";
import { PRODUCT } from "../product.mjs";

/**
 * @param {string[]} rest the words after `flows skills`
 * @param {{out:Function, cwd:string, now?:Date, handle?:any, home?:string, dir?:string}} o
 */
export async function skillsMain(rest, { out, cwd, now = new Date(), handle = null, home, dir }) {
  const [sub, ...words] = rest;
  let h = handle;
  try {
    if (!h) {
      const { open } = await import("../memory/sqlite.mjs");
      h = await open();
      if (!h) throw new RunError("no-store");
    }
    if (sub === "use") {
      const [runId, ...skills] = words;
      if (!runId || !skills.length) throw new RunError("bad-args");
      for (const l of recordSkillUses(h, { run_id: runId, skills, source: "shell", now }).lines) out(l);
      return 0;
    }
    if (sub === "evidence") {
      if (words.length !== 1) throw new RunError("bad-args");
      for (const l of evidenceLines(skillEvidence(h, words[0]))) out(l);
      return 0;
    }
    if (sub === "propose") {
      const [skill, ...flags] = words;
      let file = null;
      let host = "claude-code";
      for (let i = 0; i < flags.length; i += 2) {
        if (flags[i] === "--file" && typeof flags[i + 1] === "string" && file === null) file = flags[i + 1];
        else if (flags[i] === "--host" && typeof flags[i + 1] === "string") host = flags[i + 1];
        else throw new RunError("bad-args");
      }
      if (!skill || !file) throw new RunError("bad-args");
      let draft;
      try {
        draft = await fs.readFile(path.resolve(cwd, file), "utf8");
      } catch {
        throw new RunError("no-draft");
      }
      const ev = skillEvidence(h, skill);
      const r = await proposeCopy({ skill, draft, evidence: ev, lines: evidenceLines(ev), host, cwd, ...(home ? { home } : {}), dir: dir ?? globalProposedDir(), now });
      if (!r.ok) {
        out(`flow-evolve: not proposed: ${r.text}`);
        return 1;
      }
      out(`flow-evolve: proposed ${r.copy} from ${skill} (saved for review; nothing written to your skills: ${PRODUCT.bin} review)`);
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
