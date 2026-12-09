#!/usr/bin/env node
// `npm run ci:local` (from runtime/): the gate to pass before every push or PR. GitHub runs only
// the lints on a PR (test.yml); the tests run here, and the full OS matrix runs nightly
// (nightly.yml). The steps are the fast CI set:
//
//   lint (node --check on src/), skills lint, doc links, brand lint, memory imports,
//   then the test suite with --test-concurrency=<cpus> and CI=true (the speed budgets are
//   GitHub's, which run on shared runners).
//
//   --quick           only the test files changed against origin/main (committed, staged,
//                     unstaged and untracked), plus their dependents found by name: a test
//                     file named after the changed module, or one that imports it
//   --file <pattern>  only test files whose path contains <pattern> (`*` matches anything);
//                     repeat it for several. The lints still run.
//   --allow-real-home without a filesystem sandbox (see below) the full suite is refused;
//                     this runs it anyway, knowing it can write into the real ~/.agent-daemon
//   --help
//
// Isolation: every step runs with a throwaway HOME (and USERPROFILE, XDG_*, CLAUDE_CONFIG_DIR,
// the engine's home variable). `ad` reads the passwd home on purpose, so that is not enough:
// on Linux with bubblewrap (`bwrap`) every step also runs inside `bwrap --dev-bind / /` with a
// temp dir bound over the real ~/.agent-daemon, ~/.claude, ~/.claude.json, ~/.codex, ~/.gemini,
// ~/.cursor and ~/.config/Code/User. Elsewhere (macOS, Windows, no bwrap) the full suite needs
// --allow-real-home; --quick and --file run with a warning.
//
// AD_TOOL_SHELL=1 (an agent's shell) is never unset. The seam tests below refuse to run there
// by design, so they are skipped and counted, not failed: run them in your own terminal, or
// the nightly covers them. Exit code: 0 all green, 1 any real failure.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(RUNTIME, "..");

// Test files that refuse in an agent's shell (the commands they drive stop with "run this in your
// terminal"). Skipped, never failed, when AD_TOOL_SHELL=1.
export const SEAM_TESTS = [
  "test/accounts-reconcile.test.mjs",
  "test/harness-auth.test.mjs",
  "test/harness-auth-accounts.test.mjs",
  "test/harness-schedule.test.mjs",
];

export function parseArgs(argv) {
  const o = { quick: false, files: [], help: false, allowRealHome: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--quick") o.quick = true;
    else if (a === "--file") {
      if (!argv[i + 1] || argv[i + 1].startsWith("--")) throw new Error("--file needs a pattern");
      o.files.push(argv[++i]);
    } else if (a.startsWith("--file=")) o.files.push(a.slice(7));
    else if (a === "--allow-real-home") o.allowRealHome = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

const toRegExp = (p) => new RegExp(p.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*"));

export function matchFiles(files, patterns) {
  const res = patterns.map(toRegExp);
  return files.filter((f) => res.some((r) => r.test(f)));
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".test.mjs")) out.push(path.relative(RUNTIME, p).split(path.sep).join("/"));
  }
  return out;
}

const git = (args) => spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });

// Paths (repo-relative) changed against origin/main, plus the working tree.
export function changedPaths() {
  const base = git(["merge-base", "origin/main", "HEAD"]);
  const from = base.status === 0 ? base.stdout.trim() : "HEAD";
  const lists = [
    git(["diff", "--name-only", "--diff-filter=d", from]),
    git(["ls-files", "--others", "--exclude-standard"]),
  ];
  return [...new Set(lists.flatMap((r) => (r.status === 0 ? r.stdout.split("\n") : [])).filter(Boolean))];
}

// Test files for a set of changed paths (relative to the repo root): changed test files, the tests
// named after a changed module, and the tests that import one.
export function quickSelection(changed, tests, read = (f) => fs.readFileSync(path.join(RUNTIME, f), "utf8")) {
  const picked = new Set();
  const stems = new Set();
  for (const c of changed) {
    if (!c.startsWith("runtime/")) continue;
    const rel = c.slice("runtime/".length);
    if (tests.includes(rel)) { picked.add(rel); continue; }
    if (!/\.(mjs|js|cjs|json)$/.test(rel) || rel.startsWith("test/")) continue;
    const stem = path.basename(rel).replace(/\.[^.]+$/, "");
    if (stem.length >= 3 && stem !== "index") stems.add(stem);
  }
  for (const t of tests) {
    if (picked.has(t)) continue;
    const base = path.basename(t).replace(/\.test\.mjs$/, "");
    let hit = [...stems].some((s) => base === s || base.startsWith(`${s}-`) || base.startsWith(`${s}.`));
    if (!hit && stems.size) {
      let text = "";
      try { text = read(t); } catch { /* unreadable: no match */ }
      hit = [...stems].some((s) => new RegExp(`/${s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")}\\.(mjs|js|json)["']`).test(text));
    }
    if (hit) picked.add(t);
  }
  return [...picked].sort();
}

export function fmt(ms) {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const sec = Math.round(ms / 100) / 10;
  if (sec < 60) return `${sec.toFixed(1)} s`;
  const t = Math.round(ms / 1000);
  return `${Math.floor(t / 60)} min ${t % 60} s`;
}

// Every step runs with a throwaway home, so a local run never touches the real ~/.agent-daemon,
// the engine home or ~/.claude. Set by main(), removed when it ends.
let ISOLATED = {};
let SANDBOX = null; // bwrap argv prefix, or null
// Test files that need a git the memory package trusts: root-owned, which an unprivileged sandbox
// shows as owned by "nobody" (65534), so the package fails closed and its journal drain never runs.
// Skipped, never failed, inside the bwrap sandbox: run them with --allow-real-home or let the nightly cover them.
export const SANDBOX_SEAM_TESTS = ["test/l5-repo-folder.test.mjs", "test/recall-hook.test.mjs"];
const KNOWN_REAL_HOME_WRITERS = ["test/memory-scope.test.mjs", "test/mcp-capture.test.mjs", "test/l7-s4-sweep.test.mjs"];

// bwrap prefix that hides the real tool homes behind temp dirs; null when it can't be used.
export function sandboxArgs(binds, { platform = process.platform, probe = true } = {}) {
  if (platform !== "linux") return null;
  if (probe) {
    const r = spawnSync("bwrap", ["--dev-bind", "/", "/", "--", "true"], { encoding: "utf8" });
    if (r.status !== 0) return null;
  }
  const args = ["--dev-bind", "/", "/", "--die-with-parent"];
  for (const [src, dst] of binds) args.push("--bind", src, dst);
  return args;
}

// The real paths to cover (under $HOME and the passwd home) and temp sources for them.
export function bindPlan(realHomes, scratch, { exists = fs.existsSync } = {}) {
  const rels = [".agent-daemon", ".claude", ".claude.json", ".codex", ".gemini", ".cursor"];
  const binds = [];
  let n = 0;
  for (const h of [...new Set(realHomes)]) {
    for (const rel of [...rels, ...(exists(path.join(h, ".config", "Code", "User")) ? [path.join(".config", "Code", "User")] : [])]) {
      const dst = path.join(h, rel);
      const src = path.join(scratch, String(n++));
      binds.push([src, dst, rel === ".claude.json"]);
    }
  }
  return binds;
}
export function isolatedEnv(home) {
  return {
    HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: path.join(home, ".config"), XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_STATE_HOME: path.join(home, ".local", "state"), XDG_CACHE_HOME: path.join(home, ".cache"),
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CODEX_HOME: path.join(home, ".codex"),
  };
}

function run(cmd, args, { cwd, env, quiet = true } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    if (SANDBOX) { args = [...SANDBOX, "--", cmd, ...args]; cmd = "bwrap"; }
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...ISOLATED, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.on("error", (e) => resolve({ code: 1, out: String(e), ms: Date.now() - t0 }));
    child.on("close", (code) => resolve({ code: code ?? 1, out, ms: Date.now() - t0 }));
  });
}

function srcFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) srcFiles(p, out);
    else if (e.name.endsWith(".mjs")) out.push(p);
  }
  return out;
}

async function syntaxCheck() {
  const t0 = Date.now();
  const files = srcFiles(path.join(RUNTIME, "src"));
  const bad = [];
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const f = files[next++];
      const r = await run(process.execPath, ["--check", f]);
      if (r.code !== 0) bad.push(`${path.relative(RUNTIME, f)}: ${r.out.trim().split("\n")[0]}`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(2, os.cpus().length) }, worker));
  return { code: bad.length ? 1 : 0, out: bad.join("\n"), ms: Date.now() - t0 };
}

async function main() {
  const o0 = parseArgs(process.argv.slice(2));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ad-ci-home-"));
  const scratch = path.join(home, ".binds");
  fs.mkdirSync(scratch);
  ISOLATED = isolatedEnv(home);
  const realHomes = [process.env.HOME, os.userInfo().homedir].filter(Boolean);
  const plan = bindPlan(realHomes, scratch);
  const created = []; // mount points that did not exist: removed again at the end
  for (const [src, dst, isFile] of plan) {
    if (isFile) { fs.writeFileSync(src, "{}\n"); if (!fs.existsSync(dst)) { fs.writeFileSync(dst, ""); created.push(dst); } }
    else { fs.mkdirSync(src, { recursive: true }); if (!fs.existsSync(dst)) { fs.mkdirSync(dst, { recursive: true }); created.push(dst); } }
  }
  SANDBOX = o0.help ? null : sandboxArgs(plan.map(([a, b]) => [a, b]));
  try {
    if (!SANDBOX && !o0.help) {
      console.log(`WARNING: no filesystem sandbox (needs Linux with bubblewrap on PATH): the real ~/.agent-daemon, ~/.claude and ~/.codex can be touched. ad reads the passwd home on purpose, so the temp HOME does not stop it. Known to write there: ${KNOWN_REAL_HOME_WRITERS.join(", ")} (and possibly others).`);
      if (!o0.quick && !o0.files.length && !o0.allowRealHome) {
        console.log("refused: the full suite needs --allow-real-home here. --quick and --file run without it.");
        return 1;
      }
    }
    return await mainIn(home);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    for (const d of created) { try { fs.rmdirSync(d); } catch { try { fs.unlinkSync(d); } catch { /* in use or not ours */ } } }
  }
}

async function mainIn(home) {
  const o = parseArgs(process.argv.slice(2));
  if (o.help) {
    console.log("npm run ci:local [-- --quick] [-- --file <pattern>]...\nSee the header of runtime/scripts/ci-local.mjs.");
    return 0;
  }
  const t0 = Date.now();
  console.log(`isolated home for every step: ${home} (removed afterwards); filesystem sandbox: ${SANDBOX ? "bwrap, real tool homes bound to temp dirs" : "none"}`);
  const cpus = os.availableParallelism ? os.availableParallelism() : os.cpus().length;
  const results = [];
  if (!process.version.startsWith("v22.")) console.log(`note: CI runs Node 22, this is ${process.version}: a timing-budget test may differ from CI.`);
  const record = (name, r, extra = "") => {
    results.push({ name, ok: r.code === 0, ms: r.ms, extra });
    console.log(`${r.code === 0 ? "pass" : "FAIL"}  ${name}  (${fmt(r.ms)})${extra ? `  ${extra}` : ""}`);
    if (r.code !== 0 && r.out) console.log(r.out.trim().split("\n").slice(-25).map((l) => `      ${l}`).join("\n"));
  };

  const lints = [
    ["lint (node --check src/)", () => syntaxCheck()],
    ["skills lint", () => run(process.execPath, ["runtime/scripts/lint-skills.mjs"], { cwd: ROOT })],
    ["doc links", () => run(process.execPath, ["runtime/scripts/check-doc-links.mjs"], { cwd: ROOT })],
    ["brand lint", () => run(process.execPath, ["runtime/scripts/check-brand.mjs", "--strict", "--tracked"], { cwd: ROOT })],
    ["memory imports", () => run(process.execPath, ["scripts/check-memory-imports.mjs"], { cwd: RUNTIME })],
  ];
  const settled = await Promise.all(lints.map(([, fn]) => fn()));
  lints.forEach(([name], i) => record(name, settled[i]));

  // Tests.
  const all = walk(RUNTIME).sort();
  let selected = all;
  let mode = "full suite";
  if (o.quick) {
    selected = quickSelection(changedPaths(), all);
    mode = "quick: changed files vs origin/main + dependents by name";
  }
  if (o.files.length) {
    selected = matchFiles(selected, o.files);
    mode = `--file ${o.files.join(", ")}`;
  }
  let skipped = [];
  if (process.env.AD_TOOL_SHELL === "1") {
    skipped = selected.filter((f) => SEAM_TESTS.includes(f));
    selected = selected.filter((f) => !SEAM_TESTS.includes(f));
    console.log(`AD_TOOL_SHELL=1 (an agent's shell): ${skipped.length} seam test file${skipped.length === 1 ? "" : "s"} skipped, they refuse to run here: run in your own terminal, or nightly covers them.`);
  }
  if (SANDBOX) {
    const gone = selected.filter((f) => SANDBOX_SEAM_TESTS.includes(f));
    selected = selected.filter((f) => !SANDBOX_SEAM_TESTS.includes(f));
    skipped = [...skipped, ...gone];
    if (gone.length) console.log(`sandbox: ${gone.length} test file${gone.length === 1 ? "" : "s"} skipped, they need a root-owned git that bwrap shows as another user (${gone.map((f) => path.basename(f)).join(", ")}): run with --allow-real-home in your own terminal, or nightly covers them.`);
  }
  if (!selected.length) {
    console.log(`skip  tests (${mode}): no test files selected`);
    results.push({ name: "tests", ok: true, ms: 0, extra: "none selected" });
  } else {
    const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ad-ci-local-")), "tests.tap");
    const args = ["--test", `--test-concurrency=${cpus}`, "--test-reporter=tap", ...(o.quick || o.files.length || skipped.length ? selected : [])];
    console.log(`tests (${mode}): ${o.quick || o.files.length || skipped.length ? selected.length : all.length} files, --test-concurrency=${cpus}, CI=true ...`);
    const r = await run(process.execPath, args, { cwd: RUNTIME, env: { CI: "true" } });
    fs.writeFileSync(log, r.out);
    const n = (k) => Number((r.out.match(new RegExp(`^# ${k} (\\d+)`, "m")) || [])[1] || 0);
    const failing = r.out.split("\n").filter((l) => /^not ok /.test(l));
    const counts = `${n("pass")} passed, ${n("fail")} failed, ${n("skipped")} skipped of ${n("tests")} tests`;
    // A run that printed no summary at all (crashed) is a failure whatever its exit code says.
    const ok = r.code === 0 && n("tests") > 0;
    record(`tests`, { code: ok ? 0 : 1, out: "", ms: r.ms }, counts);
    if (!ok) {
      console.log(failing.slice(0, 40).map((l) => `      ${l.slice(0, 160)}`).join("\n"));
      console.log(`      full log: ${log}`);
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log("");
  console.log(`ci:local ${failed.length ? "FAILED" : "passed"}: ${results.length - failed.length}/${results.length} steps green${failed.length ? ` (failed: ${failed.map((f) => f.name).join(", ")})` : ""}${skipped.length ? `, ${skipped.length} seam test files skipped` : ""}, ${fmt(Date.now() - t0)} total`);
  return failed.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().then((c) => { process.exitCode = c; }, (e) => { console.error(e.message); process.exitCode = 1; });
}
