// ad's half of `ad review` (B1 stage 5d). The memory package runs the review
// (createMemory().review.interactive): memory notes, rules, held notes, proposal files.
// Skill proposals are ad's: the package hands each one to onSkillProposal, which shows the
// change (prose, diff, warnings), asks the user, and returns the decision with an `apply`.
// The package then asks for the review token in the user's own terminal and only with it
// runs apply, which changes the skill library (skills/library.mjs) and records the decision
// through proposals.resolve(token, …). Nothing here issues, passes or fakes a token, and no
// TTY flag is handed through: the gates read the real process.

import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { adRoot } from "../ad-root.mjs";
import { memory } from "../memory-api.mjs";
import { parseProposal } from "./proposal.mjs";

/** Where this project's proposals are, in review order (the package reviews the same folders). */
export function proposalDirs(cwd) {
  return [path.join(memory().projects.dataDir(cwd), "proposed"), path.join(adRoot(), "proposed", "_global")];
}

/** Every queued proposal of this project and ad's global folder: [{ name, file, dir }]. */
export async function listProposals(cwd) {
  const out = [];
  for (const dir of proposalDirs(cwd)) {
    let names = [];
    try {
      names = (await fs.readdir(dir)).filter((e) => e.endsWith(".md") || e.endsWith(".diff")).sort();
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
    for (const name of names) out.push({ name, file: path.join(dir, name), dir });
  }
  return out;
}

/** A skill proposal: ad's format v1 (a damaged one too) or one of ad's older formats. */
export const isSkillProposalText = (text) => {
  const p = parseProposal(text);
  return p.legacy !== "unknown" || Boolean(p.error);
};

/** The queued skill proposal named `name`, or null. */
export async function skillProposalNamed(cwd, name) {
  const e = (await listProposals(cwd)).find((x) => x.name === path.basename(String(name)));
  if (!e) return null;
  try {
    return isSkillProposalText(await fs.readFile(e.file, "utf8")) ? e : null;
  } catch {
    return null;
  }
}

// The prose of a v1 proposal (what it is and why), up to its fenced payload.
function proseOf(content) {
  const body = content.replace(/^\u{FEFF}?---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/u, "");
  const cut = body.search(/^## (Proposed SKILL\.md|Lesson)[ \t]*$/m);
  return (cut < 0 ? body : body.slice(0, cut)).trim();
}

async function confirm(question, expected) {
  const answer = await question(`Type ${expected} to confirm: `);
  return String(answer ?? "").trim() === String(expected);
}

/** What a skill proposal would change: its prose, then the diff against today's SKILL.md. */
export async function showSkill({ file, content, cwd, out, color, lessonSkill }) {
  const { previewSkillProposal, LIBRARY_TEXTS, visible } = await import("./library.mjs");
  const p = await previewSkillProposal(file, { cwd, lessonSkill });
  const parsed = parseProposal(content);
  if (!p.ok && !p.needsSkill) {
    out(visible(content));
    out(`\n  ${p.text}`);
    return p;
  }
  out(visible(proseOf(content)));
  if (p.needsSkill) {
    out(`\n  Lesson: ${visible(parsed.body ?? "")}`);
    out(`  ${p.text}`);
    return p;
  }
  out("");
  if (p.legacy) out("  This proposal is in an older format: ad applies it after a second confirmation.");
  if (p.drift) out(`  ${LIBRARY_TEXTS.drift(p.name)}`);
  for (const w of p.warnings) out(`  ⚠ ${visible(w)}`);
  out(p.diffFor(color));
  return p;
}

/**
 * The decision recorder skills/library.mjs calls once a proposal is resolved: the row goes
 * in through the package's API (record queued, then resolve with the review token).
 */
export function decisionRecorder(token) {
  return async ({ kind, title, diff, run, status }) => {
    try {
      const m = memory();
      const id = await m.proposals.record({ kind, title, description: null, diff: diff ?? null, sourceRunId: run ?? null });
      if (id != null && token) await m.proposals.resolve(token, id, { status });
    } catch {
      // no store (or a refused token): the filed proposal is the record
    }
  };
}

/**
 * onSkillProposal for review.interactive: shows the proposal, asks, and returns
 * { decision, apply } (or "skip"). `question` must be the same `ask` the review uses.
 * The review itself asks the user to type the decision and takes the token, then moves the
 * file (accept: to applied/; reject: deleted, put back if apply throws) before apply runs,
 * so apply works on where the file is then. `typed`: ad asks for the typed accept itself
 * (`ad review --accept <file>`, where no package review runs).
 */
export function skillProposalHandler({ cwd, question, out, color = false, typed = false }) {
  return async ({ file, content }) => {
    let p = await showSkill({ file, content, cwd, out, color });
    let decision = null;
    while (!decision) {
      const ans = String(await question("[a]ccept / [r]eject / [s]kip: ")).trim().toLowerCase();
      if (["a", "accept"].includes(ans)) decision = "accept";
      else if (["r", "reject"].includes(ans)) decision = "reject";
      else if (["s", "skip", "", "q", "quit"].includes(ans)) decision = "skip";
      else if (["e", "edit"].includes(ans)) out("  Skill proposals can't be edited here: accept it and edit the skill afterwards (ad skill undo reverts), or reject it.");
      else out("  Choose one: a / r / s");
    }
    if (decision === "skip") return "skip";
    if (decision === "reject") {
      return {
        decision,
        apply: async ({ token }) => {
          const { rejectSkillProposal } = await import("./library.mjs");
          // The review deleted it from the queue: filed in rejected/ from what the user read.
          if (!existsSync(file)) await fs.writeFile(file, content);
          out(`✗ rejected — kept in ${await rejectSkillProposal(file, { recordDecision: decisionRecorder(token) })}`);
        },
      };
    }
    let lessonSkill;
    if (p.needsSkill) {
      const answer = String(await question("Which skill does this lesson belong to? (name, or Enter to leave it queued) ")).trim();
      if (!answer) return { decision: "skip", note: "left queued" };
      lessonSkill = answer;
      p = await showSkill({ file, content, cwd, out, color, lessonSkill });
    }
    if (!p.ok) return { decision: "skip", note: p.text };
    if (typed && !(await confirm(question, "accept"))) return { decision: "skip", note: "not confirmed" };
    return {
      decision,
      apply: async ({ token }) => {
        const { applySkillProposal } = await import("./library.mjs");
        // The review has moved it to applied/ already (ad's --accept leaves it in place).
        const applied = path.join(path.dirname(path.dirname(file)), "applied", path.basename(file));
        const at = existsSync(file) ? file : applied;
        const r = await applySkillProposal(at, {
          cwd,
          lessonSkill,
          // Applied only if the proposal and the skill are still what the user was shown.
          expect: p.expect,
          // The review moves the file to applied/ next: the outcome is written in place.
          fileInPlace: true,
          recordDecision: decisionRecorder(token),
          confirmDrift: async (text) => {
            out(`  ${text.split("\n")[0]} (the diff above)`);
            return ["a", "apply"].includes(String(await question("[a]pply anyway / [s]kip: ")).trim().toLowerCase());
          },
          confirmLegacy: async () => confirm(question, "apply"),
        });
        if (!r.ok) throw new Error(r.text);
        out(r.text);
      },
    };
  };
}

/**
 * `ad review --reject <skill file>`: works without a terminal (nothing is applied), never
 * from an agent's own shell. The file goes to rejected/; without a review token the
 * proposals table isn't written (the filed proposal is the record).
 */
export async function rejectSkillByFlag(entry, { out, env = process.env }) {
  if (env.AD_TOOL_SHELL === "1" || process.env.AD_TOOL_SHELL === "1") {
    out("ad review: rejecting proposals can't run from the agent's own shell. Run it yourself in a terminal.");
    return 2;
  }
  const { rejectSkillProposal } = await import("./library.mjs");
  out(`✗ rejected — kept in ${await rejectSkillProposal(entry.file)}`);
  return 0;
}

/**
 * `ad review --accept <skill file>`: the package leaves skill proposals to ad, so ad asks
 * for the review token itself (memory().review.token: the user's own terminal only).
 */
export async function acceptSkillByFlag(entry, { cwd, question, out }) {
  const m = memory();
  const refused = m.review.guard();
  if (refused) {
    out(refused);
    return 2;
  }
  const content = await fs.readFile(entry.file, "utf8");
  const said = await skillProposalHandler({ cwd, question: async (q) => (/^\[a\]ccept/.test(q) ? "a" : question(q)), out, typed: true })({ name: entry.name, file: entry.file, content });
  if (!said || said === "skip" || said.decision !== "accept") {
    if (said?.note) out(`· ${said.note} — left queued`);
    return 1;
  }
  const g = await m.review.token({ ask: question, out });
  if (g?.refused || !g?.token) {
    out(g?.refused ?? "· no review token — left queued");
    return 2;
  }
  try {
    await said.apply({ decision: "accept", token: g.token });
  } catch (e) {
    out(`  ${e.message}`);
    return 1;
  }
  // The package's review moves an accepted file; here ad does (the outcome is already in it).
  const dst = path.join(path.dirname(entry.dir), "applied", entry.name);
  await fs.mkdir(path.dirname(dst), { recursive: true });
  await fs.rename(entry.file, dst);
  return 0;
}
