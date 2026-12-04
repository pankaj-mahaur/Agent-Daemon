#!/usr/bin/env node
// Re-stamp the engine pin in the files that reproduce upstream text.
// Apache-2.0 §4(c): each such file names the source, the license and the
// pinned version in its first lines (test/attribution.test.mjs), and
// THIRD_PARTY_NOTICES.md names the pin (test/notices.test.mjs). A pin bump
// would otherwise fail both tests in every weekly upgrade PR.
//
//   node scripts/codex-restamp.mjs --from 0.163.0 --to 0.172.0 [--root <repo root>]
//
// Only the OLD pin is replaced, so other versions in a header ("unchanged
// since rust-v0.160.0") stay. This re-stamps; it does not re-verify that the
// upstream text is unchanged at the new tag: that is the reviewer's check
// (the upgrade PR body says so).

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ATTRIBUTED_FILES } from "../src/engine/attribution.mjs";

const HEADER_LINES = 10; // the attribution test reads this many
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replaces `from` with `to` in `text` where it is a whole version number. */
function swap(text, from, to) {
  return text.replace(new RegExp(`(?<![\\d.])${escapeRe(from)}(?![\\d]|\\.\\d)`, "g"), to);
}

/**
 * @param {{root: string, from: string, to: string}} p
 * @returns {string[]} the files (relative to root) that changed
 */
export function restamp({ root, from, to }) {
  const semver = /^\d+\.\d+\.\d+$/;
  if (!semver.test(from) || !semver.test(to)) throw new Error(`restamp: not a release version: ${from} -> ${to}`);
  const changed = [];
  const write = (rel, next, prev) => {
    if (next === prev) return;
    writeFileSync(path.join(root, rel), next);
    changed.push(rel);
  };
  for (const { file } of ATTRIBUTED_FILES) {
    const prev = readFileSync(path.join(root, file), "utf8");
    const lines = prev.split("\n");
    const head = swap(lines.slice(0, HEADER_LINES).join("\n"), from, to);
    write(file, [head, ...lines.slice(HEADER_LINES)].join("\n"), prev);
  }
  const notices = "THIRD_PARTY_NOTICES.md";
  const prev = readFileSync(path.join(root, notices), "utf8");
  write(notices, swap(prev, from, to), prev);
  return changed;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const root = path.resolve(arg("--root") ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".."));
  const from = arg("--from");
  const to = arg("--to");
  if (!from || !to) {
    console.error("usage: node scripts/codex-restamp.mjs --from <old pin> --to <new pin> [--root <dir>]");
    process.exit(2);
  }
  const changed = restamp({ root, from, to });
  console.log(changed.length ? `re-stamped ${from} -> ${to}: ${changed.join(", ")}` : `nothing names ${from}`);
}
