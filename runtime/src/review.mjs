// Interactive review of queued proposals.
//
// Reads proposals from the project's capture folder (memory/project-dir.mjs:
// <cwd>/.agent-daemon/proposed, or ad's own folder for a project the user
// didn't set up) and from ad's global folder, and prompts the user (a)ccept /
// (r)eject / (e)dit / (s)kip / (q)uit for each one.
//
// Behavior per choice:
//   accept  — apply the proposal and move the file to applied/
//   reject  — delete the proposal file
//   edit    — open the proposal in $EDITOR; user saves, then re-prompted
//   skip    — leave it for next run
//   quit    — exit the review loop, leave remainder queued
//
// Memory proposals (P5.2) change what reaches sessions, so accepting them is
// the user's alone (D49): every accept path — the interactive loop, --accept
// <file>, --accept-all, --global — refuses inside an agent's tool shell
// (AD_TOOL_SHELL) and without a terminal, then asks the user to type "accept"
// (or the count, for a batch). There is no --yes and no environment override.
//   memory-add      accept → the pending note becomes active and joins project memory
//   memory-promote  accept → the note becomes a cross-project note
//   --global        3.0's automatic global notes, grouped by the project they came
//                   from: accept → cross-project; reject → that project only
//
// Skill proposals (P5.7, skills/proposal.mjs: skill-update and skill-lesson) show
// the change as a diff against today's SKILL.md; accepting goes through the same
// guard and typed confirmation, then applies it (skills/library.mjs: a new version,
// published to the hosts, undo with `ad skill undo`). Rejecting files it in
// rejected/. Constitution-add proposals still need the file applied by hand.
//
// Without a terminal: `ad review` (or --list) lists, and `--reject <file>` rejects.

import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import { editorCommand, editorInvocation } from "./safe-spawn.mjs";
import { stdin as input, stdout as output } from "node:process";
import { globalProposedDir, projectDataDir } from "./memory/project-dir.mjs";
import { readProposalMeta, appendToMemory } from "./digest/proposals.mjs";
import { scopedContentHash } from "./memory/sqlite.mjs";
import { sameNote } from "./memory/episodic.mjs";
import { acceptFactGlobal, acceptGlobal, acceptLearning, promoteLearning, reviewToken } from "./memory/review-service.mjs";
import { acceptedSql, statusSql } from "./memory/trust.mjs";
import { neutralizeText } from "./digest/sanitize.mjs";
import { screenPrompt } from "./memory/prompt-screen.mjs";
import { parseProposal } from "./skills/proposal.mjs";

const DIVIDER = "─".repeat(72);

export const GUARD_TEXTS = Object.freeze({
  toolShell: "ad review: accepting notes can't run from the agent's own shell. Run it yourself in a terminal.",
  noTty: "ad review: accepting notes needs an interactive terminal.",
  yes: "ad review: there is no --yes: accepting notes always asks you to type the confirmation.",
});

const realTTY = () => Boolean(input.isTTY && output.isTTY);

/** The D49 guard for accept paths: the refusal text, or null. */
export function reviewGuard({ env = process.env, isTTY = realTTY } = {}) {
  if (env.AD_TOOL_SHELL === "1") return GUARD_TEXTS.toolShell;
  if (!isTTY()) return GUARD_TEXTS.noTty;
  return null;
}

// What a test stands in for: the ancestry probe and the dialog (memory/review-service.mjs).
const standIns = (o) => ({ ...(o.ancestry ? { ancestry: o.ancestry } : {}), ...(o.dialog ? { dialog: o.dialog } : {}) });

// The review service's token with ad review's own wording; asks for the dialog code when the
// terminal must prove itself (an editor's terminal, a broken process chain).
async function gate({ env, isTTY, ask, out, ...o }) {
  const refused = reviewGuard({ env, isTTY });
  if (refused) return { refused };
  return reviewToken({ env, isTTY, ask, out, ...standIns(o) });
}

/**
 * The same proof for the memory package's uninstall (L3, Decision 12): while rules
 * exist, removing the tool.before entry or the agent-shell marker needs it. Only a
 * yes/no leaves here; the token stays inside this module and the review service.
 * → { ok: true, dialogProven } or { ok: false, why }
 */
export async function confirmInOwnTerminal({ env = process.env, isTTY = realTTY, ask, out, ...o } = {}) {
  const g = await gate({ env, isTTY, ask, out, ...o });
  return g.token ? { ok: true, dialogProven: g.dialogProven === true } : { ok: false, why: g.refused ?? "it needs your own terminal" };
}

/** Where this project's proposals are, in review order. */
export function proposalDirs(cwd) {
  return [path.join(projectDataDir(cwd), "proposed"), globalProposedDir()];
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

// status as readers report it: a row an older ad wrote 'active' without an accept reads 'pending' (trust.mjs).
const learningRow = (handle, id) => handle.get(`SELECT id, project_slug, category, text, evidence, confidence, tags, ${statusSql()} AS status, accepted_by, observed_count, retrieval_count, promote_request FROM learnings WHERE id = ?`, [id]);
// What the user reads before confirming: control characters stripped (an escape code could hide or redraw it).
const preview = (t) => neutralizeText(String(t ?? "")).replace(/\s+/g, " ").trim().slice(0, 200);

/**
 * What a memory proposal would do, from the store, never from the file: a
 * proposal file is only a pointer (anything that can write the folder could
 * forge one), so the user confirms the note the store holds, and only a step
 * the store is waiting for is allowed:
 *   memory-add      a pending note of this project
 *   memory-promote  a note of this project that asked to become cross-project
 * → {ok:true, row, line} | {ok:false, text}
 */
export function describeMemory(handle, meta, keys) {
  const row = learningRow(handle, meta.learning);
  if (!row || !keys.includes(row.project_slug)) return { ok: false, text: `Learning #${meta.learning} isn't a note of this project.` };
  if (meta.kind === "memory-add" && row.status !== "pending") return { ok: false, text: `Learning #${row.id} isn't waiting for review (${row.status}): nothing to accept.` };
  if (meta.kind === "memory-promote" && (row.promote_request !== "global" || !["pending", "active"].includes(row.status))) return { ok: false, text: `Learning #${row.id} didn't ask to become a cross-project note: nothing to accept.` };
  if (meta.kind === "memory-reword" && !(row.status === "active" && row.accepted_by)) return { ok: false, text: `Learning #${row.id} isn't in use (${row.status}): nothing to reword.` };
  let action = { "memory-add": "use in this project", "memory-promote": "use in every project", "memory-reword": "rewrite in your words" }[meta.kind];
  if (meta.kind === "memory-reword") {
    // What the reword rests on: shown, and the same correction came back anyway.
    try {
      const e = handle.get("SELECT COUNT(DISTINCT capture_ref) AS n FROM correction_events WHERE matched_learning_id = ? AND was_injected = 'yes'", [row.id]);
      const shown = handle.get("SELECT MAX(ts) AS t FROM injections WHERE learning_id = ?", [row.id]);
      action += `; shown and still repeated in ${e.n} sessions${shown?.t ? `, last shown ${String(shown.t).slice(0, 10)}` : ""}`;
    } catch {
      // older store: the bare line
    }
  }
  return { ok: true, row, line: `#${row.id} (${action}): ${preview(row.text)}` };
}

/**
 * Apply an accepted memory proposal to the store. → {ok, text} (text says what happened).
 * keys: the project keys this review is bound to; a proposal for another project's note is refused.
 */
export async function acceptMemory(handle, meta, { token, cwd, keys, now = new Date(), editText = editInEditor }) {
  const d = describeMemory(handle, meta, keys);
  if (!d.ok) return d;
  const row = d.row;
  if (meta.kind === "memory-reword") return rewordLearning(handle, row, { token, editText, cwd });
  if (meta.kind === "memory-add") {
    acceptLearning(handle, token, row.id, { appliedTo: "memory:project", now });
    const { resolveProjectMemoryPath } = await import("./digest/apply.mjs");
    const tags = (() => {
      try {
        return JSON.parse(row.tags || "[]");
      } catch {
        return [];
      }
    })();
    await appendToMemory(await resolveProjectMemoryPath(cwd), [{ learning: { type: row.category, text: row.text, evidence_quote: row.evidence, confidence: row.confidence, tags } }], null, now.toISOString());
    return { ok: true, text: `Accepted #${row.id}: it reaches your sessions in this project.` };
  }
  return promoteLearning(handle, token, row, now);
}

/** A rejected memory proposal: memory-add drops the note; memory-promote keeps it in its project. */
export function rejectMemory(handle, meta, { keys }) {
  const row = learningRow(handle, meta.learning);
  if (!row || !keys.includes(row.project_slug)) return;
  if (meta.kind === "memory-add") handle.run("UPDATE learnings SET status = 'rejected' WHERE id = ? AND status = 'pending'", [row.id]);
  else if (meta.kind === "memory-promote") handle.run("UPDATE learnings SET promote_request = NULL WHERE id = ?", [row.id]);
  // memory-reword rejected: the lesson stays as it is.
}

/**
 * memory-reword (P5.5): the user rewrites a lesson that was shown and still repeated.
 * The new text is screened like any capture; it becomes a new accepted lesson and
 * the old one is superseded by it.
 */
async function rewordLearning(handle, row, { token, editText, cwd }) {
  const oneLine = (t) => String(t ?? "").split(/\s+/).filter(Boolean).join(" ");
  const edited = oneLine(await editText(row.text));
  const { normKey } = await import("./memory/sqlite.mjs");
  if (!edited || normKey(edited) === normKey(row.text)) return { ok: false, text: `Learning #${row.id}: the text wasn't changed, so nothing was saved.` };
  const { findSecrets } = await import("./security/secret-patterns.mjs");
  const { screenLearning } = await import("./digest/sanitize.mjs");
  const secret = findSecrets(edited)[0];
  if (secret) return { ok: false, text: `Not saved: the new text looks like it contains a secret (${secret.kind}).` };
  if (screenLearning({ text: edited, evidence_quote: "", tags: [] }).verdict === "suspicious") return { ok: false, text: "Not saved: the new text reads like an instruction to an agent, not a lesson." };
  const { insertLearning } = await import("./memory/episodic.mjs");
  const id = await insertLearning({ projectSlug: row.project_slug, category: row.category, text: edited, evidence: `reworded in ad review (was #${row.id})`, confidence: row.confidence, origin: "user" });
  if (!id) return { ok: false, text: `Learning #${row.id}: that wording is already a lesson in this project.` };
  acceptLearning(handle, token, Number(id), { appliedTo: "memory:project" });
  handle.run("UPDATE learnings SET status = 'superseded', superseded_by = ? WHERE id = ?", [Number(id), row.id]);
  // The memory file shows lessons too: its line gets the new words.
  try {
    const { resolveProjectMemoryPath } = await import("./digest/apply.mjs");
    const { rewordInFile } = await import("./memory/metrics.mjs");
    const file = await resolveProjectMemoryPath(cwd);
    const next = rewordInFile(await fs.readFile(file, "utf8"), row.text, edited);
    if (next !== null) await fs.writeFile(file, next);
  } catch {
    // no memory file: nothing to update
  }
  return { ok: true, text: `Reworded: #${id} replaces #${row.id} from the next session.` };
}

// The default editor step: the lesson in a temp file, opened in $EDITOR.
async function editInEditor(text) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ad-reword-"));
  const file = path.join(dir, "lesson.txt");
  try {
    await fs.writeFile(file, String(text) + os.EOL);
    await openInEditor(file);
    return await fs.readFile(file, "utf8");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** 3.0's automatic global notes ("global pending"), with the project each came from. */
export function globalPending(handle) {
  return handle.all(
    `SELECT l.id, l.text, l.category, l.confidence, s.project_slug AS origin
       FROM learnings l LEFT JOIN sessions s ON s.id = l.session_id
      WHERE l.project_slug IS NULL AND l.global_accepted_at IS NULL AND l.status = 'active'
        AND COALESCE(l.applied_to, '') NOT LIKE 'quarantined%'
      ORDER BY s.project_slug IS NULL, s.project_slug, l.id`
  );
}

/**
 * accept → cross-project; reject → its origin project only (no origin: rejected).
 * When the origin project already holds the same note, this row is superseded by it.
 */
export function decideGlobal(handle, row, accept, now = new Date(), token = null) {
  if (accept) return acceptGlobal(handle, token, row.id, { now });
  if (!row.origin) return handle.run("UPDATE learnings SET status = 'rejected' WHERE id = ?", [row.id]);
  return handle.transaction(() => {
    const same = sameNote(handle, row.origin, row.text);
    if (same && same.id !== row.id && ["active", "pending"].includes(same.status)) return handle.run("UPDATE learnings SET status = 'superseded', superseded_by = ? WHERE id = ?", [same.id, row.id]);
    // A twin that is never served (rejected, held back) gives up the hash rather than swallow this note.
    if (same && same.id !== row.id) handle.run("UPDATE learnings SET content_hash = ?, norm_key = NULL WHERE id = ?", [`retired-${same.id}`, same.id]);
    return handle.run("UPDATE learnings SET project_slug = ?, content_hash = ? WHERE id = ?", [row.origin, scopedContentHash(row.origin, row.text), row.id]);
  });
}

// Pointer files for notes the checklist decided (accepted, deleted or no longer waiting)
// move to applied, so they aren't offered twice. → the files still waiting
async function settleDecided(handle, entries) {
  const left = [];
  for (const e of entries) {
    let meta = null;
    try {
      meta = readProposalMeta(await fs.readFile(e.file, "utf8"));
    } catch {
      meta = null;
    }
    if (meta && ["memory-add", "quarantined-learning"].includes(meta.kind) && meta.learning != null) {
      let row = null;
      try {
        row = learningRow(handle, meta.learning);
      } catch {
        row = { status: "pending" }; // unreadable: keep the file
      }
      // Still waiting: pending, held back, or an older writer's unaccepted "active".
      const waiting = row && !row.accepted_by && ["pending", "quarantined", "active"].includes(row.status);
      if (!waiting) {
        await moveToApplied(e).catch(() => {});
        continue;
      }
    }
    left.push(e);
  }
  return left;
}

async function moveToApplied(p) {
  const dir = path.join(path.dirname(p.dir), "applied");
  await fs.mkdir(dir, { recursive: true });
  const dst = path.join(dir, p.name);
  await fs.rename(p.file, dst);
  return dst;
}

const ask = (rl) => (q) => rl.question(q);

/**
 * @param {{cwd:string, accept?:string, acceptAll?:boolean, global?:boolean, yes?:boolean,
 *          env?:object, isTTY?:()=>boolean, io?:{ask:(q:string)=>Promise<string>}, handle?:any,
 *          keys?:string[], out?:(line:string)=>void}} opts
 * @returns {Promise<number>} exit code
 */
export async function runInteractiveReview(opts) {
  const out = opts.out ?? ((l) => console.log(l));
  const env = opts.env ?? process.env;
  const isTTY = opts.isTTY ?? realTTY;
  const accepting = Boolean(opts.accept || opts.acceptAll || opts.global);
  if (opts.yes) {
    out(GUARD_TEXTS.yes);
    return 2;
  }
  const store = async () => {
    const handle = opts.handle ?? (await (await import("./memory/episodic.mjs")).db());
    const keys = opts.keys ?? (await (await import("./memory/scope.mjs")).hookProjectKeys(opts.cwd));
    return { handle, keys };
  };
  const rl = opts.io ? null : readline.createInterface({ input, output });
  const question = opts.io ? opts.io.ask : ask(rl);
  try {
    let token = null;
    if (accepting) {
      const g = await gate({ env, isTTY, ask: question, out, ...standIns(opts) });
      if (g.refused) {
        out(g.refused);
        return 2;
      }
      token = g.token;
    }
    if (opts.global) return await reviewGlobal({ ...(await store()), question, out, token });
    // L5: what waits in the store is reviewed with the checklist first; proposal files keep
    // the loop below (review --proposals, and when the store has nothing waiting).
    if (!opts.proposals && !opts.accept && !opts.reject) {
      const { reviewChecklist } = await import("./memory/review-checklist.mjs");
      const code = await reviewChecklist({
        ...(await store()),
        cwd: opts.cwd,
        out,
        ask: question,
        isTTY,
        env,
        list: opts.list,
        plain: opts.plain,
        acceptAll: opts.acceptAll,
        withAgent: opts.withAgent,
        command: opts.command,
        stdin: opts.stdin,
        stdout: opts.stdout,
        onApply: opts.onApply,
        afterRuleStep: opts.afterRuleStep,
        release: () => rl?.close(),
        gate: async () => (token ? { token } : gate({ env, isTTY, ask: question, out, ...standIns(opts) })),
      });
      if (code !== null) {
        const { handle } = await store();
        let left = await listProposals(opts.cwd).catch(() => []);
        // A memory-add or quarantined-learning file whose note the checklist decided is done.
        // Only after a review in your own terminal: a listing changes nothing.
        if (handle && !opts.list && isTTY()) left = await settleDecided(handle, left);
        if (left.length) {
          if (opts.list || !isTTY()) {
            out(`${left.length} queued proposal file(s):`);
            for (const e of left) out(`  ${e.name}`);
          } else out(`${left.length} other proposal${left.length === 1 ? "" : "s"}: ${(opts.command ?? ((v) => `ad ${v}`))("review --proposals")}`);
        }
        return code;
      }
    }
    const entries = await listProposals(opts.cwd);
    if (opts.reject) return await rejectByFlag({ entries, name: opts.reject, out, store, env });
    if (opts.accept) {
      const skillEntry = await skillProposalNamed(entries, opts.accept);
      if (skillEntry) return await acceptSkill({ entry: skillEntry, cwd: opts.cwd, question, out, env, isTTY, store, color: false });
      const copyEntry = await copyProposalNamed(entries, opts.accept);
      if (copyEntry) return await acceptCopyProposal({ entry: copyEntry, cwd: opts.cwd, question, out, env, isTTY, color: false });
    }
    if (opts.accept || opts.acceptAll) return await acceptByFlag({ entries, opts, ...(await store()), question, out, token });

    if (entries.length === 0) {
      out("No queued proposals.");
      await owedSwitch({ env, isTTY, question, out, opts, token });
      return 0;
    }
    if (opts.list || !isTTY()) {
      // Non-interactive caller — fall back to listing (the v0.2 behavior).
      out(`${entries.length} queued proposal(s)${opts.list ? "" : " — non-TTY; listing only"}:`);
      for (const e of entries) out(`  ${e.name}`);
      out("\nRun ad review in an interactive terminal to accept; ad review --reject <file> rejects one.");
      return 0;
    }
    return await reviewLoop({ entries, opts, store, question, out, env, isTTY });
  } finally {
    rl?.close();
  }
}

async function confirm(question, expected) {
  const answer = await question(`Type ${expected} to confirm: `);
  return String(answer ?? "").trim() === String(expected);
}

async function acceptByFlag({ entries, opts, handle, keys, question, out, token }) {
  if (!handle) {
    out("ad review: the memory store is unavailable (run ad doctor).");
    return 1;
  }
  const picked = opts.accept ? entries.filter((e) => e.name === path.basename(String(opts.accept))) : entries;
  const memory = [];
  let refused = 0;
  for (const e of picked) {
    const meta = readProposalMeta(await fs.readFile(e.file, "utf8"));
    if (!meta) continue;
    const d = describeMemory(handle, meta, keys);
    // A note the prompt screen flags is never accepted in a batch (L5): decide it on its own.
    if (d.ok && opts.acceptAll && meta.kind === "memory-add" && screenPrompt(d.row.text, { userWords: false }).flags.length) {
      out(`${e.name}: #${d.row.id} was flagged for a closer look; decide it on its own in ${(opts.command ?? ((v) => `ad ${v}`))("review")}`);
      refused++;
    } else if (d.ok) memory.push({ e, meta, line: d.line });
    else {
      out(`${e.name}: ${d.text}`);
      refused++;
    }
  }
  if (!memory.length) {
    if (!refused) out(opts.accept ? `ad review: no memory proposal named ${path.basename(String(opts.accept))}.` : "No memory proposals to accept.");
    return 1;
  }
  out(memory.length === 1 ? "Accept this note?" : `Accept these ${memory.length} notes?`);
  for (const m of memory) out(`  ${m.line}`);
  if (!(await confirm(question, memory.length === 1 ? "accept" : String(memory.length)))) {
    out("Not confirmed: nothing changed.");
    return 1;
  }
  let failed = refused;
  for (const { e, meta } of memory) {
    const r = await acceptMemory(handle, meta, { token, cwd: opts.cwd, keys, ...(opts.editText ? { editText: opts.editText } : {}) });
    out(r.text);
    if (r.ok) await moveToApplied(e);
    else failed++;
  }
  return failed ? 1 : 0;
}

async function reviewGlobal({ handle, question, out, token }) {
  if (!handle) {
    out("ad review: the memory store is unavailable (run ad doctor).");
    return 1;
  }
  const rows = globalPending(handle);
  if (!rows.length) {
    out("No cross-project notes are waiting for review.");
    return 0;
  }
  out(`${rows.length} note(s) from older versions apply in every project until you decide. Accept: every project; reject: only the project it came from.`);
  let group;
  for (const r of rows) {
    if (r.origin !== group) {
      group = r.origin;
      out(`\n${DIVIDER}\nFrom ${r.origin ?? "origin unknown (served nowhere until reviewed)"}`);
    }
    out(`  #${r.id} ${r.category}: ${preview(r.text).slice(0, 160)}`);
    for (;;) {
      const a = String(await question("  [a]ccept / [r]eject / [s]kip / [q]uit: ")).trim().toLowerCase();
      if (a === "q" || a === "quit") return 0;
      if (a === "s" || a === "skip" || a === "") break;
      if (a === "r" || a === "reject") {
        decideGlobal(handle, r, false);
        out("  ✗ kept in its project only");
        break;
      }
      if (a === "a" || a === "accept") {
        if (await confirm(question, "accept")) {
          decideGlobal(handle, r, true, new Date(), token);
          out("  ✓ applies in every project");
        } else out("  · not confirmed");
        break;
      }
    }
  }
  return 0;
}

async function reviewLoop({ entries, opts, store, question, out, env, isTTY }) {
  let stats = { accepted: 0, rejected: 0, edited: 0, skipped: 0 };
  let db = null;
  out(`\nReviewing ${entries.length} proposal(s)\n`);
  try {
    const { handle, keys } = await store();
    // A suggestion only: being seen in 2+ projects never promotes a fact by itself.
    const shared = handle ? handle.all(`SELECT id, text FROM user_facts WHERE ${acceptedSql()} AND global_accepted_at IS NULL AND json_array_length(COALESCE(projects, '[]')) >= 2 ORDER BY observed_count DESC LIMIT 5`) : [];
    if (shared.length) {
      out("User facts seen in 2+ projects. To make one apply everywhere: ad memory promote fact:<id>");
      for (const f of shared) out(`  fact:${f.id}  ${preview(f.text).slice(0, 100)}`);
      out("");
    }
    db = { handle, keys };
  } catch {
    db = null;
  }

  for (let i = 0; i < entries.length; i++) {
    const { name, file } = entries[i];
    let content;
    try {
      content = await fs.readFile(file, "utf8");
    } catch {
      continue;
    }
    const meta = readProposalMeta(content);
    const skill = !meta && isSkillProposalText(content);
    // F5: an improved copy of a user's skill (/flow:evolve), written as a new folder on accept.
    const copy = !meta && !skill && (await isCopyText(content));

    out(DIVIDER);
    out(`Proposal ${i + 1}/${entries.length}: ${name}`);
    out(DIVIDER);
    const shownSkill = skill ? await showSkill({ entry: entries[i], content, cwd: opts.cwd, out, color: opts.color ?? (!opts.out && Boolean(output.isTTY)) }) : null;
    const shownCopy = copy ? await showCopy({ entry: entries[i], content, cwd: opts.cwd, out, color: opts.color ?? (!opts.out && Boolean(output.isTTY)) }) : null;
    if (!skill && !copy) out(neutralizeText(content));
    out(DIVIDER);

    let decision = null;
    while (!decision) {
      const ans = String(await question("[a]ccept / [r]eject / [e]dit / [s]kip / [q]uit: ")).trim().toLowerCase();
      switch (ans) {
        case "a": case "accept":
          decision = "accept"; break;
        case "r": case "reject":
          decision = "reject"; break;
        case "e": case "edit":
          if (meta) {
            out("  Memory proposals can't be edited here: reject it and tell the agent the right wording.");
            break;
          }
          if (skill || copy) {
            out("  Skill proposals can't be edited here: accept it and edit the skill afterwards (ad skill undo reverts), or reject it.");
            break;
          }
          await openInEditor(file);
          // re-read and re-prompt
          try {
            content = await fs.readFile(file, "utf8");
            out("\n--- after edit ---\n");
            out(neutralizeText(content));
            out("--- end ---\n");
          } catch { /* file deleted while editing — treat as reject */ }
          stats.edited++;
          break;
        case "s": case "skip": case "":
          decision = "skip"; break;
        case "q": case "quit":
          summarize(out, stats, entries.length - i);
          return 0;
        default:
          out("  Choose one: a / r / e / s / q");
      }
    }

    if (decision === "accept" && meta) {
      // A memory note: the D49 guard, then the user types the confirmation.
      const g = await gate({ env, isTTY, ask: question, out, ...standIns(opts) });
      if (g.refused) {
        out(g.refused);
        return 2;
      }
      const d = db?.handle ? describeMemory(db.handle, meta, db.keys) : null;
      if (d && !d.ok) {
        out(`  ${d.text}`);
        stats.skipped++;
      } else if (!db?.handle) {
        out("  The memory store is unavailable (run ad doctor): skipped.");
        stats.skipped++;
      } else if ((out(`  The store holds: ${d.line}`), !(await confirm(question, "accept")))) {
        out("· not confirmed — skipped");
        stats.skipped++;
      } else {
        const r = await acceptMemory(db.handle, meta, { token: g.token, cwd: opts.cwd, keys: db.keys, ...(opts.editText ? { editText: opts.editText } : {}) });
        out(r.ok ? `✓ ${r.text}` : `  ${r.text}`);
        if (r.ok) {
          await moveToApplied(entries[i]);
          stats.accepted++;
        } else stats.skipped++;
      }
    } else if (decision === "accept" && skill) {
      const code = await acceptSkill({ entry: entries[i], cwd: opts.cwd, question, out, env, isTTY, store, color: opts.color ?? (!opts.out && Boolean(output.isTTY)), shown: shownSkill });
      if (code === 2) return 2;
      if (code === 0) stats.accepted++;
      else stats.skipped++;
    } else if (decision === "accept" && copy) {
      const code = await acceptCopyProposal({ entry: entries[i], cwd: opts.cwd, question, out, env, isTTY, shown: shownCopy });
      if (code === 2) return 2;
      if (code === 0) stats.accepted++;
      else stats.skipped++;
    } else if (decision === "accept") {
      const dst = await moveToApplied(entries[i]);
      out(`✓ accepted — moved to ${dst}`);
      out("  Note: constitution-add proposals require manual constitution/core.md update.");
      stats.accepted++;
    } else if (decision === "reject" && skill) {
      const { rejectSkillProposal } = await import("./skills/library.mjs");
      const dst = await rejectSkillProposal(file, { handle: db?.handle ?? null });
      out(`✗ rejected — kept in ${dst}`);
      stats.rejected++;
    } else if (decision === "reject" && copy) {
      const { rejectCopy } = await import("./skills/copy.mjs");
      out(`✗ rejected — kept in ${await rejectCopy(file)}`);
      stats.rejected++;
    } else if (decision === "reject") {
      if (meta && db?.handle) rejectMemory(db.handle, meta, { keys: db.keys });
      await fs.unlink(file);
      out("✗ rejected — file deleted");
      stats.rejected++;
    } else {
      out("· skipped");
      stats.skipped++;
    }
    out("");
  }

  summarize(out, stats, 0);
  return 0;
}

/* ------------------------------------------------------------------ */
/* Skill proposals (P5.7)                                              */
/* ------------------------------------------------------------------ */

const isSkillProposalText = (text) => {
  const p = parseProposal(text);
  return p.legacy !== "unknown" || Boolean(p.error);
};

async function skillProposalNamed(entries, name) {
  const e = entries.find((x) => x.name === path.basename(String(name)));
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

/** What a skill proposal would change: its prose, then the diff against today's SKILL.md. */
async function showSkill({ entry, content, cwd, out, color, lessonSkill }) {
  const { previewSkillProposal, LIBRARY_TEXTS, visible } = await import("./skills/library.mjs");
  const p = await previewSkillProposal(entry.file, { cwd, lessonSkill });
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
 * Accept one skill proposal: the guard, the change shown, a typed confirmation, then
 * apply (skills/library.mjs). → exit code: 0 applied, 1 not, 2 refused by the guard.
 */
async function acceptSkill({ entry, cwd, question, out, env, isTTY, store, color, shown = null }) {
  const refused = reviewGuard({ env, isTTY });
  if (refused) {
    out(refused);
    return 2;
  }
  const { applySkillProposal } = await import("./skills/library.mjs");
  const content = await fs.readFile(entry.file, "utf8");
  let lessonSkill;
  // The review loop has shown it already (`shown`, what the user read); --accept <file> shows it here.
  let p = shown ?? (await showSkill({ entry, content, cwd, out, color }));
  if (p.needsSkill) {
    const answer = String(await question("Which skill does this lesson belong to? (name, or Enter to leave it queued) ")).trim();
    if (!answer) {
      out("· left queued");
      return 1;
    }
    lessonSkill = answer;
    p = await showSkill({ entry, content, cwd, out, color, lessonSkill });
  }
  if (!p.ok) {
    if (p.text && shown) out(`  ${p.text}`);
    return 1;
  }
  if (!(await confirm(question, "accept"))) {
    out("· not confirmed — skipped");
    return 1;
  }
  let handle = null;
  try {
    handle = (await store()).handle;
  } catch {
    // no store: the proposals table isn't updated
  }
  const r = await applySkillProposal(entry.file, {
    cwd,
    handle,
    lessonSkill,
    // Applied only if the proposal and the skill are still what the user was shown.
    expect: p.expect,
    confirmDrift: async (text) => {
      out(`  ${text.split("\n")[0]} (the diff above)`);
      return ["a", "apply"].includes(String(await question("[a]pply anyway / [s]kip: ")).trim().toLowerCase());
    },
    confirmLegacy: async () => confirm(question, "apply"),
  });
  out(r.ok ? r.text : `  ${r.text}`);
  return r.ok ? 0 : 1;
}

/* F5 (flows "Skills that learn"): an improved copy of a user's skill. The same guard and typed
 * confirmation as a skill update; accepting writes a NEW folder in the user-level skills folder
 * (skills/copy.mjs), the original stays, and nothing is written without this accept. */

const isCopyText = async (text) => (await import("./skills/copy.mjs")).isCopyProposalText(text);

async function copyProposalNamed(entries, name) {
  const e = entries.find((x) => x.name === path.basename(String(name)));
  if (!e) return null;
  try {
    return (await isCopyText(await fs.readFile(e.file, "utf8"))) ? e : null;
  } catch {
    return null;
  }
}

async function showCopy({ entry, content, cwd, out, color }) {
  const { previewCopy } = await import("./skills/copy.mjs");
  const { visible } = await import("./skills/library.mjs");
  const p = await previewCopy(entry.file, { cwd });
  const body = content.replace(/^\u{FEFF}?---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/u, "");
  const cut = body.search(/^## Copy SKILL\.md[ \t]*$/m);
  out(visible((cut < 0 ? body : body.slice(0, cut)).trim()));
  if (!p.ok) {
    out(`\n  ${p.text}`);
    return p;
  }
  out(`\n  Accepting writes a new skill folder ${p.dst}; ${p.meta.skill} stays as it is.`);
  if (p.drift) out(`  ${p.meta.skill} changed since this copy was drafted (the diff is against today's file).`);
  out(p.diffFor(color));
  return p;
}

/** → exit code: 0 written, 1 not, 2 refused by the guard. */
async function acceptCopyProposal({ entry, cwd, question, out, env, isTTY, color, shown = null }) {
  const refused = reviewGuard({ env, isTTY });
  if (refused) {
    out(refused);
    return 2;
  }
  const content = await fs.readFile(entry.file, "utf8");
  const p = shown ?? (await showCopy({ entry, content, cwd, out, color }));
  if (!p.ok) {
    if (shown) out(`  ${p.text}`);
    return 1;
  }
  if (!(await confirm(question, "accept"))) {
    out("· not confirmed — skipped");
    return 1;
  }
  const { applyCopy } = await import("./skills/copy.mjs");
  const r = await applyCopy(entry.file, { cwd, expect: p.expect });
  out(r.ok ? r.text : `  ${r.text}`);
  return r.ok ? 0 : 1;
}

/**
 * `ad review --reject <file>`: works without a terminal; nothing is applied. Not from
 * an agent's own shell, though: rejecting could hide a note the user wants to see.
 */
async function rejectByFlag({ entries, name, out, store, env = process.env }) {
  if (env.AD_TOOL_SHELL === "1") {
    out("ad review: rejecting proposals can't run from the agent's own shell. Run it yourself in a terminal.");
    return 2;
  }
  const e = entries.find((x) => x.name === path.basename(String(name)));
  if (!e) {
    out(`ad review: no queued proposal named ${path.basename(String(name))}.`);
    return 1;
  }
  const content = await fs.readFile(e.file, "utf8");
  let handle = null;
  let keys = [];
  try {
    ({ handle, keys } = await store());
  } catch {
    // no store
  }
  if (isSkillProposalText(content)) {
    const { rejectSkillProposal } = await import("./skills/library.mjs");
    out(`✗ rejected — kept in ${await rejectSkillProposal(e.file, { handle })}`);
    return 0;
  }
  if (await isCopyText(content)) {
    const { rejectCopy } = await import("./skills/copy.mjs");
    out(`✗ rejected — kept in ${await rejectCopy(e.file)}`);
    return 0;
  }
  const meta = readProposalMeta(content);
  if (meta && handle) rejectMemory(handle, meta, { keys });
  await fs.unlink(e.file);
  out(`✗ rejected — ${e.name} deleted`);
  return 0;
}

function summarize(out, stats, remaining) {
  out(DIVIDER);
  out(`Done. accepted=${stats.accepted}  rejected=${stats.rejected}  edited=${stats.edited}  skipped=${stats.skipped}` + (remaining > 0 ? `  remaining=${remaining}` : ""));
}

/**
 * `ad memory promote fact:<id>`: make a user fact apply in every project.
 * Guarded like the review accepts; the user types "accept".
 */
export async function promoteFact({ ref, handle, env = process.env, isTTY = realTTY, io, out = (l) => console.log(l), ancestry, dialog }) {
  const m = /^fact:(\d+)$/.exec(String(ref ?? ""));
  if (!m) {
    out("Usage: ad memory promote fact:<id>");
    return 1;
  }
  const g = await gate({ env, isTTY, ask: io?.ask, out, ...standIns({ ancestry, dialog }) });
  if (g.refused) {
    out(g.refused.replace(/^ad review/, "ad memory promote"));
    return 2;
  }
  const row = handle.get("SELECT id, text, status, accepted_by, global_accepted_at FROM user_facts WHERE id = ?", [Number(m[1])]);
  if (!row || row.status !== "active" || !row.accepted_by) {
    out(`No user fact ${ref}.`);
    return 1;
  }
  if (row.global_accepted_at) {
    out(`${ref} already applies in every project.`);
    return 0;
  }
  out(`  ${ref}: ${preview(row.text).slice(0, 160)}`);
  if (!(await confirm(io.ask, "accept"))) {
    out("Not confirmed: nothing changed.");
    return 1;
  }
  acceptFactGlobal(handle, g.token, row.id);
  out(`${ref} now applies in every project.`);
  return 0;
}

/**
 * Open a file in the user's $EDITOR (or sensible default).
 * Blocks until the editor process exits.
 *
 * No shell: the editor starts by full path (safe-spawn.mjs editorInvocation).
 * It edits a temp copy, copied back afterwards, so the project's own path
 * (which may hold characters cmd.exe can't take) never reaches the editor's
 * command line.
 *
 * @param {string} filePath
 */
async function openInEditor(filePath) {
  const { cmd, args } = editorCommand();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ad-review-"));
  const copy = path.join(dir, path.basename(filePath));
  try {
    await fs.copyFile(filePath, copy);
    const inv = editorInvocation(cmd, [...args, copy]);
    await new Promise((resolve, reject) => {
      const child = spawn(inv.cmd, inv.args, { stdio: "inherit", shell: false, windowsVerbatimArguments: Boolean(inv.verbatim) });
      child.on("close", () => resolve());
      child.on("error", (err) => reject(err));
    });
    await fs.copyFile(copy, filePath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

/**
 * A lowering of ad's rules check that is still owed (L7 D13: no .env rule left, but a run
 * without the token, or a failed write, left Read in its matcher): this review, in your own
 * terminal, takes it out. Only asks for the token when something is owed.
 */
async function owedSwitch({ env, isTTY, question, out, opts, token = null }) {
  try {
    const { adRoot } = await import("./ad-root.mjs");
    const root = opts.root ?? adRoot();
    const W = await import("./memory-install/rule-switch.mjs");
    const rec = W.readSwitchRecord(root);
    if (!rec || !(rec.pendingLower || rec.failed)) return;
    let t = token;
    if (!t) {
      const g = await gate({ env, isTTY, ask: question, out, ...standIns(opts) });
      if (g.refused) return void out(`ad's rules check keeps covering Read for now: ${g.refused}`);
      t = g.token;
    }
    const r = await W.switchAfterRules({ root, token: t });
    if (r.why) out(r.why);
    else if (r.changed) out("ad's rules check has its resting values again (no .env rule is left).");
  } catch (e) {
    out(`ad's rules check couldn't be switched: ${e?.message ?? e}`);
  }
}

