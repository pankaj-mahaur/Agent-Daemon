import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs, matchFiles, quickSelection, fmt, SEAM_TESTS, SANDBOX_SEAM_TESTS } from "../scripts/ci-local.mjs";

test("ci:local arguments: --quick, repeatable --file, unknown refused", () => {
  assert.deepEqual(parseArgs(["--quick", "--file", "review", "--file=hook*"]), { quick: true, files: ["review", "hook*"], help: false, allowRealHome: false });
  assert.throws(() => parseArgs(["--file"]), /needs a pattern/);
  assert.throws(() => parseArgs(["--nope"]), /unknown argument/);
});

test("--file matches by substring, * is a wildcard", () => {
  const f = ["test/review.test.mjs", "test/review-gate.test.mjs", "test/hook-latency.test.mjs"];
  assert.deepEqual(matchFiles(f, ["review"]), f.slice(0, 2));
  assert.deepEqual(matchFiles(f, ["hook-*.test"]), [f[2]]);
});

test("--quick picks changed tests, tests named after a changed module, and importers", () => {
  const tests = ["test/review.test.mjs", "test/review-gate.test.mjs", "test/other.test.mjs", "test/uses.test.mjs", "test/x.test.mjs"];
  const read = (f) => (f === "test/uses.test.mjs" ? `import { a } from "../src/review.mjs";` : "");
  const sel = quickSelection(["runtime/src/review.mjs", "runtime/test/x.test.mjs", "docs/a.md", "README.md"], tests, read);
  assert.deepEqual(sel, ["test/review-gate.test.mjs", "test/review.test.mjs", "test/uses.test.mjs", "test/x.test.mjs"]);
  assert.deepEqual(quickSelection(["docs/a.md"], tests, read), []);
});

test("the seam list names test files and fmt reads well", () => {
  for (const s of [...SEAM_TESTS, ...SANDBOX_SEAM_TESTS]) assert.match(s, /^test\/.+\.test\.mjs$/);
  assert.equal(fmt(900), "900 ms");
  assert.equal(fmt(65000), "1 min 5 s");
});

test("the isolated home points every home variable inside one folder", async () => {
  const { isolatedEnv } = await import("../scripts/ci-local.mjs");
  const e = isolatedEnv("/tmp/h");
  for (const k of ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) assert.ok(e[k].replaceAll("\\", "/").startsWith("/tmp/h"), k);
});

// The plan is made of the Linux sandbox's own paths; on Windows path.join would spell them with backslashes, and no sandbox runs there.
test("the sandbox covers each real tool home, and only on Linux", { skip: process.platform === "win32" && "the sandbox is Linux only" }, async () => {
  const { bindPlan, sandboxArgs } = await import("../scripts/ci-local.mjs");
  const plan = bindPlan(["/h", "/h", "/p"], "/s", { exists: (x) => x === "/h/.config/Code/User" });
  const dsts = plan.map((b) => b[1]);
  for (const rel of [".agent-daemon", ".claude", ".claude.json", ".codex", ".gemini", ".cursor"]) for (const h of ["/h", "/p"]) assert.ok(dsts.includes(`${h}/${rel}`), `${h}/${rel}`);
  assert.ok(dsts.includes("/h/.config/Code/User") && !dsts.includes("/p/.config/Code/User"));
  assert.equal(plan.find((b) => b[1] === "/h/.claude.json")[2], true);
  assert.equal(sandboxArgs([], { platform: "win32" }), null);
  assert.deepEqual(sandboxArgs([["/a", "/b"]], { platform: "linux", probe: false }), ["--dev-bind", "/", "/", "--die-with-parent", "--bind", "/a", "/b"]);
});
