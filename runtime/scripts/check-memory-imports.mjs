#!/usr/bin/env node
// Fails when ad code reaches into agent-daemon-memory by a path its exports map does not
// list. ad may use only the product's public entry points (".", "./api", "./hooks",
// "./mcp", "./cli", "./text", "./package.json"); a deep path would tie ad to the product's
// internal file layout. Usage: node scripts/check-memory-imports.mjs [dir ...]
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { PRODUCT } from "../src/product.mjs";

const SELF = fileURLToPath(import.meta.url);
const RUNTIME = join(dirname(SELF), "..");
const PKG = PRODUCT.package;
const SKIP = new Set(["node_modules", ".git", "fixtures"]);
const EXT = /\.(mjs|cjs|js|ts|mts)$/;
// A module specifier of the package (whole name, optional subpath) in an import position:
// `from "…"`, `import "…"`, `import("…")`, `require("…")`, `require.resolve("…")`,
// `import.meta.resolve("…")`. Plain strings (file names in fixtures) are not imports.
const SPEC = new RegExp(
  `(?:\\bfrom\\s*|\\bimport\\s*\\(?\\s*|\\brequire(?:\\.resolve)?\\s*\\(\\s*|\\bresolve\\s*\\(\\s*)(["'\`])${PKG}(/[^"'\`\\s]*)?\\1`,
  "g",
);

export const DEFAULT_DIRS = ["src", "scripts", "bin", "testkit", "test"].map((d) => join(RUNTIME, d));

export function allowedSubpaths() {
  const req = createRequire(join(RUNTIME, "package.json"));
  const pkg = JSON.parse(readFileSync(req.resolve(`${PKG}/package.json`), "utf8"));
  return new Set(Object.keys(pkg.exports || {}).map((k) => (k === "." ? "" : k.slice(1))));
}

export function scanText(text, allowed) {
  const bad = [];
  for (const m of text.matchAll(SPEC)) {
    const sub = m[2] || "";
    if (!allowed.has(sub)) bad.push(`${PKG}${sub}`);
  }
  return bad;
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (EXT.test(name)) yield p;
  }
}

// Files whose job is to name deep paths as bad examples.
const SELF_FILES = new Set([SELF, join(RUNTIME, "test", "memory-dependency.test.mjs")].map((p) => resolve(p)));

export function check(dirs = DEFAULT_DIRS, allowed = allowedSubpaths()) {
  const problems = [];
  for (const dir of dirs) {
    for (const file of walk(dir)) {
      if (SELF_FILES.has(resolve(file))) continue;
      for (const spec of scanText(readFileSync(file, "utf8"), allowed)) {
        problems.push(`${relative(RUNTIME, file)}: ${spec}`);
      }
    }
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(SELF)) {
  const args = process.argv.slice(2);
  const problems = check(args.length ? args.map((a) => resolve(a)) : DEFAULT_DIRS);
  if (problems.length) {
    console.error(`${PKG} imported by a path outside its exports map:`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  console.log(`${PKG} imports: public entry points only`);
}
