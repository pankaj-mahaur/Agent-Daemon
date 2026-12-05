// F5 "Skills that learn": /flow:evolve's proposals and their accept. A proposal is an improved
// copy of one of the user's own skills, drafted by the agent from the skill's flows evidence
// (memory/flow-skills.mjs). Three rules:
//   1. Proposing writes only a proposal file into ad's review queue (the global proposed folder);
//      no skill folder is touched. The same review gate as every skill proposal decides it
//      (review.mjs: the D49 guard refuses the agent's own shell and a non-terminal, the user
//      reads the whole copy and types `accept`).
//   2. An accepted proposal is written as a NEW skill folder <skill>-v<n> in the user-level
//      skills folder of the host (~/.claude/skills or ~/.agents/skills). The original is never
//      edited, and an existing folder is never overwritten.
//   3. Never into a plugin cache (or a plugin's marketplace or data folder), and never into a
//      repo: a user-level folder that resolves into the project is refused. A repo copy would
//      need D7's conditions (opt-in per file, marker-bounded, dry-run, TTY-only, rules.lock),
//      which F5 doesn't offer.
//
// Proposal file (its own format, so the skill-update parser never mistakes it for one):
//   ---
//   ad-skill-copy: 1
//   skill: <the user's skill>    copy: <skill>-v<n>    host: claude-code|codex
//   base-sha256: <the skill's SKILL.md>   new-sha256: <the copy's SKILL.md>
//   evidence: <the flow-skill summary line>   created: <ISO time>
//   ---
//   # Proposed new copy of <skill>: <copy>
//   <evidence lines>
//   ## Copy SKILL.md
//   <N backticks>markdown … <N backticks>

import fs from "node:fs/promises";
import { existsSync, readFileSync, realpathSync, lstatSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isSkillName, skillSha } from "./proposal.mjs";
import { addedHiddenChars, repeatedFrontmatterKey, visible } from "./library.mjs";
import { parseFrontmatter, unquote, validateSkill } from "../skill-lint.mjs";
import { findSecrets } from "../security/secret-patterns.mjs";
import { unifiedDiff } from "../text-diff.mjs";

export const COPY_HOSTS = Object.freeze(["claude-code", "codex"]);
export const MAX_COPY_BYTES = 64 * 1024;
const KEYS = ["ad-skill-copy", "skill", "copy", "host", "base-sha256", "new-sha256", "evidence", "created"];
const HEADING = "## Copy SKILL.md";

export const COPY_TEXTS = Object.freeze({
  damaged: "This skill-copy proposal is damaged (its content doesn't match its checksum).",
  badName: "This skill-copy proposal names a skill that isn't a valid skill name.",
  exists: (dst) => `Not written: ${dst} already exists (a copy never overwrites a folder).`,
  pluginCache: (dst) => `Not written: ${dst} is inside a plugin cache, which is never edited.`,
  inRepo: (dst) => `Not written: ${dst} resolves into the project, and a repo copy needs D7's conditions (not offered here).`,
  noSkill: (name) => `No user skill named ${name} (looked in the project's .claude/skills and the user-level folders).`,
  sameName: (copy) => `Not written: the copy's frontmatter name must be ${copy} (its folder's name).`,
  same: "The proposed copy is the same as the skill: nothing to propose.",
  noEvidence: (name) => `No finished flows run used ${name} yet: /flow:evolve needs evidence first.`,
  lint: (m) => `Not written: the copy fails lint: ${m}`,
  hidden: (codes) => `Not written: the copy adds characters a terminal doesn't show (${codes}).`,
  secret: (kind) => `Not written: the copy looks like it contains a secret (${kind}).`,
  tooBig: `Not written: the copy is over ${MAX_COPY_BYTES} bytes.`,
  changed: "The proposal changed while you were reading it, so nothing was written. Run ad review again.",
});

const homeDir = (env = process.env) => env.HOME || env.USERPROFILE || os.homedir();

/** The user-level skills folder a host loads: never a plugin cache, never a repo. */
export function userSkillsRoot(host = "claude-code", { home = homeDir() } = {}) {
  if (!COPY_HOSTS.includes(host)) throw new Error(`unknown host: ${host}`);
  return host === "codex" ? path.join(home, ".agents", "skills") : path.join(home, ".claude", "skills");
}

/** Where a user's skill lives (read-only source): the project's .claude/skills, then the user-level folders. */
export function findUserSkill(name, { cwd = null, home = homeDir() } = {}) {
  if (!isSkillName(name)) return null;
  const dirs = [...(cwd ? [path.join(cwd, ".claude", "skills", name)] : []), path.join(home, ".claude", "skills", name), path.join(home, ".agents", "skills", name)];
  for (const dir of dirs) {
    const file = path.join(dir, "SKILL.md");
    if (!existsSync(file)) continue;
    // A link into a plugin cache is that plugin's skill, not the user's.
    if (isPluginCache(realOr(dir))) continue;
    return { dir, file, text: readFileSync(file, "utf8") };
  }
  return null;
}

const realOr = (p) => {
  // The nearest existing parent's real path, plus the rest: a not-yet-made folder still resolves.
  const rest = [];
  let cur = path.resolve(p);
  for (;;) {
    try {
      return path.join(realpathSync(cur), ...rest.reverse());
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(p);
      rest.push(path.basename(cur));
      cur = up;
    }
  }
};
const norm = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
const inside = (child, parent) => {
  const rel = path.relative(norm(parent), norm(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** A plugin cache, marketplace or plugin data folder (Claude Code's or Codex's). */
export function isPluginCache(p) {
  return /[\\/]plugins[\\/](?:cache|marketplaces|data)(?:[\\/]|$)/i.test(String(p)) || /[\\/]\.codex[\\/]plugins(?:[\\/]|$)/i.test(String(p));
}

function repoTop(cwd) {
  let cur = path.resolve(cwd);
  for (;;) {
    if (existsSync(path.join(cur, ".git"))) return cur;
    const up = path.dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

/**
 * The folder an accepted copy goes to, or why it can't. The checks use real paths, so a
 * user-level folder linked into a plugin cache or the project is caught.
 * → { ok:true, dst } | { ok:false, text }
 */
export function copyDestination(copy, { host = "claude-code", home = homeDir(), cwd = null } = {}) {
  if (!isSkillName(copy)) return { ok: false, text: COPY_TEXTS.badName };
  const root = userSkillsRoot(host, { home });
  const dst = path.join(root, copy);
  const real = realOr(dst);
  if (isPluginCache(dst) || isPluginCache(real)) return { ok: false, text: COPY_TEXTS.pluginCache(dst) };
  // The project's repo (a home folder that is itself a dotfiles repo is still user-level).
  const top = cwd ? repoTop(cwd) : null;
  if (top && norm(realOr(top)) !== norm(realOr(home)) && inside(real, realOr(top))) return { ok: false, text: COPY_TEXTS.inRepo(dst) };
  let there = false;
  try {
    lstatSync(dst);
    there = true;
  } catch {
    // free
  }
  if (there) return { ok: false, text: COPY_TEXTS.exists(dst) };
  return { ok: true, dst, root };
}

/** The first free copy name: <skill>-v2, -v3, … (free in every user-level folder). */
export function nextCopyName(skill, { home = homeDir() } = {}) {
  for (let n = 2; n < 100; n++) {
    const name = `${skill.replace(/-v\d+$/, "")}-v${n}`;
    if (!isSkillName(name)) return null;
    if (COPY_HOSTS.every((h) => !existsSync(path.join(userSkillsRoot(h, { home }), name)))) return name;
  }
  return null;
}

/** The copy's SKILL.md with its frontmatter name set to the copy's. */
export function renamed(text, copy) {
  return String(text).replace(/^(\u{FEFF}?---\r?\n[\s\S]*?^)name:[^\r\n]*/mu, `$1name: ${copy}`);
}

const fenceFor = (body) => "`".repeat(Math.max(3, ...[...String(body).matchAll(/`+/g)].map((m) => m[0].length + 1)));
const oneLine = (v) => String(v).replace(/[\r\n]+/g, " ").trim();

export function renderCopyProposal({ skill, copy, host, base, body, evidence, lines = [], created = new Date().toISOString() }) {
  const meta = { "ad-skill-copy": 1, skill, copy, host, "base-sha256": base, "new-sha256": skillSha(body), evidence, created };
  const fence = fenceFor(body);
  return ["---", ...KEYS.map((k) => `${k}: ${oneLine(meta[k])}`), "---", `# Proposed new copy of ${skill}: ${copy}`, "", "The original stays as it is. Evidence from flows runs:", "", ...lines.map((l) => `    ${oneLine(l)}`), "", HEADING, `${fence}markdown`, body, fence, ""].join("\n");
}

/** → { meta, body } | { error } | null (not a skill-copy proposal). */
export function parseCopyProposal(text) {
  const s = String(text ?? "").replace(/^\u{FEFF}/u, "");
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n/.exec(s);
  if (!m) return null;
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([a-z0-9-]+):[ \t]*(.*)$/.exec(line);
    if (kv) meta[kv[1]] = kv[2].trim();
  }
  if (meta["ad-skill-copy"] === undefined) return null;
  if (meta["ad-skill-copy"] !== "1") return { error: COPY_TEXTS.damaged };
  if (!isSkillName(meta.skill) || !isSkillName(meta.copy) || meta.skill === meta.copy || !COPY_HOSTS.includes(meta.host)) return { error: COPY_TEXTS.badName };
  const rest = s.slice(m[0].length);
  const h = new RegExp(`^${HEADING.replace(/\./g, "\\.")}[ \\t]*\\r?\\n(\`{3,})markdown[ \\t]*\\r?\\n`, "m").exec(rest);
  if (!h) return { error: COPY_TEXTS.damaged };
  const start = h.index + h[0].length;
  const close = new RegExp(`\\r?\\n${h[1]}[ \\t]*(?:\\r?\\n|$)`, "g");
  close.lastIndex = start - 1;
  const c = close.exec(rest);
  if (!c) return { error: COPY_TEXTS.damaged };
  const body = rest.slice(start, c.index);
  if (meta["new-sha256"] !== skillSha(body)) return { error: COPY_TEXTS.damaged };
  return { meta, body };
}

/** The checks a copy must pass, at propose and again at accept. → null or the refusal text. */
export function copyProblem(base, body, copy) {
  if (Buffer.byteLength(body, "utf8") > MAX_COPY_BYTES) return COPY_TEXTS.tooBig;
  if (skillSha(renamed(base, copy)) === skillSha(body)) return COPY_TEXTS.same;
  const lint = validateSkill(copy, body).find((i) => i.severity === "error");
  if (lint) return COPY_TEXTS.lint(lint.message);
  if (unquote(parseFrontmatter(body)?.fields?.name ?? "") !== copy) return COPY_TEXTS.sameName(copy);
  const repeated = repeatedFrontmatterKey(body);
  if (repeated) return COPY_TEXTS.lint(`the frontmatter repeats \`${repeated}\``);
  const hidden = addedHiddenChars(base, body);
  if (hidden.length) return COPY_TEXTS.hidden(hidden.map((c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`).join(", "));
  const secret = findSecrets(body)[0];
  if (secret) return COPY_TEXTS.secret(secret.kind);
  return null;
}

/**
 * Propose a copy (the agent's side: it writes only the proposal file).
 * @param {{skill:string, draft:string, evidence:ReturnType<import("../memory/flow-skills.mjs").skillEvidence>,
 *   lines:string[], host?:string, cwd?:string|null, home?:string, dir:string, now?:Date}} a
 * → { ok:true, file, copy } | { ok:false, text }
 */
export async function proposeCopy({ skill, draft, evidence, lines, host = "claude-code", cwd = null, home = homeDir(), dir, now = new Date() }) {
  if (!isSkillName(skill)) return { ok: false, text: COPY_TEXTS.badName };
  if (!COPY_HOSTS.includes(host)) return { ok: false, text: COPY_TEXTS.badName };
  const src = findUserSkill(skill, { cwd, home });
  if (!src) return { ok: false, text: COPY_TEXTS.noSkill(skill) };
  if (!evidence || evidence.runs - evidence.running < 1) return { ok: false, text: COPY_TEXTS.noEvidence(skill) };
  const copy = nextCopyName(skill, { home });
  if (!copy) return { ok: false, text: COPY_TEXTS.badName };
  const body = renamed(String(draft).replace(/^\u{FEFF}/u, ""), copy);
  const problem = copyProblem(src.text, body, copy);
  if (problem) return { ok: false, text: problem };
  const where = copyDestination(copy, { host, home, cwd });
  if (!where.ok) return where;
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${now.toISOString().replace(/[:.]/g, "-")}-skill-copy-${copy}.md`);
  const text = renderCopyProposal({ skill, copy, host, base: skillSha(src.text), body, evidence: lines[0] ?? "", lines, created: now.toISOString() });
  await fs.writeFile(file, text, { encoding: "utf8", flag: "wx" });
  return { ok: true, file, copy };
}

/**
 * What accepting would write, for the review screen (the whole new SKILL.md as a diff
 * against the original, which stays). → { ok:true, meta, body, dst, diffFor, expect } | { ok:false, text }
 */
export async function previewCopy(file, { cwd = null, home = homeDir() } = {}) {
  const p = parseCopyProposal(await fs.readFile(file, "utf8"));
  if (!p) return { ok: false, text: COPY_TEXTS.damaged };
  if (p.error) return { ok: false, text: p.error };
  const { meta, body } = p;
  const src = findUserSkill(meta.skill, { cwd, home });
  const base = src?.text ?? "";
  const where = copyDestination(meta.copy, { host: meta.host, home, cwd });
  if (!where.ok) return { ok: false, text: where.text, meta, body };
  const problem = copyProblem(base, body, meta.copy);
  if (problem) return { ok: false, text: problem, meta, body };
  const diffFor = (color = false) => unifiedDiff(visible(base), visible(body), { from: `${meta.skill} (stays)`, to: `${meta.copy} (new copy)`, color });
  return { ok: true, meta, body, dst: where.dst, srcDir: src?.dir ?? null, drift: Boolean(src) && meta["base-sha256"] !== skillSha(base), diffFor, expect: skillSha(body) };
}

/**
 * Write an accepted copy. Only review.mjs calls this, after its guard and the typed
 * confirmation; this module asks nothing. → { ok, text, dst? }
 */
export async function applyCopy(file, { cwd = null, home = homeDir(), expect } = {}) {
  const p = await previewCopy(file, { cwd, home });
  if (!p.ok) return p;
  if (expect && expect !== p.expect) return { ok: false, text: COPY_TEXTS.changed };
  await fs.mkdir(path.dirname(p.dst), { recursive: true });
  try {
    await fs.mkdir(p.dst); // not recursive: an existing folder fails here, never overwritten
  } catch (e) {
    if (e.code === "EEXIST") return { ok: false, text: COPY_TEXTS.exists(p.dst) };
    throw e;
  }
  // The skill's other files come along (regular files only, never links); SKILL.md is the copy's.
  if (p.srcDir) {
    const from0 = realpathSync(p.srcDir);
    await fs.cp(from0, p.dst, {
      recursive: true,
      force: false,
      errorOnExist: false,
      filter: (from) => {
        try {
          if (from === from0) return true;
          const st = lstatSync(from);
          if (st.isSymbolicLink()) return false;
          return st.isDirectory() || path.relative(from0, from) !== "SKILL.md";
        } catch {
          return false;
        }
      },
    });
  }
  await fs.writeFile(path.join(p.dst, "SKILL.md"), p.body, { encoding: "utf8", flag: "wx" });
  const done = path.join(path.dirname(file), "..", "applied");
  try {
    await fs.mkdir(done, { recursive: true });
    await fs.rename(file, path.join(done, path.basename(file)));
  } catch {
    // filed best-effort: the copy is written; a second accept stops at "already exists"
  }
  return { ok: true, dst: p.dst, text: `✓ wrote a new skill ${p.meta.copy} at ${p.dst}; ${p.meta.skill} is unchanged.` };
}

/** Reject: the proposal goes to rejected/ beside the queue (kept as evidence). */
export async function rejectCopy(file) {
  const dir = path.join(path.dirname(file), "..", "rejected");
  await fs.mkdir(dir, { recursive: true });
  const dst = path.join(dir, path.basename(file));
  await fs.rename(file, dst);
  return dst;
}

export const isCopyProposalText = (text) => parseCopyProposal(text) !== null;
