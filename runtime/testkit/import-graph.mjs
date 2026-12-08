// The import graph of runtime source files, for tests that check what a module loads.
// specifiers(): every literal static import/export-from and import("...") in a source.
// closure(): the relative-import closure of some entry files (paths relative to root).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SPEC_RE = /(?:^|[^\w$."'`])(?:import|export)\s*(?:[\w${},*\s]+?\s*from\s*)?["']([^"']+)["']|(?:^|[^\w$."'`])import\(\s*["']([^"']+)["']\s*\)/g;

export function specifiers(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  return [...code.matchAll(SPEC_RE)].map((m) => m[1] ?? m[2]);
}

export function closure(entries, root = RUNTIME) {
  const seen = new Set();
  const bare = new Set();
  const problems = [];
  const queue = entries.map((e) => path.join(root, e));
  while (queue.length) {
    const file = queue.pop();
    const rel = path.relative(root, file).split(path.sep).join("/");
    if (seen.has(rel)) continue;
    seen.add(rel);
    let src;
    try {
      src = fs.readFileSync(file, "utf8");
    } catch {
      problems.push(`${rel} is imported but missing`);
      continue;
    }
    for (const spec of specifiers(src)) {
      if (spec.startsWith("node:")) continue;
      if (spec.startsWith(".")) queue.push(path.resolve(path.dirname(file), spec.split("?")[0]));
      else bare.add(spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]);
    }
  }
  return { files: [...seen].sort(), bare: [...bare].sort(), problems };
}
