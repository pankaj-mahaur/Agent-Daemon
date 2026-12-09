// The memory package's recall-context file (the branch/paths/commits a session's context
// job writes): a test seeds it and reads it back. The package exports no API for it, so this
// test-only helper loads the module by its location next to the package's own package.json:
// a git install keeps it under src/, the published package under dist/src/. ad's own code
// never reaches into the package like this (check-memory-imports.mjs covers it).

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);

export async function recallContext() {
  const base = path.dirname(require.resolve("agent-daemon-memory/package.json"));
  for (const dir of ["dist/src", "src"]) {
    const file = path.join(base, dir, "memory", "recall-context.mjs");
    if (fs.existsSync(file)) return import(pathToFileURL(file).href);
  }
  throw new Error(`agent-daemon-memory has no recall-context module under ${base}`);
}
