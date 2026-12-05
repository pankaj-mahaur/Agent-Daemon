// `flows skills …`, one command for the user's own skills:
//   F3, the opt-in index (plugin-skills-workflows 05 §F3, 03 §6):
//     flows skills            the cached index: on or off, when scanned, how many skills
//     flows skills scan       opt in: index the user's and this project's skills, frontmatter only
//                             (gated as the other write verbs: the user's own terminal, the
//                             versions gate, the review token)
//     flows skills suggest    which indexed skills fit the `flows bind` slots (prints, saves nothing)
//     flows skills off        remove the index: no hints, no suggestions, no doctor rows
//   Off by default: without a scan there is no index and nothing reads a skill folder.
//   F5, skills that learn:
//     flows skills use <run-id> <skill>…                      record skill.use events (names only)
//     flows skills evidence <skill>                           the skill's runs and lesson decisions
//     flows skills propose <skill> --file <draft> [--host claude-code|codex]
//                                                             queue an improved copy for `ad review`
//   /flow:evolve calls evidence, drafts the copy, then propose. Nothing here writes a skill
//   folder: propose writes one proposal file into the review queue; the copy is written only
//   when the user accepts it in their own terminal (review.mjs, skills/copy.mjs).
//   Those three exit 2 with a `flow-error:` line on anything off.

import fs from "node:fs/promises";
import path from "node:path";
import { BIND_SLOTS } from "./context.mjs";
import { bindSuggestions, indexPath, readIndex, removeIndex, scanSkills, skillFolders, skillsFor, writeIndex } from "./user-skills.mjs";
import { errorLine, RunError } from "../memory/flow-runs.mjs";
import { evidenceLines, recordSkillUses, skillEvidence } from "../memory/flow-skills.mjs";
import { globalProposedDir } from "../memory/project-dir.mjs";
import { proposeCopy } from "../skills/copy.mjs";
import { PRODUCT } from "../product.mjs";

const F5_VERBS = ["use", "evidence", "propose"];

const USAGE = `flows skills [scan|suggest|off|use|evidence|propose]
  flows skills            whether your skills index is on, and what it holds
  flows skills scan       opt in: index your skills' names and descriptions (frontmatter only)
  flows skills suggest    which of your skills fit the flows bind slots
  flows skills off        remove the index (hints, suggestions and doctor rows stop)
  flows skills use <run-id> <skill>...     record which skills a run used (names only)
  flows skills evidence <skill>            the skill's runs and lesson decisions
  flows skills propose <skill> --file <draft> [--host <host>]
                                           queue an improved copy for \`${PRODUCT.bin} review\``;

/**
 * @param {string[]} rest the words after `skills`
 * @param {{out: Function, env: object, isTTY: Function, home: string, root: string, cwd: string, now: Date,
 *   o: object, versionsGate: Function, askLine: Function, packageName: string}} d
 */
export async function skillsVerb(rest, d) {
  const { out, env, isTTY, home, root, cwd, now, o } = d;
  if (F5_VERBS.includes(rest[0])) return skillsMain(rest, { out, cwd, now, home });
  const [sub = "list", ...extra] = rest;
  if (extra.length || !["list", "scan", "suggest", "off"].includes(sub)) {
    out(USAGE);
    return 1;
  }
  if (sub === "list") {
    const index = readIndex(root);
    if (!index) {
      out("skills index: off (opt in with `flows skills scan`; it reads names and descriptions only)");
      return 0;
    }
    const proj = index.projects[path.resolve(cwd)] ?? [];
    out(`skills index: on (scanned ${index.scanned ? index.scanned.slice(0, 10) : "date unreadable"}): ${index.user.length} of yours, ${proj.length} in this project`);
    for (const s of skillsFor(index, cwd)) out(`  ${s.name} (${s.scope}, ${s.host})`);
    return 0;
  }
  if (sub === "off") {
    out(removeIndex(root) ? "skills index: removed" : "skills index: off already");
    return 0;
  }
  if (sub === "suggest") {
    const index = readIndex(root);
    if (!index) {
      out("no skills index: run `flows skills scan` first (it's opt-in)");
      return 1;
    }
    const s = bindSuggestions(skillsFor(index, cwd), { slots: BIND_SLOTS });
    const slots = Object.keys(s);
    if (!slots.length) {
      out("no suggestions: none of your skills match a bind slot by name or description");
      return 0;
    }
    for (const slot of slots) out(`${slot}: ${s[slot].join(", ")}   (flows bind ${slot} ${s[slot][0]})`);
    return 0;
  }
  // scan: the user's own decision, like the other write verbs.
  if (env.AD_TOOL_SHELL === "1" || !isTTY()) {
    out("flows settings are changed by the user, in their own terminal. Nothing changed.");
    return 1;
  }
  const v = d.versionsGate({ root, home, env });
  if (v) {
    out(`the flows plugin (${v.plugin}) and ${d.packageName} (${v.memory}) differ in version: run \`${v.fix}\` first. Nothing changed.`);
    return 1;
  }
  const rs = await import("../memory/review-service.mjs");
  const isToken = o.isToken ?? rs.isReviewToken;
  const t = await (o.token ?? (() => rs.reviewToken({ ask: o.ask ?? d.askLine, out, env, isTTY, ...(o.ancestry ? { ancestry: o.ancestry } : {}), ...(o.dialog ? { dialog: o.dialog } : {}) })))();
  if (!t?.token || !isToken(t.token)) {
    out(`nothing changed: this needs your own terminal (${t?.refused ?? "not your own terminal"}).`);
    return 1;
  }
  const index = scanSkills({ home, env, project: cwd, now, previous: readIndex(root) });
  writeIndex(root, index);
  const proj = index.projects[path.resolve(cwd)] ?? [];
  out(`skills index: ${index.user.length} of yours, ${proj.length} in this project (names and descriptions only; ${indexPath(root)})`);
  out(`read: ${skillFolders({ home, env, project: cwd }).map((f) => f.dir).join(", ")}`);
  out("run `flows skills scan` again after adding a skill; `flows skills off` removes the index");
  return 0;
}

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
