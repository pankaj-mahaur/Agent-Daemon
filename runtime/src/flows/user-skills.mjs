// F3, the user's own skills (plugin-skills-workflows 05 §F3, 03 §6): an opt-in, frontmatter-only
// index of the skills in the user's and the project's skill folders, kept at
// <ad root>/flows/skills-index.json (protected with the rest of flows/, removed by
// `flows skills off`). Three readers use it, and none of them opens a skill again:
//   bindSuggestions   which of the user's skills fit the `flows bind` slots (printed, never saved)
//   skillHintContext  prompt.submit: at most two names that fit the prompt (../hooks/flows-skill-hints.mjs,
//                     outside flows/: the memory plugin carries no flows code)
//   overlapRows       doctor: a user skill named like a flows preset or block
// A scan reads each SKILL.md from its first byte in CHUNK-byte reads and stops at the closing
// `---` of the frontmatter (or FM_MAX bytes, or a first line that isn't `---`): at most one read
// reaches past the frontmatter, and nothing past it is parsed or kept. Only `name` and
// `description` are kept, and only names are ever printed into a prompt; descriptions and the
// words drawn from them stay on this machine, in the index, for matching.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { indexPath, readIndex, words, skillHints, skillHintContext, skillsFor, score, INDEX_MAX_BYTES, HINT_MAX, HINT_MIN_SCORE } from "../hooks/flows-skill-hints.mjs";

export { indexPath, readIndex, words, skillHints, skillHintContext, skillsFor, INDEX_MAX_BYTES, HINT_MAX, HINT_MIN_SCORE };

export const CHUNK = 256;
export const FM_MAX = 8192;
export const MAX_SKILLS = 500;
export const DESC_MAX = 300;
export const MAX_PROJECTS = 20;
const NAME = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const CONTROL = /[\u{0}-\u{1f}\u{7f}-\u{9f}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{feff}]/gu;

/** The folders a scan reads: the user's (Claude Code, Codex, .agents) and the project's. */
export function skillFolders({ home = os.homedir(), env = process.env, project = null } = {}) {
  const codexHome = env.CODEX_HOME && path.isAbsolute(env.CODEX_HOME) ? env.CODEX_HOME : path.join(home, ".codex");
  const claudeHome = env.CLAUDE_CONFIG_DIR && path.isAbsolute(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR : path.join(home, ".claude");
  const dirs = [
    { dir: path.join(claudeHome, "skills"), scope: "user", host: "claude" },
    { dir: path.join(codexHome, "skills"), scope: "user", host: "codex" },
    { dir: path.join(home, ".agents", "skills"), scope: "user", host: "agents" },
  ];
  if (project) {
    dirs.push({ dir: path.join(project, ".claude", "skills"), scope: "project", host: "claude" });
    dirs.push({ dir: path.join(project, ".agents", "skills"), scope: "project", host: "agents" });
  }
  return dirs;
}

const OPEN = /^\u{feff}?---[ \t]*\r?\n/u;
const CLOSE = /\r?\n---[ \t]*\r?\n/;
const CLOSE_EOF = /\r?\n---[ \t]*$/;

/**
 * The frontmatter's text of one file, or null. Reads CHUNK bytes at a time from the start and
 * stops as soon as the closing `---` line is in hand. `fsx` is injectable (the no-body test).
 */
export function readFrontmatter(file, { fsx = fs } = {}) {
  let fd;
  try {
    // A regular file only: a FIFO or device behind a symlink would block the scan.
    if (!fsx.statSync(file).isFile()) return null;
    fd = fsx.openSync(file, "r");
  } catch {
    return null;
  }
  try {
    let buf = Buffer.alloc(0);
    while (buf.length < FM_MAX) {
      const b = Buffer.alloc(CHUNK);
      const n = fsx.readSync(fd, b, 0, CHUNK, buf.length);
      buf = Buffer.concat([buf, b.subarray(0, Math.max(0, n))]);
      const text = buf.toString("utf8");
      const open = OPEN.exec(text);
      if (!open) {
        if (buf.length >= 5 || n <= 0) return null;
        continue;
      }
      // Search from the newline that ends the opening line, so `---\n---\n` is an empty block.
      const from = open[0].length - 1;
      const rest = text.slice(from);
      const m = CLOSE.exec(rest) ?? (n < CHUNK ? CLOSE_EOF.exec(rest) : null);
      if (m) return rest.slice(1, m.index);
      if (n < CHUNK) return null;
    }
    return null;
  } finally {
    try {
      fsx.closeSync(fd);
    } catch {
      // closed already
    }
  }
}

const unquote = (v) => {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"') && t.length >= 2) || (t.startsWith("'") && t.endsWith("'") && t.length >= 2)) return t.slice(1, -1);
  return t;
};

/** name and description from a frontmatter block (top-level keys; `>`/`|` blocks folded to one line). */
export function parseFrontmatter(text) {
  const lines = String(text).split(/\r?\n/);
  const out = {};
  for (let i = 0; i < lines.length; i++) {
    const m = /^(name|description):(.*)$/.exec(lines[i]);
    if (!m || out[m[1]] !== undefined) continue;
    let v = m[2].trim();
    if (/^[>|][+-]?$/.test(v)) {
      const parts = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === "")) parts.push(lines[++i].trim());
      v = parts.filter(Boolean).join(" ");
    } else v = unquote(v);
    out[m[1]] = v;
  }
  return out;
}

const clean = (s, max) => String(s ?? "").replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** One skill folder's entries: <dir>/<skill>/SKILL.md, frontmatter only. */
function scanFolder({ dir, scope, host }, { fsx = fs } = {}) {
  let names;
  try {
    names = fsx.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const d of names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (!d.isDirectory() && !d.isSymbolicLink()) continue;
    if (d.name.startsWith(".")) continue;
    const fm = readFrontmatter(path.join(dir, d.name, "SKILL.md"), { fsx });
    if (fm === null) continue;
    const p = parseFrontmatter(fm);
    const name = clean(p.name || d.name, 64).toLowerCase();
    if (!NAME.test(name)) continue;
    const description = clean(p.description, DESC_MAX);
    out.push({ name, description, scope, host, words: words(`${name.replace(/[-_.]/g, " ")} ${description}`) });
  }
  return out;
}

/** → { scanned, user: [...], projects: { <dir>: [...] } }, the user's skills and the project's. */
export function scanSkills({ home = os.homedir(), env = process.env, project = null, now = new Date(), fsx = fs, previous = null } = {}) {
  const user = [];
  const proj = [];
  for (const f of skillFolders({ home, env, project })) {
    for (const s of scanFolder(f, { fsx })) {
      const list = f.scope === "user" ? user : proj;
      if (!list.some((x) => x.name === s.name)) list.push(s);
    }
  }
  const projects = { ...(previous?.projects && typeof previous.projects === "object" ? previous.projects : {}) };
  if (project) {
    // Re-added last, so the oldest scanned projects go first past MAX_PROJECTS.
    delete projects[path.resolve(project)];
    if (proj.length) projects[path.resolve(project)] = proj.slice(0, MAX_SKILLS);
  }
  for (const k of Object.keys(projects).slice(0, Math.max(0, Object.keys(projects).length - MAX_PROJECTS))) delete projects[k];
  return { version: 1, scanned: now.toISOString(), user: user.slice(0, MAX_SKILLS), projects };
}

/** Writes the index; past INDEX_MAX_BYTES (which readIndex refuses) drops the oldest projects, then throws. */
export function writeIndex(root, value) {
  const v = { ...value, projects: { ...value.projects } };
  let text = JSON.stringify(v) + "\n";
  for (const k of Object.keys(v.projects)) {
    if (Buffer.byteLength(text) <= INDEX_MAX_BYTES) break;
    delete v.projects[k];
    text = JSON.stringify(v) + "\n";
  }
  if (Buffer.byteLength(text) > INDEX_MAX_BYTES) throw new Error(`the skills index would pass ${INDEX_MAX_BYTES} bytes`);
  const file = indexPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function removeIndex(root) {
  try {
    fs.rmSync(indexPath(root));
    return true;
  } catch {
    return false;
  }
}

export const SLOT_WORDS = Object.freeze({
  clarify: ["clarify", "clarifying", "question", "questions", "requirements", "grill", "interview", "spec", "scope"],
  plan: ["plan", "planning", "design", "architecture", "roadmap", "breakdown"],
  tdd: ["tdd", "test", "tests", "testing", "red", "green", "failing"],
  debug: ["debug", "debugging", "bug", "bugs", "triage", "diagnose", "crash", "error", "broken"],
  review: ["review", "reviewer", "critique", "audit", "code-review"],
  verify: ["verify", "verification", "validate", "prove", "checks", "evidence"],
  research: ["research", "search", "explore", "investigate", "docs", "sources"],
  finish: ["finish", "ship", "commit", "release", "wrap", "close", "push", "merge"],
});

/** → { <slot>: [name, …] } at most `max` per slot, best first; slots with none are left out. */
export function bindSuggestions(skills, { slots = Object.keys(SLOT_WORDS), max = 3 } = {}) {
  const out = {};
  for (const slot of slots) {
    const want = new Set(SLOT_WORDS[slot] ?? []);
    const ranked = skills
      .map((s) => ({ name: s.name, s: score(s, want) }))
      .filter((x) => x.s >= 2)
      .sort((a, b) => b.s - a.s || (a.name < b.name ? -1 : 1))
      .slice(0, max)
      .map((x) => x.name);
    if (ranked.length) out[slot] = ranked;
  }
  return out;
}

/** Names a user skill can shadow: the flows presets, typed blocks and model-invoked skills. */
export async function flowsNames() {
  const c = await import("./catalog.mjs");
  return [
    ...c.PRESETS.map((n) => ({ name: n, kind: "preset" })),
    ...c.TYPED_BLOCKS.map((n) => ({ name: n, kind: "block" })),
    ...c.MODEL_SKILLS.map((n) => ({ name: n, kind: "skill" })),
  ];
}

/**
 * doctor's rows → [{ code, ok, note }] from the cached index only: one `flows.skill-overlap`
 * row per user or project skill named like a flows preset, block or skill (`<n>`, `flow-<n>`,
 * `flows-<n>`). None without an index.
 */
export function overlapRows({ index, project = null, names, plugin = "flow" }) {
  if (!index) return [];
  const rows = [];
  const lists = [["user", index.user], ...(project && index.projects[path.resolve(project)] ? [["project", index.projects[path.resolve(project)]]] : [])];
  for (const [scope, list] of lists) {
    for (const s of list) {
      const hit = names.find((f) => s.name === f.name || s.name === `flow-${f.name}` || s.name === `flows-${f.name}`);
      if (!hit) continue;
      const how = s.name === hit.name ? "shares its name with" : "duplicates the name of";
      rows.push({ code: "flows.skill-overlap", ok: true, note: `your ${scope} skill ${s.name} (${s.host}) ${how} the flows ${hit.kind} ${hit.name}: the plugin's is /${plugin}:${hit.name}; type that to be sure which one runs` });
    }
  }
  return rows;
}
