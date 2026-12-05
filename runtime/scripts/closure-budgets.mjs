// Per-closure size budgets and forbidden imports (Phase D, H3). Each shipped tree (the
// npm memory package's dist, the plugin's server/) has a file count and byte budget
// and its own forbidden lists, on top of the closure scanner's shared rules
// (build-memory-package.mjs). The builds refuse a tree over budget; the budget test
// (test/mcp-closure-budgets.test.mjs) runs on all three OSes in CI.
//
// Bytes are counted with CRLF read as LF, so a Windows checkout measures the same.
// Raising a budget is a reviewed change: say in the commit what grew and why.
// The scanner already refuses its own forbidden packages in every tree (FORBIDDEN_BARE).

import fs from "node:fs";
import path from "node:path";

export const BUDGETS = Object.freeze({
  // Measured 5 Dec 2026: 196 files, 1,984,414 bytes.
  // 5 Dec 2026, Phase D: raised 225 -> 230 (measured 230 files, 2,193,201 bytes). Each addition is reached from
  // the package's own entries: G2.1 memory/regress.mjs (report read side); G1.2
  // hooks/host-adapters.mjs (dispatcher); G4.2/G4.3 hooks/claim-check.mjs, memory/claims.mjs,
  // memory/session-extras.mjs (the Stop route, the schema v7 migration); G1.4
  // memory/rule-sync-cli.mjs and rules/sync.mjs (the package CLI's `rules sync`, lazy-loaded);
  // G2.2 memory/anchors/tables.mjs (the schema v9 migration, recall's anchor flags); G4.1c
  // rules/audit.mjs (the rule hook's audit rows) and rules/native-mirrors.mjs (the package CLI's
  // `rules mirror`, and uninstall removes mirrors). G2.3: 231, memory/consolidate.mjs (the
  // review checklist's hygiene line; the hygiene pass lives in that file, not modules of its own).
  "memory-package": Object.freeze({
    maxFiles: 231,
    maxBytes: 2_300_000,
    forbiddenPaths: [/^src\/engine\//, /^src\/harness\//, /^src\/tui\//, /^src\/cli-full\.mjs$/, /^src\/instrument\.mjs$/, /^src\/auth\//, /^src\/orchestration\//, /^src\/daemon\//],
    forbiddenBare: ["chokidar"],
  }),
  // Measured 5 Dec 2026: 124 files, 1,217,720 bytes.
  // 5 Dec 2026, Phase D: 151 files. G2.1: the plugin's report shows the repeat-mistake rate, so
  // memory/regress.mjs (its read side) ships; the regress command is CLI-only (regress-cli.mjs).
  // G1.2: the hook adapters (hooks/host-adapters.mjs) ship with the dispatcher.
  // G4.2/G4.3: the Stop route runs hooks/claim-check.mjs (memory/claims.mjs), and opening the
  // store runs the schema v7 migration (memory/session-extras.mjs); the config verbs stay CLI-only.
  // G2.2: opening the store runs the schema v9 migration and recall reads the anchor flags
  // (memory/anchors/tables.mjs). G4.1c: the rule hook appends audit rows (rules/audit.mjs).
  // Measured 152 files, 1,355,051 bytes. G1.4 rule sync, G3.2 session search and the G4.1c
  // native mirrors add nothing here.
  "plugin-server": Object.freeze({
    maxFiles: 152,
    maxBytes: 1_400_000,
    // The installer and the CLI never run inside a plugin; a plugin can't install npm packages.
    forbiddenPaths: [/^src\/engine\//, /^src\/harness\//, /^src\/tui\//, /^src\/cli-full\.mjs$/, /^src\/cli\.mjs$/, /^src\/instrument\.mjs$/, /^src\/auth\//, /^src\/orchestration\//, /^src\/daemon\//, /^src\/memory-install\//],
    forbiddenBare: ["chokidar", "jsonc-parser", "smol-toml"],
  }),
});

/** Bytes of a file with CRLF counted as LF. */
export function fileBytes(file) {
  const buf = fs.readFileSync(file);
  let crlf = 0;
  for (let i = 1; i < buf.length; i++) if (buf[i] === 0x0a && buf[i - 1] === 0x0d) crlf++;
  return buf.length - crlf;
}

/** The size of a closure: { files, bytes }. */
export function closureSize(files, root) {
  let bytes = 0;
  for (const rel of files) bytes += fileBytes(path.join(root, rel));
  return { files: files.length, bytes };
}

/**
 * Every way a closure breaks its budget; [] when it is within it.
 * @param {string} name a key of BUDGETS
 * @param {{files: string[], bare: string[]}} c the closure (build-memory-package.mjs closure())
 */
export function checkBudget(name, c, root, budgets = BUDGETS) {
  const b = budgets[name];
  if (!b) throw new Error(`no closure budget named ${name}`);
  const problems = [];
  for (const rel of c.files) if (b.forbiddenPaths.some((re) => re.test(rel))) problems.push(`${name}: ${rel} is forbidden in this tree`);
  for (const bare of c.bare) if (b.forbiddenBare.includes(bare)) problems.push(`${name}: imports ${bare}, forbidden in this tree`);
  const size = closureSize(c.files, root);
  if (size.files > b.maxFiles) problems.push(`${name}: ${size.files} files, over the budget of ${b.maxFiles}`);
  if (size.bytes > b.maxBytes) problems.push(`${name}: ${size.bytes} bytes, over the budget of ${b.maxBytes}`);
  return problems;
}
