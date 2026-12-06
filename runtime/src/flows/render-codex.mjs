// Rendering the flows sources for Codex (plugin-skills-workflows 03 §2.2, F1e): one skill folder
// per preset and block ($CODEX_HOME/skills/<f>-<name>/SKILL.md + agents/openai.yaml) and one
// agent file per role ($CODEX_HOME/agents/<f>-<role>.toml, no model or effort). Codex has no
// workflow scripts: the presets run their steps in the main thread with sequential writes, and
// the spawn text carries each role's effort from the chosen profile, so a profile change
// re-renders the skill folders. Parts in flows/parts/codex/ replace the Claude Code ones of the
// same name. Pure: sources in, a sorted { path: text } out; goldens pin every byte.

import fs from "node:fs";
import path from "node:path";
import { compose } from "./compose.mjs";
import { capsText, PREFIX, SOURCE_KEYS } from "./render-claude.mjs";
import { SOURCES_DIR } from "./sources.mjs";
import { PRODUCT } from "../product.mjs";

/** Placeholder for the flows command (setup substitutes `node "<launcher>" flows`). */
export const SERVER_PLACEHOLDER = "<flows-cli>";

/** The host id Codex skills pass to `flows context --host`. */
export const CODEX_HOST = "codex";

/** The Codex-only parts (flows/parts/codex/*.md). */
export function loadCodexParts(dir = SOURCES_DIR) {
  const d = path.join(dir, "parts", "codex");
  if (!fs.existsSync(d)) return {};
  return Object.fromEntries(
    fs
      .readdirSync(d)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .map((f) => [f.slice(0, -3), fs.readFileSync(path.join(d, f), "utf8").replace(/\r\n/g, "\n")]),
  );
}

/** The role table a Codex preset carries for one profile: role, tier, reasoning effort. */
export function codexTierTable(table, profile) {
  const p = table.profiles[profile];
  if (!p) throw new Error(`unknown profile ${profile}`);
  const rows = table.roles
    .filter((r) => r !== "implementer-skills")
    .map((r) => {
      const tier = p[r] ?? "inherit";
      return `| ${r} | ${tier} | ${table.tiers[tier]?.effort ?? "session"} |`;
    });
  return ["| role | tier | reasoning effort |", "|---|---|---|", ...rows].join("\n");
}

// Claude Code spellings → Codex ones: `/flow:build` → `$flow-build`, `flow:planner` → `flow-planner`.
const toCodex = (s) =>
  s
    .replace(new RegExp(`/${PREFIX}:([a-z][a-z0-9-]*)`, "g"), `$${PREFIX}-$1`)
    .replace(new RegExp(`\\b${PREFIX}:([a-z][a-z0-9-]*)`, "g"), `${PREFIX}-$1`);

// Presets Codex doesn't get yet. Empty since F2: the brakes are in code there too (`flows runs`),
// so `project` runs on Codex. Kept so a later preset can wait for its host support.
export const CODEX_LATER = new Set([]);

const q = (s) => JSON.stringify(String(s));
const tidy = (s) => s.replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "") + "\n";
const tomlString = (s) => `"""\n${String(s).replace(/\\/g, "\\\\").replace(/"""/g, '\\"\\"\\"')}"""`;

/**
 * The Codex flows text.
 * @param {ReturnType<import("./sources.mjs").loadSources>} src
 * @param {{profile?: string, server?: string, codexParts?: Record<string,string>}} [o]
 * @returns {Record<string,string>} path → text, sorted by path
 */
export function renderCodex(src, { profile = "default", server = SERVER_PLACEHOLDER, codexParts = loadCodexParts() } = {}) {
  const table = src.tiers;
  const parts = { ...src.parts, ...codexParts };
  const base = {
    pkg: PRODUCT.bin,
    f: PREFIX,
    "second-opinion": `${server} second-opinion run --from codex`,
    profile,
    "fallback-table": codexTierTable(table, "default"),
    // The Codex role table already lists every role (the researcher included), so the lite and the full fallback are one table.
    "fallback-table-full": codexTierTable(table, "default"),
    "codex-tier-table": codexTierTable(table, profile),
    "inplace-command": `${server} inplace`,
    "runs-command": `${server} runs`,
  };
  const out = {};
  // Which roles a rendered preset or block names (`role` in backticks, or its agent name `flow-role`): a role that only
  // the CODEX_LATER presets name has no caller on Codex yet, so its agent file is not written (F2 turns it on with them).
  const named = (text, role) => new RegExp(`\`${role}\`|\\b${PREFIX}-${role}(?![\\w-])`).test(text);
  const usedBy = { now: [], later: [] };
  const put = (p, text) => {
    if (p in out) throw new Error(`two sources render to ${p}`);
    out[p] = text;
  };
  for (const [kind, list] of [["preset", src.presets], ["block", src.blocks]]) {
    for (const s of list) {
      const later = kind === "preset" && CODEX_LATER.has(s.front.name);
      for (const k of Object.keys(s.front)) if (!SOURCE_KEYS[kind].includes(k)) throw new Error(`${s.file}: frontmatter key ${k} isn't allowed in a ${kind}`);
      const script = s.front.script ?? "";
      const preset = script.replace(/-run$/, "");
      const section = s.front.context === true || !s.front.context ? "" : ` --section ${s.front.context}`;
      const vars = { ...base, script, caps: table.presets[preset] ? capsText(table, preset) : "", "context-command": `${server} context --host ${CODEX_HOST} --project "$PWD"${section}` };
      const name = `${PREFIX}-${s.front.name}`;
      const typed = kind === "preset" || s.front.invocation === "typed";
      const desc = toCodex(compose(s.front.description ?? "", { parts: {}, vars }));
      const front = ["---", `name: ${name}`, `description: ${q(desc)}`, "---", ""].join("\n");
      const text = tidy(front + toCodex(compose(s.body, { parts, vars })));
      usedBy[later ? "later" : "now"].push(text);
      if (later) continue; // rendered anyway, so a missing part or variable fails now and not at F2
      put(`skills/${name}/SKILL.md`, text);
      put(`skills/${name}/agents/openai.yaml`, `policy:\n  allow_implicit_invocation: ${typed ? "false" : "true"}\n`);
    }
  }
  for (const r of src.roles) {
    const role = r.front.name;
    if (usedBy.later.some((t) => named(t, role)) && !usedBy.now.some((t) => named(t, role))) continue;
    for (const k of Object.keys(r.front)) if (!SOURCE_KEYS.role.includes(k)) throw new Error(`${r.file}: frontmatter key ${k} isn't allowed in a role`);
    const body = tidy(toCodex(compose(r.body, { parts, vars: base })));
    const desc = toCodex(compose(r.front.description ?? "", { parts: {}, vars: base }));
    put(`agents/${PREFIX}-${r.front.name}.toml`, `name = ${q(`${PREFIX}-${r.front.name}`)}\ndescription = ${q(desc)}\ndeveloper_instructions = ${tomlString(body)}\n`);
  }
  return Object.fromEntries(Object.keys(out).sort().map((k) => [k, out[k]]));
}

/**
 * The text of codex-sources-data.mjs: the sources and the Codex parts as one module, so
 * `flows setup --host codex` renders from an installed package with no flows/ folder beside it
 * (the package closure follows the import). A test keeps it equal to the sources;
 * AD_UPDATE_GOLDEN=1 rewrites it.
 */
export function codexDataModule(src, codexParts) {
  const data = { sources: src, codexParts };
  return [
    "// Generated from flows/ by render-codex.mjs codexDataModule() (a test checks they match;",
    "// AD_UPDATE_GOLDEN=1 rewrites it): what `flows setup --host codex` renders, as a module, so an",
    "// installed package needs no flows/ folder.",
    "",
    `export default Object.freeze(${JSON.stringify(data, null, 1)});`,
    "",
  ].join("\n");
}
