// F3's prompt.submit reader (plugin-skills-workflows 05 §F3, 03 §6): skill hints from the
// user's opt-in skills index (<ad root>/flows/skills-index.json, written by `flows skills scan`,
// src/flows/user-skills.mjs). Lives in hooks/ because the memory plugin's hook runs it and
// carries no flows code (flows-build.test.mjs). It reads the cached index only, never a skill
// folder or a skill's body; without an index it costs one stat. Only names reach the prompt.

import fs from "node:fs";
import path from "node:path";
import { adRoot } from "../ad-root.mjs";

const NAME = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
export const INDEX_MAX_BYTES = 1024 * 1024;

export const HINT_MAX = 2;
export const HINT_MIN_SCORE = 3;

export const indexPath = (root) => path.join(root, "flows", "skills-index.json");


const STOP = new Set("the and for with this that use when you your are from into any not but all can will what how its has have was were our out who why too also only than then them they there their about after before over under more most some such each very just like make made does doing done want need help".split(" "));

/** Lowercase words of 3+ characters, stop words out, each once. */
export function words(text, cap = 64) {
  const seen = new Set();
  for (const w of String(text).toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length < 3 || STOP.has(w)) continue;
    seen.add(w);
    if (seen.size >= cap) break;
  }
  return [...seen];
}


const validSkill = (s) => s && typeof s === "object" && typeof s.name === "string" && NAME.test(s.name) && Array.isArray(s.words);

/** The cached index, or null (missing, too big, unreadable). Never scans. */
export function readIndex(root, { fsx = fs } = {}) {
  const file = indexPath(root);
  try {
    if (fsx.statSync(file).size > INDEX_MAX_BYTES) return null;
    const v = JSON.parse(fsx.readFileSync(file, "utf8"));
    if (!v || v.version !== 1 || !Array.isArray(v.user)) return null;
    const projects = {};
    if (v.projects && typeof v.projects === "object" && !Array.isArray(v.projects)) {
      for (const [k, list] of Object.entries(v.projects)) if (Array.isArray(list)) projects[k] = list.filter(validSkill);
    }
    return { version: 1, scanned: typeof v.scanned === "string" ? v.scanned : null, user: v.user.filter(validSkill), projects };
  } catch {
    return null;
  }
}


/** The skills that apply in a project: the project's first, then the user's not shadowed by one. */
export function skillsFor(index, project) {
  if (!index) return [];
  const proj = project ? index.projects[path.resolve(project)] ?? [] : [];
  return [...proj, ...index.user.filter((u) => !proj.some((p) => p.name === u.name))];
}

// A skill's words start with its name's (scanSkills puts them first): those count twice.
export function score(skill, want) {
  const nameParts = skill.name.split(/[-_.]/);
  let s = 0;
  for (const w of skill.words) if (want.has(w)) s += nameParts.includes(w) ? 2 : 1;
  return s;
}


const NO_SKILLS = /\b(do\s*not|don'?t|no)\s+use\s+(any\s+)?skills?\b/i;

/** At most HINT_MAX names of the user's skills that fit the prompt (names only), best first. */
export function skillHints(skills, prompt) {
  const text = String(prompt ?? "").slice(0, 4000);
  if (NO_SKILLS.test(text)) return [];
  const want = new Set(words(text, 400));
  if (want.size < 3) return [];
  const mentioned = text.toLowerCase();
  return skills
    .map((s) => ({ name: s.name, s: score(s, want) }))
    .filter((x) => x.s >= HINT_MIN_SCORE && !mentioned.includes(x.name))
    .sort((a, b) => b.s - a.s || (a.name < b.name ? -1 : 1))
    .slice(0, HINT_MAX)
    .map((x) => x.name);
}

/** prompt.submit: the hint line, or null. No index (the default), no work past one stat. */
export function skillHintContext(input, { env = process.env, root = adRoot({ env }), fsx = fs } = {}) {
  if (!fsx.existsSync(indexPath(root))) return null;
  const index = readIndex(root, { fsx });
  if (!index) return null;
  const project = typeof input?.cwd === "string" && path.isAbsolute(input.cwd) ? input.cwd : null;
  const names = skillHints(skillsFor(index, project), input?.prompt);
  if (!names.length) return null;
  return `flows: your own skill${names.length > 1 ? "s" : ""} ${names.map((n) => `\`${n}\``).join(", ")} may fit this prompt (matched on name and description from your local skills index; use only if it helps).`;
}

