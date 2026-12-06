// O15 / FD33 wiring: `Workflow|Agent` joins ad's tool.before matcher only while
// `flows enforce on` is set; `flows enforce off` and `flows uninstall` put the settings file
// back byte for byte; default installs keep `Bash|PowerShell|Write|Edit`; Codex never gets it.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ad-flows-o15-"));
process.env.HOME = ROOT;
process.env.USERPROFILE = ROOT;
for (const k of ["AD_ROOT", "AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "CLAUDE_CONFIG_DIR", "AD_TOOL_SHELL", "AD_WORKER"]) delete process.env[k];
after(() => fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const { flowsMain } = await import("../src/flows/cli.mjs");
const EH = await import("../src/flows/enforce-hook.mjs");
const { routesFor } = await import("../src/hooks/routes.mjs");
const { planClaudeSetup, applyOps, MEMORY_STEPS } = await import("../src/memory-install/setup.mjs");
const { launcherFile } = await import("../src/memory/launch/dists.mjs");

let n = 0;
// A home with memory setup's own tool.before entry (the launcher's), as a default install writes it.
function home() {
  const h = path.join(ROOT, `h${++n}`);
  const root = path.join(h, ".agent-daemon");
  fs.mkdirSync(path.join(root, "flows"), { recursive: true });
  fs.mkdirSync(path.join(h, ".claude"), { recursive: true });
  const routes = routesFor(MEMORY_STEPS, "claude").filter((r) => r.event === "tool.before");
  const base = '{\n  "model": "opus", // mine\n  "hooks": {\n    "PreToolUse": [\n      { "matcher": "Bash", "hooks": [{ "type": "command", "command": "echo hi" }] }\n    ]\n  }\n}\n';
  const plan = planClaudeSetup(base, { launcher: launcherFile(root), routes, marker: true, file: path.join(h, ".claude", "settings.json") });
  const text = applyOps(plan.body, plan.ops).text;
  const file = path.join(h, ".claude", "settings.json");
  fs.writeFileSync(file, text);
  return { h, root, file, text };
}

const ctx = (H) => ({ home: H.h, root: H.root, env: {} });
const TOKEN = async () => ({ token: { test: true } });
const run = async ({ h, root }, argv, o = {}) => {
  const lines = [];
  const code = await flowsMain(argv, { out: (l) => lines.push(String(l)), env: {}, home: h, root, isTTY: () => true, now: new Date("2026-12-06T00:00:00Z"), cwd: h, isToken: (t) => Boolean(t?.test), token: TOKEN, recompile: async () => {}, ...o });
  return { code, lines };
};

test("default install: the tool.before matcher is exactly Bash|PowerShell|Write|Edit (golden); Codex never gets Workflow|Agent", () => {
  const { text } = home();
  assert.equal(EH.BASE_MATCHER, "Bash|PowerShell|Write|Edit");
  assert.equal(EH.WIRED_MATCHER, "Bash|PowerShell|Write|Edit|Workflow|Agent");
  assert.match(text, /"matcher": "Bash\|PowerShell\|Write\|Edit",/);
  assert.doesNotMatch(text, /Workflow|Agent"/);
  for (const steps of [[], ["flows-profile-check"]]) assert.doesNotMatch(routesFor(steps, "codex").map((r) => r.matcher ?? "").join(" "), /Workflow|Agent/);
});

test("enforce on wires the matcher; enforce off puts the file back byte for byte", async () => {
  const H = home();
  assert.equal((await run(H, ["enforce", "on"])).code, 0);
  const on = fs.readFileSync(H.file, "utf8");
  assert.equal(on, H.text.replace('"matcher": "Bash|PowerShell|Write|Edit"', '"matcher": "Bash|PowerShell|Write|Edit|Workflow|Agent"'), "only the matcher changed");
  assert.equal(EH.enforceWired(ctx(H)), true);
  const ledger = JSON.parse(fs.readFileSync(path.join(H.root, "flows", "ledger.json"), "utf8"));
  assert.equal(ledger.items.filter((i) => i.kind === "hook-matcher").length, 1);
  assert.equal((await run(H, ["enforce", "on"])).code, 0, "on twice is a no-op");
  assert.equal(fs.readFileSync(H.file, "utf8"), on);
  assert.equal((await run(H, ["enforce", "off"])).code, 0);
  assert.equal(fs.readFileSync(H.file, "utf8"), H.text);
  assert.equal(fs.existsSync(path.join(H.root, "flows", "ledger.json")), false, "no flows items left");
});

test("flows uninstall takes the matcher back exactly", async () => {
  const H = home();
  await run(H, ["enforce", "on"]);
  assert.notEqual(fs.readFileSync(H.file, "utf8"), H.text);
  const r = await run(H, ["uninstall"]);
  assert.equal(r.code, 0, r.lines.join("\n"));
  assert.equal(fs.readFileSync(H.file, "utf8"), H.text);
});

test("the agent's shell changes nothing: no matcher, no ledger", async () => {
  const H = home();
  assert.equal((await run(H, ["enforce", "on"], { isTTY: () => false })).code, 1);
  assert.equal((await run(H, ["enforce", "on"], { env: { AD_TOOL_SHELL: "1" } })).code, 1);
  assert.equal(fs.readFileSync(H.file, "utf8"), H.text);
  assert.equal(fs.existsSync(path.join(H.root, "flows", "ledger.json")), false);
});

test("a matcher the user changed after wiring is left as it is on off", async () => {
  const H = home();
  await run(H, ["enforce", "on"]);
  const mine = fs.readFileSync(H.file, "utf8").replace("Workflow|Agent", "Workflow|Agent|Read");
  fs.writeFileSync(H.file, mine);
  const r = await run(H, ["enforce", "off"]);
  assert.equal(r.code, 0);
  assert.equal(fs.readFileSync(H.file, "utf8"), mine);
  assert.ok(r.lines.some((l) => /left as it is/.test(l)));
});

test("no settings file: on never creates one, and says how to wire it", async () => {
  const H = home();
  fs.rmSync(H.file);
  const r = await run(H, ["enforce", "on"]);
  assert.equal(r.code, 0);
  assert.equal(fs.existsSync(H.file), false);
  assert.ok(r.lines.some((l) => /run setup/.test(l)));
});

test("doctor: off / on but not compiled / on, compiled and wired", async () => {
  const H = home();
  assert.equal(EH.enforceDoctorRow(ctx(H)), null, "never saved: no row (no flows lines without flows)");
  await run(H, ["enforce", "off"]);
  assert.match(EH.enforceDoctorRow(ctx(H)).note, /^off/);
  await run(H, ["enforce", "on"]);
  const row = EH.enforceDoctorRow(ctx(H));
  assert.equal(row.ok, false);
  assert.match(row.note, /not compiled/);
  const flows = JSON.parse(fs.readFileSync(path.join(H.root, "flows", "config.json"), "utf8")).enforce.compiled;
  fs.writeFileSync(path.join(H.root, "guards.json"), JSON.stringify({ version: 1, generation: 1, projects: {}, global: { rules: [] }, ruleCount: 0, flows }));
  assert.deepEqual([EH.enforceDoctorRow(ctx(H)).ok, /compiled and wired/.test(EH.enforceDoctorRow(ctx(H)).note)], [true, true]);
  fs.writeFileSync(H.file, H.text);
  assert.match(EH.enforceDoctorRow(ctx(H)).note, /isn't wired/);
});

test("flows ledger writers share one lock: interleaved enforce on and allow --write keep both items", async () => {
  const H = home();
  const project = path.join(H.h, "proj");
  fs.mkdirSync(project);
  const { writeAllowRules, withFlowsLedgerLock } = await import("../src/flows/allow-write.mjs");
  // Hold the lock, start both writers, release: each must read the other's write.
  let release;
  const held = withFlowsLedgerLock(H.root, () => new Promise((r) => (release = r)));
  await new Promise((r) => setTimeout(r, 20));
  const a = EH.wireEnforce({ home: H.h, env: {}, root: H.root });
  const b = writeAllowRules({ project, root: H.root });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fs.existsSync(path.join(H.root, "flows", "ledger.json")), false, "both wait for the lock");
  release();
  await held;
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.code, 0);
  assert.equal(rb.code, 0, rb.lines.join("\n"));
  const kinds = JSON.parse(fs.readFileSync(path.join(H.root, "flows", "ledger.json"), "utf8")).items.map((i) => i.kind);
  assert.ok(kinds.includes("hook-matcher") && kinds.includes("allow-rule"), kinds.join(","));
});
