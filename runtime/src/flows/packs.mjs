// F1g: the flows packs (plugin-skills-workflows 02 §7, 05 §F1g; FD10). Four packs, each its own
// Claude Code plugin (`flow-<name>`) built from flows/packs/<name>/:
//   pack.json            name, plugin, description, keywords, and one provenance record per item
//   skills/<id>.md       know-how skills (model-invocable, listed: budgeted)
//   presets/<id>.md      end-to-end recipes, typed only (`/flow-<name>:<id>`; 0 in the listing)
//   workflows/<id>.md    phase recipes, typed only
// A preset or workflow here is a pack *skill* (a written procedure the model follows), not a
// run-guarded script like the flows plugin's own presets. Build-time only; pure: sources in,
// { path: text } out, so goldens pin every byte. Never imported by server/flows.mjs.

import fs from "node:fs";
import path from "node:path";
import { SOURCES_DIR, parseFrontmatter } from "./sources.mjs";
import { lintMarkdown } from "./lint.mjs";
import { HOST_BUNDLED } from "./catalog.mjs";

export const PACKS_DIR = path.join(SOURCES_DIR, "packs");
/** Plugin name prefix: the flows plugin is `flow`, a pack `flow-<name>`. */
export const PACK_PREFIX = "flow-";
export const PACK_NAMES = Object.freeze(["engineering", "security", "release", "frontend"]);
/** Licences a pack item may carry (FD10): own work, MIT, Apache-2.0. */
export const PACK_LICENSES = Object.freeze(["MIT", "Apache-2.0"]);
/** Where an item's text came from: our own writing, or a credited third-party source. */
export const PACK_ORIGINS = Object.freeze(["own", "third-party"]);
/** Per-pack budgets, test-enforced: only skills are listed to the model; presets and workflows are typed (0). */
export const PACK_BUDGETS = Object.freeze({ skillDescChars: 200, modelSkillsChars: 1200, typedDescChars: 300, fileChars: 8000 });

const KINDS = Object.freeze({ skill: "skills", preset: "presets", workflow: "workflows" });
const KEYS = Object.freeze({ skill: ["name", "description"], preset: ["name", "description", "argument-hint"], workflow: ["name", "description", "argument-hint"] });
const ITEM_KEYS = ["id", "kind", "from", "origin", "license", "note"];
const norm = (s) => s.replace(/\r\n/g, "\n");

/** Read one pack's folder. → { name, plugin, description, keywords, items: [{id, kind, front, body, file, prov}] } */
export function loadPack(name, dir = PACKS_DIR) {
  const root = path.join(dir, name);
  const meta = JSON.parse(fs.readFileSync(path.join(root, "pack.json"), "utf8"));
  const items = [];
  for (const [kind, folder] of Object.entries(KINDS)) {
    const d = path.join(root, folder);
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d).filter((x) => x.endsWith(".md")).sort()) {
      const file = `${folder}/${f}`;
      const { front, body } = parseFrontmatter(fs.readFileSync(path.join(d, f), "utf8"), `${name}/${file}`);
      items.push({ id: f.slice(0, -3), kind, front, body: norm(body), file });
    }
  }
  return { name, plugin: meta.plugin, description: meta.description, keywords: meta.keywords ?? [], provenance: meta.items ?? [], items };
}

export const loadPacks = (dir = PACKS_DIR) => PACK_NAMES.map((n) => loadPack(n, dir));

const q = (s) => JSON.stringify(String(s));
const tidy = (s) => s.replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "") + "\n";

/** The plugin's skill text: skills/<id>/SKILL.md for every item. Presets and workflows are typed only. */
export function renderPack(pack) {
  const out = {};
  for (const it of pack.items) {
    const typed = it.kind !== "skill";
    const f = it.front;
    const head = ["---", `name: ${f.name}`, `description: ${q(f.description ?? "")}`];
    if (f["argument-hint"]) head.push(`argument-hint: ${q(f["argument-hint"])}`);
    if (typed) head.push("disable-model-invocation: true");
    head.push("---", "");
    out[`skills/${f.name}/SKILL.md`] = tidy(head.join("\n") + it.body.replace(/^\n+/, ""));
  }
  return Object.fromEntries(Object.keys(out).sort().map((k) => [k, out[k]]));
}

/** The plugin's NOTICE: the licence line, then every item's provenance (FD10). */
export function packNotice(pack, { listed, version, repository, copyright }) {
  const lines = [
    `${listed}: the ${pack.name} pack`,
    `${copyright}. MIT License (LICENSE).`,
    `Built from ${repository} (version ${version}). It bundles no code: its skills are Markdown.`,
    "",
    "Provenance of each item (written in this product's voice; nothing is copied verbatim from a third party):",
  ];
  for (const p of pack.provenance) {
    lines.push(`- ${p.kind} ${p.id}: ${p.origin === "own" ? "the project's own work" : "adapted from a third-party source"}; from ${p.from}; ${p.license}${p.note ? `; ${p.note}` : ""}`);
  }
  return lines.join("\n") + "\n";
}

// --- the checks -----------------------------------------------------------------------------

/** Structural personal-content patterns: [id, regex, why]. Names come from an optional local file (below). */
const PERSONAL = [
  ["third-person", /\b(?:he|his|him|himself|she|her|hers|herself)\b|\bthe (?:owner|maintainer|author)\b/i, "third-person wording about a person: write to \"you\" or \"the user\""],
  ["devanagari", /[ऀ-ॿ]/, "text in another script"],
  ["hinglish", /\b(?:karo|kardo|karna|karke|nahi|nahin|kya|bhai|yaar|dikhao|dekho|batao|bhejo|chalo|abhi|isko|usko|mujhe|wala|wali|hoga|raha|rahi|theek|aap|kar do|kar de|karenge|chahiye|matlab|samajh|ruko)\b/i, "a Hinglish trigger phrase"],
  ["machine-path", /(?:\/mnt\/[a-z]\/|\/home\/[\w.-]+|\/Users\/[\w.-]+|\b[A-Za-z]:[\\/](?:Users|Program Files)\b|~\/\.claude\/(?:projects|memory))/, "a machine path"],
  ["he-says", /\bHe says\b|\bhe usually\b|\bhis voice\b/i, "a quoted-prompt column"],
  ["ip-or-login", /\b(?!(?:192\.0\.2|198\.51\.100|203\.0\.113)\.)(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:ssh|scp)\s+[\w.-]+@(?!example\.|(?:192\.0\.2|198\.51\.100|203\.0\.113)\.)[\w.-]+/i, "a real address or login (use 192.0.2.x, 198.51.100.x or 203.0.113.x for examples)"],
  ["home-claude", /~\/\.(?:claude|codex|agent-daemon)\b/, "a path in the user's home"],
  ["email-or-handle", /[\w.+-]+@(?!example\.)[\w-]+\.[a-z]{2,}/i, "an email address"],
];

/**
 * Extra private terms (names, client projects), one per line, from a git-ignored local file named by
 * AD_PACK_PERSONAL_TERMS. Unset → []. Set but unreadable → an error, never a silent "clean".
 */
export function localPersonalTerms(file = process.env.AD_PACK_PERSONAL_TERMS) {
  if (!file) return [];
  return fs.readFileSync(file, "utf8").split("\n").map((s) => s.trim()).filter((s) => s && !s.startsWith("#"));
}

export function personalHits(file, text, extraTerms = []) {
  const out = [];
  const rules = [...PERSONAL, ...extraTerms.map((t) => [`term:${t}`, new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"), "a private name"])];
  String(text).split("\n").forEach((line, i) => {
    for (const [rule, re, why] of rules) if (re.test(line)) out.push({ file, line: i + 1, rule, message: why, text: line.trim().slice(0, 120) });
  });
  return out;
}

/**
 * Every finding for a pack and its rendered tree: provenance, names, budgets, safety lint,
 * personal content. → [{ file, rule, message, line? }] (empty when clean)
 */
export function checkPack(pack, tree, { others = [], extraTerms = [] } = {}) {
  const out = [];
  const add = (file, rule, message, line) => out.push({ file, rule, message, ...(line ? { line } : {}) });
  if (pack.plugin !== `${PACK_PREFIX}${pack.name}`) add("pack.json", "plugin-name", `plugin must be ${PACK_PREFIX}${pack.name}`);
  if (!pack.description) add("pack.json", "description", "missing description");
  const seen = new Set();
  for (const p of pack.provenance) {
    for (const k of Object.keys(p)) if (!ITEM_KEYS.includes(k)) add("pack.json", "provenance", `${p.id}: unknown key ${k}`);
    if (!p.id || !KINDS[p.kind]) add("pack.json", "provenance", `${p.id ?? "?"}: kind must be one of ${Object.keys(KINDS).join(", ")}`);
    if (!p.from || String(p.from).length < 5) add("pack.json", "provenance", `${p.id}: says nothing about where it came from`);
    if (!PACK_ORIGINS.includes(p.origin)) add("pack.json", "provenance", `${p.id}: origin must be one of ${PACK_ORIGINS.join(", ")}`);
    if (!PACK_LICENSES.includes(p.license)) add("pack.json", "licence", `${p.id}: licence ${JSON.stringify(p.license)} isn't one of ${PACK_LICENSES.join(", ")}`);
    if (p.origin === "third-party" && !p.note) add("pack.json", "provenance", `${p.id}: a third-party item needs a note (project, URL or commit)`);
    const key = `${p.kind}/${p.id}`;
    if (seen.has(key)) add("pack.json", "provenance", `${key} listed twice`);
    seen.add(key);
  }
  const names = new Set();
  let modelChars = 0;
  for (const it of pack.items) {
    const where = `${pack.name}/${it.file}`;
    if (!pack.provenance.some((p) => p.id === it.id && p.kind === it.kind)) add(where, "provenance", "no provenance record in pack.json");
    for (const k of Object.keys(it.front)) if (!KEYS[it.kind].includes(k)) add(where, "frontmatter", `key ${k} isn't allowed in a ${it.kind}`);
    if (it.front.name !== it.id) add(where, "frontmatter", `name ${it.front.name} differs from the file name`);
    if (!it.front.description) add(where, "frontmatter", "missing description");
    if (!/^[a-z][a-z0-9-]*$/.test(it.id)) add(where, "name", "names are lowercase words joined by hyphens");
    if (HOST_BUNDLED.includes(it.id)) add(where, "name", `${it.id} is a skill the host bundles: a bare /${it.id} would go to it`);
    if (names.has(it.id)) add(where, "name", "two items share a name");
    names.add(it.id);
    for (const o of others) if (o.items.some((x) => x.id === it.id)) add(where, "name", `${it.id} also exists in the ${o.name} pack`);
    const dlen = String(it.front.description ?? "").length;
    if (it.kind === "skill") {
      modelChars += dlen;
      if (dlen > PACK_BUDGETS.skillDescChars) add(where, "skill-desc-chars", `${dlen} > ${PACK_BUDGETS.skillDescChars} characters`);
    } else if (dlen > PACK_BUDGETS.typedDescChars) add(where, "typed-desc-chars", `${dlen} > ${PACK_BUDGETS.typedDescChars} characters`);
    if (it.body.length > PACK_BUDGETS.fileChars) add(where, "file-chars", `${it.body.length} > ${PACK_BUDGETS.fileChars} characters`);
  }
  for (const p of pack.provenance) if (!pack.items.some((it) => it.id === p.id && it.kind === p.kind)) add("pack.json", "provenance", `${p.kind} ${p.id} has a record but no source file`);
  if (modelChars > PACK_BUDGETS.modelSkillsChars) add("skills/", "model-skills-chars", `self-triggering skills: ${modelChars} > ${PACK_BUDGETS.modelSkillsChars} characters`);
  const meta = [pack.description, ...pack.keywords, ...pack.provenance.flatMap((p) => [p.from, p.note ?? ""])].join("\n");
  for (const f of personalHits(`${pack.name}/pack.json`, meta, extraTerms)) out.push(f);
  for (const [file, text] of Object.entries(tree)) {
    for (const f of lintMarkdown(`${pack.name}/${file}`, text)) out.push(f);
    for (const f of personalHits(`${pack.name}/${file}`, text, extraTerms)) out.push(f);
  }
  return out;
}

/** The marketplace entries for the built packs. */
export const packMarketplaceEntry = (pack, version) => ({ name: pack.plugin, source: `./plugins/${pack.plugin}`, description: pack.description, version });
