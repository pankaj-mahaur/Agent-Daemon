// Reading the flows layer's sources (flows/ at the repo root; plugin-skills-workflows 03 §1):
// presets/, blocks/, roles/ and parts/ as Markdown with a small frontmatter, workflows/*.js,
// tiers.json. Build-time only: never imported by server/flows.mjs.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkTable } from "./tiers.mjs";

/** The repo's flows/ folder. */
export const SOURCES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "flows");

/**
 * A frontmatter subset: `key: value` lines; values are a double-quoted JSON string, `true`,
 * `false`, a `[a, b]` list of bare words, or a bare word or phrase. Anything else throws.
 * Returns { front, body }.
 */
export function parseFrontmatter(text, where = "source") {
  const src = String(text).replace(/\r\n/g, "\n");
  if (!src.startsWith("---\n")) return { front: {}, body: src };
  const end = src.indexOf("\n---\n", 4);
  if (end < 0) throw new Error(`${where}: frontmatter is not closed`);
  const front = {};
  for (const line of src.slice(4, end).split("\n")) {
    if (!line.trim()) continue;
    const m = /^([a-z][a-z-]*):\s*(.*)$/.exec(line);
    if (!m) throw new Error(`${where}: frontmatter line ${JSON.stringify(line)} isn't key: value`);
    const [, key, raw] = m;
    if (key in front) throw new Error(`${where}: frontmatter key ${key} appears twice`);
    let value;
    if (raw.startsWith('"')) value = JSON.parse(raw);
    else if (raw === "true" || raw === "false") value = raw === "true";
    else if (raw.startsWith("[")) {
      if (!raw.endsWith("]")) throw new Error(`${where}: list for ${key} isn't closed`);
      value = raw.slice(1, -1).split(",").map((s) => s.trim()).filter(Boolean);
      for (const v of value) if (!/^[\w-]+$/.test(v)) throw new Error(`${where}: list item ${JSON.stringify(v)} for ${key} isn't a bare word`);
    } else value = raw;
    front[key] = value;
  }
  return { front, body: src.slice(end + 5) };
}

const mdFiles = (dir) =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort()
    : [];

function readKind(dir, kind) {
  return mdFiles(path.join(dir, kind)).map((f) => {
    const file = `${kind}/${f}`;
    const { front, body } = parseFrontmatter(fs.readFileSync(path.join(dir, kind, f), "utf8"), file);
    return { file, name: f.slice(0, -3), front, body };
  });
}

/** Everything under a flows/ folder, as plain data (so tests can mutate a copy). */
export function loadSources(dir = SOURCES_DIR) {
  const tiers = checkTable(JSON.parse(fs.readFileSync(path.join(dir, "tiers.json"), "utf8")));
  const parts = Object.fromEntries(mdFiles(path.join(dir, "parts")).map((f) => [f.slice(0, -3), fs.readFileSync(path.join(dir, "parts", f), "utf8").replace(/\r\n/g, "\n")]));
  const wfDir = path.join(dir, "workflows");
  const wfFiles = fs.readdirSync(wfDir).filter((f) => f.endsWith(".js")).sort();
  const workflows = wfFiles.filter((f) => !f.startsWith("_")).map((f) => ({ file: `workflows/${f}`, name: f.slice(0, -3), text: fs.readFileSync(path.join(wfDir, f), "utf8").replace(/\r\n/g, "\n") }));
  const prelude = fs.readFileSync(path.join(wfDir, "_prelude.js"), "utf8").replace(/\r\n/g, "\n");
  return { tiers, parts, presets: readKind(dir, "presets"), blocks: readKind(dir, "blocks"), roles: readKind(dir, "roles"), workflows, prelude };
}
