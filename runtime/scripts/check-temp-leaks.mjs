#!/usr/bin/env node
// Temp-folder leak check (FINAL-PLAN A2 / §7 W7): runs a test command with a fresh,
// empty TMPDIR and a scratch HOME, then lists what the run left in that TMPDIR,
// grouped by prefix. Exit 1 when anything of ad's (ad-*, agent-daemon-*) is left,
// 2 when the test command itself failed. A killed run may leave folders behind; a
// normal run must leave none.
//   node runtime/scripts/check-temp-leaks.mjs                 # npm test
//   node runtime/scripts/check-temp-leaks.mjs -- node --test test/journal.test.mjs
// Keeps the scratch folders only with --keep. The paths stay short: some tests put
// the temp path inside file names and sockets.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** "ad-drain-xDwZqq" → "ad-drain"; mkdtemp adds six characters. */
export const prefixOf = (name) => name.replace(/[-_.]?[A-Za-z0-9]{6}$/, "") || name;

/** Is this leftover ad's own (the check fails on it)? Others (node's compile cache) are listed only. */
export const isOurs = (name) => /^(?:ad|agent-daemon)[-_]/.test(name);

/** → [{prefix, count, ours}] sorted by count, for the names left in a folder. */
export function groupLeftovers(names) {
  const by = new Map();
  for (const n of names) by.set(prefixOf(n), (by.get(prefixOf(n)) ?? 0) + 1);
  return [...by].map(([prefix, count]) => ({ prefix, count, ours: isOurs(prefix) })).sort((a, b) => b.count - a.count || a.prefix.localeCompare(b.prefix));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dash = process.argv.indexOf("--");
  const cmd = dash > 0 ? process.argv.slice(dash + 1) : [process.platform === "win32" ? "npm.cmd" : "npm", "test"];
  const keep = process.argv.includes("--keep");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "leakchk-"));
  const tmp = path.join(base, "t");
  const home = path.join(base, "h");
  fs.mkdirSync(tmp);
  fs.mkdirSync(home);
  const env = { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp, HOME: home, USERPROFILE: home };
  delete env.AD_ROOT;
  const started = Date.now();
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd: RUNTIME, env, stdio: ["ignore", "inherit", "inherit"], shell: process.platform === "win32" });
  const left = fs.readdirSync(tmp);
  const groups = groupLeftovers(left);
  const ours = groups.filter((g) => g.ours);
  console.log(`\ntemp leak check: ${cmd.join(" ")} exited ${r.status} in ${Math.round((Date.now() - started) / 1000)} s; ${left.length} entries left in TMPDIR, ${ours.reduce((n, g) => n + g.count, 0)} of them ad's`);
  for (const g of groups) console.log(`  ${String(g.count).padStart(4)}  ${g.prefix}${g.ours ? "" : "  (not ad's)"}`);
  if (keep) console.log(`kept: ${base}`);
  else fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  process.exit(ours.length ? 1 : r.status === 0 ? 0 : 2);
}
