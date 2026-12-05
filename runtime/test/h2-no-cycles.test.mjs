// Plan H2 (Phase D): no import cycles in the split episodic modules or the service layer,
// and no data module under src/memory/ imports a service (services sit above memory;
// the verbs' renderers there, *-cli.mjs, are callers and may).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { specifiers } = await import("../scripts/build-memory-package.mjs");
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const rel = (f) => path.relative(SRC, f).split(path.sep).join("/");

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith(".mjs") ? [path.join(dir, e.name)] : []));
}
/** Static and literal dynamic relative imports of a file, as absolute paths. */
function edges(file) {
  return specifiers(fs.readFileSync(file, "utf8")).filter((s) => s.startsWith(".")).map((s) => path.resolve(path.dirname(file), s.split("?")[0]));
}
/** The first cycle reachable inside `files` (an array of paths), or null. */
export function findCycle(files) {
  const inSet = new Set(files);
  const state = new Map();
  const stack = [];
  const visit = (f) => {
    state.set(f, 1);
    stack.push(f);
    for (const g of edges(f)) {
      if (!inSet.has(g)) continue;
      if (state.get(g) === 1) return [...stack.slice(stack.indexOf(g)), g].map(rel);
      if (!state.has(g)) {
        const c = visit(g);
        if (c) return c;
      }
    }
    stack.pop();
    state.set(f, 2);
    return null;
  };
  for (const f of files) if (!state.has(f)) {
    const c = visit(f);
    if (c) return c;
  }
  return null;
}

const SCOPE = [path.join(SRC, "memory", "episodic.mjs"), ...walk(path.join(SRC, "memory", "episodic")), ...walk(path.join(SRC, "services"))];

test("the episodic modules and the services have no import cycle", () => {
  assert.equal(findCycle(SCOPE), null);
});

test("the cycle finder does find a cycle", () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(SRC), "..", ".h2-cycle-"));
  try {
    fs.writeFileSync(path.join(dir, "a.mjs"), 'import "./b.mjs";\n');
    fs.writeFileSync(path.join(dir, "b.mjs"), 'export * from "./a.mjs";\n');
    assert.ok(findCycle([path.join(dir, "a.mjs"), path.join(dir, "b.mjs")]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("no data module under src/memory imports a service", () => {
  for (const f of walk(path.join(SRC, "memory")).filter((x) => !x.endsWith("-cli.mjs"))) {
    for (const g of edges(f)) assert.ok(!rel(g).startsWith("services/"), `${rel(f)} imports ${rel(g)}`);
  }
});
