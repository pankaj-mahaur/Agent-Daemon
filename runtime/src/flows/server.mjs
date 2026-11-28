#!/usr/bin/env node
// The flows plugin's read-only server entry (plugin-skills-workflows 03 §2.1, §9); F1b ships
// it as server/flows.mjs. F1a has one verb:
//   node server/flows.mjs context --host claude-code --project <dir> [--section prove]
// The host substitutes ${CLAUDE_PLUGIN_ROOT} and ${CLAUDE_PROJECT_DIR} only in the command text
// (S-INJECT), so everything arrives as arguments. It always exits 0 and prints only lines of
// context.mjs's grammar: an error is the line `flows-context: error <code>`, never a stack, so
// a preset never aborts on it and falls back to its own table.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeContext } from "./context.mjs";

/** Parse argv; returns { verb, host, project, section } or null when anything is off. */
export function parseArgs(argv) {
  const [verb, ...rest] = argv;
  if (verb !== "context") return null;
  const out = { verb, host: null, project: null, section: null };
  for (let i = 0; i < rest.length; i += 2) {
    const [k, v] = [rest[i], rest[i + 1]];
    if (typeof v !== "string") return null;
    if (k === "--host" && out.host === null) out.host = v;
    else if (k === "--project" && out.project === null) out.project = v;
    else if (k === "--section" && out.section === null) out.section = v;
    else return null;
  }
  if (out.host !== "claude-code") return null;
  if (out.section !== null && out.section !== "prove") return null;
  return out;
}

export function main(argv = process.argv.slice(2), { write = (s) => process.stdout.write(s), cwd = process.cwd(), env = process.env } = {}) {
  const args = parseArgs(argv);
  if (!args) {
    write("flows-context: error bad-args\n");
    return 0;
  }
  // An empty ${CLAUDE_PROJECT_DIR} means the session's own folder.
  const project = path.resolve(cwd, args.project || ".");
  try {
    const { lines } = computeContext({ project, host: args.host, section: args.section, env, serverDir: path.dirname(fileURLToPath(import.meta.url)) });
    write(lines.join("\n") + "\n");
  } catch {
    write("flows-context: error internal\n");
  }
  return 0;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === self) process.exitCode = main();
