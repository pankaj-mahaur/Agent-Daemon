// Rendering the flows sources for the beta hosts (plugin-skills-workflows 03 §2.3, F4): Cursor,
// Gemini CLI and GitHub Copilot. None of them runs workflow scripts, so they take Codex's
// no-script parts (flows/parts/codex/*.md, with the host's name in place of Codex's and no
// `/goal`): the main thread runs the steps, writes and tests one part at a time, and the role
// table carries each role's effort. Sources in BETA_LATER are held back until a beta host is
// checked live. Every rendered file says "beta, untested": nothing here was run in a real host.
// Pure: sources in, a sorted { path: text } out; each host module picks paths and frontmatter.

import { compose } from "./compose.mjs";
import { capsText, PREFIX, SOURCE_KEYS } from "./render-claude.mjs";
import { codexTierTable, loadCodexParts, SERVER_PLACEHOLDER } from "./render-codex.mjs";
import { COMMANDS } from "../memory-install/command-skills.mjs";
import { PRODUCT } from "../product.mjs";

/** The beta hosts and what `flows context --host` and the docs call them. */
export const BETA_HOSTS = Object.freeze({ cursor: "Cursor", gemini: "Gemini CLI", copilot: "GitHub Copilot" });

/** Presets and blocks the beta hosts don't get yet. */
// `project` reached Codex with F2. The beta hosts get the same `flows runs` brake steps (a plain
// shell command), but `project` stays held back on them until a beta host has been checked live.
// `evolve` (F5) works only through the memory server's MCP tools (`flow_runs`, `flow_evolve`), and
// no beta host's MCP wiring has been checked: held back like `project` (Claude Code and Codex get it).
export const BETA_LATER = new Set(["project", "evolve"]);

/** The label every rendered file and listing carries. */
export const betaLabel = (label) => `Beta, untested on ${label}: no run in a real ${label} has checked this yet.`;

const tidy = (s) => s.replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "") + "\n";

/** Codex's no-script parts with the host's name: Codex-only advice (`/goal`) is dropped. */
export function betaParts(label, codexParts = loadCodexParts()) {
  return Object.fromEntries(
    Object.entries(codexParts).map(([k, v]) => [k, v.replace(/ `\/goal` may hold the exit check (?:instead of your count|as well)\./g, "").replace(/\bCodex\b/g, label)]),
  );
}

/**
 * The shared walk: every preset and block (minus the held-back ones) and every role a
 * rendered one names, composed with the beta parts.
 * @param {ReturnType<import("./sources.mjs").loadSources>} src
 * @param {{host: string, profile?: string, server?: string, codexParts?: Record<string,string>,
 *   spell: (s: string) => string, args: string,
 *   command: (x: {name: string, kind: string, desc: string, hint: string, body: string}) => [string, string],
 *   agent: (x: {name: string, desc: string, body: string}) => [string, string]}} o
 * @returns {Record<string,string>}
 */
export function renderBeta(src, { host, profile = "default", server = SERVER_PLACEHOLDER, codexParts, spell, args, command, agent }) {
  const label = BETA_HOSTS[host];
  if (!label) throw new Error(`unknown beta host ${host}`);
  const table = src.tiers;
  const parts = { ...src.parts, ...betaParts(label, codexParts) };
  const base = {
    pkg: PRODUCT.bin,
    f: PREFIX,
    "second-opinion": `${server} second-opinion run --from ${host}`,
    profile,
    "fallback-table": codexTierTable(table, "default"),
    "fallback-table-full": codexTierTable(table, "default"),
    "codex-tier-table": codexTierTable(table, profile),
    "inplace-command": `${server} inplace`,
    "runs-command": `${server} runs`,
  };
  const banner = `> ${betaLabel(label)}\n\n`;
  const out = {};
  const named = (text, role) => new RegExp(`\`${role}\`|\\b${PREFIX}-${role}(?![\\w-])`).test(text);
  const usedBy = { now: [], later: [] };
  const put = ([p, text]) => {
    if (p in out) throw new Error(`two sources render to ${p}`);
    out[p] = text;
  };
  const listed = new Set();
  for (const [kind, list] of [["preset", src.presets], ["block", src.blocks]]) {
    for (const s of list) {
      const later = BETA_LATER.has(s.front.name);
      for (const k of Object.keys(s.front)) if (!SOURCE_KEYS[kind].includes(k)) throw new Error(`${s.file}: frontmatter key ${k} isn't allowed in a ${kind}`);
      const script = s.front.script ?? "";
      const preset = script.replace(/-run$/, "");
      const section = s.front.context === true || !s.front.context ? "" : ` --section ${s.front.context}`;
      const vars = { ...base, script, caps: table.presets[preset] ? capsText(table, preset) : "", "context-command": `${server} context --host ${host} --project "$PWD"${section}` };
      const body = tidy(banner + spell(compose(s.body, { parts, vars })).replaceAll("$ARGUMENTS", args));
      usedBy[later ? "later" : "now"].push(body);
      if (later) continue; // rendered anyway, so a missing part fails now
      // No duplicate listing: memory's own commands keep their names on every host.
      if (COMMANDS.includes(s.front.name) || listed.has(s.front.name)) throw new Error(`${s.front.name} is already listed on ${label}`);
      listed.add(s.front.name);
      const desc = `${spell(compose(s.front.description ?? "", { parts: {}, vars }))} (beta, untested on ${label})`;
      put(command({ name: s.front.name, kind, desc, hint: s.front["argument-hint"] ?? "", body }));
    }
  }
  for (const r of src.roles) {
    const role = r.front.name;
    if (usedBy.later.some((t) => named(t, role)) && !usedBy.now.some((t) => named(t, role))) continue;
    for (const k of Object.keys(r.front)) if (!SOURCE_KEYS.role.includes(k)) throw new Error(`${r.file}: frontmatter key ${k} isn't allowed in a role`);
    if (listed.has(role)) throw new Error(`${role} is already listed on ${label}`);
    const body = tidy(banner + spell(compose(r.body, { parts, vars: base })));
    const desc = `${spell(compose(r.front.description ?? "", { parts: {}, vars: base }))} (beta, untested on ${label})`;
    put(agent({ name: `${PREFIX}-${role}`, desc, body }));
  }
  return Object.fromEntries(Object.keys(out).sort().map((k) => [k, out[k]]));
}

/** `/flow:build` → `/flow-build`, `flow:planner` → `flow-planner` (Cursor and Copilot type a flat name). */
export const flatSpelling = (s) =>
  s.replace(new RegExp(`/${PREFIX}:([a-z][a-z0-9-]*)`, "g"), `/${PREFIX}-$1`).replace(new RegExp(`\\b${PREFIX}:([a-z][a-z0-9-]*)`, "g"), `${PREFIX}-$1`);

/** YAML frontmatter from [key, value] pairs (values JSON-quoted). */
export const yamlFront = (pairs) => ["---", ...pairs.filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${k}: ${typeof v === "string" ? JSON.stringify(v) : v}`), "---", ""].join("\n");
