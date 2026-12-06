// `agent-daemon-memory accept --host claude-code|codex|cursor|vscode|gemini` (MCP launch plan L9,
// FINAL-PLAN A2b; the beta hosts from §7 W14):
// walk the activation path on the user's real host and write ONE acceptance record whose
// fields are the support matrix's (docs/support-matrix.md): host and version, OS, route,
// install command, tools visible, project bound, capture path, recall check, date.
//
// It reuses doctor (its --json rows: entry smoke, host checks, readiness, Codex /hooks trust)
// and changes nothing of the user's memory: the server probe runs the installed entry with
// AD_ROOT and --db in a throw-away folder (bound to a throw-away project), removed afterwards.
// What can't be checked safely from here (in-host recall, hook capture in a live session) is
// a manual step in the record, never guessed. No network. The only write is the record itself.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PRODUCT } from "../product.mjs";
import { hostById } from "./hosts.mjs";
import { readLedger } from "./ledger.mjs";
import { installedPlugin } from "./doctor-product.mjs";
import { codexVersionOf, doctor, smoke } from "./doctor.mjs";
import { makeContext } from "./install.mjs";

export const ACCEPT_SCHEMA = `${PRODUCT.package}/acceptance@1`;
export const ACCEPT_HOSTS = Object.freeze(["claude-code", "codex", "cursor", "vscode", "gemini"]);
// Hosts whose installer entry binds from the folder the host starts it in (not --project / CLAUDE_PROJECT_DIR).
const CWD_BOUND = new Set(["codex", "vscode", "gemini"]);
// Beta hosts: accept probes their installer entry only; their own packages (Cursor plugin, VS Code
// Agent Plugins, Gemini extension) live in the host and are checked by hand (docs/memory/acceptance-kits.md).
const PACKAGE_ROUTE = { cursor: "the Cursor plugin", vscode: "the VS Code Agent Plugin", gemini: "the Gemini CLI extension" };
export const SURFACES = Object.freeze(["cli", "desktop", "vscode"]);
// The fields docs/support-matrix.md asks for, in its order (tests and the issue template mirror them).
export const RECORD_FIELDS = Object.freeze(["host", "os", "route", "installCommand", "toolsVisible", "projectBound", "capturePath", "recallCheck", "date"]);
export const NEXT_STEP = "Next: attach this file to a beta acceptance issue (https://github.com/pankaj-mahaur/Agent-Daemon/issues/new?template=beta-acceptance.yml).";
const PROBE_QUERY = "ad-acceptance-probe";

// Claude Code names the surface it runs in to the shells it starts (the agent's own shell).
const ENTRYPOINTS = { cli: "cli", "claude-desktop": "desktop", "claude-vscode": "vscode" };

/** → { host, surface, recall, out, cwd } or { error }. */
export function parseAcceptFlags(argv) {
  const f = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      return v === undefined || v.startsWith("--") ? null : v;
    };
    if (a === "--host") f.host = val();
    else if (a === "--surface") f.surface = val();
    else if (a === "--recall") f.recall = val();
    else if (a === "--out") f.out = val();
    else return { error: `unknown option ${a}` };
    if (f[a.slice(2)] === null) return { error: `${a} needs a value` };
  }
  if (!ACCEPT_HOSTS.includes(f.host)) return { error: `--host must be ${ACCEPT_HOSTS.join(" or ")}` };
  if (f.surface !== undefined && !SURFACES.includes(f.surface)) return { error: `--surface must be ${SURFACES.join(", ")}` };
  if (f.surface !== undefined && f.host !== "claude-code") return { error: "--surface is for --host claude-code only" };
  if (f.recall !== undefined && !["passed", "failed"].includes(f.recall)) return { error: "--recall must be passed or failed" };
  return f;
}

/** The Claude Code surface: the flag, else CLAUDE_CODE_ENTRYPOINT when it is one we know, else unknown. */
export function claudeSurface(flag, env = {}) {
  if (flag) return { value: flag, source: "--surface" };
  const v = ENTRYPOINTS[env.CLAUDE_CODE_ENTRYPOINT];
  return v ? { value: v, source: "CLAUDE_CODE_ENTRYPOINT" } : { value: null, source: "unknown: pass --surface cli|desktop|vscode" };
}

/** The entry the host starts for memory, by route: { route, entry, capture } (entry null: none to probe). */
function routeOf(ctx, host) {
  const rec = readLedger(ctx.root).hosts[host];
  const plugin = host === "claude-code" ? installedPlugin(ctx) : null;
  const pluginOn = Boolean(plugin?.enabled);
  const server = plugin?.installPath ? path.join(plugin.installPath, "server", "server.mjs") : null;
  if (pluginOn && server && fs.existsSync(server)) {
    // The plugin's own entry (build-host-packages.mjs): node server.mjs serve --host claude-code
    // --capture hooks --project ${CLAUDE_PROJECT_DIR} (the probe fills in its own project).
    const entry = { command: ctx.node, args: ["--disable-warning=ExperimentalWarning", server, "serve", "--host", "claude-code", "--capture", "hooks", "--project", "${CLAUDE_PROJECT_DIR}"] };
    return { route: rec ? "plugin+installer" : "plugin", entry, capture: "hooks", plugin };
  }
  if (rec) return { route: "installer", entry: rec.entry ?? null, capture: rec.capture ?? "auto", plugin };
  return { route: pluginOn ? "plugin" : "none", entry: null, capture: null, plugin };
}

function installCommandFor(ctx, host, route, plugin) {
  if (route.startsWith("plugin")) return `/plugin install ${plugin?.id ?? `${PRODUCT.plugin}@${PRODUCT.marketplace}`}`;
  if (route === "installer") return ctx.command(`install --host ${host}`);
  return null;
}

const textOf = (r) => (r?.result?.content ?? []).map((c) => c.text ?? "").join("\n");

/** Run the installed entry against a throw-away store and project; the folder is removed after. */
/**
 * Remove the probe folder; → null, or the path left behind. Never throws: a folder Windows still
 * holds (antivirus, an indexer, a child slow to exit) is reported, never a failed accept.
 */
export function removeProbe(dir, rm = fs.rmSync) {
  try {
    rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    return null;
  } catch {
    return dir;
  }
}

export async function probe(entry, { host, env, capture, timeoutMs = 20000, rm }) {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ad-accept-")));
  let result = null;
  try {
    const project = path.join(tmp, "probe-project");
    const root = path.join(tmp, "root");
    fs.mkdirSync(path.join(project, ".git"), { recursive: true });
    fs.mkdirSync(root, { recursive: true });
    const args = [...entry.args, "--db", path.join(root, "episodic.db")];
    // The plugin's entry passes --project (Claude Code fills it in); the installer's entries bind
    // from what the host sets: CLAUDE_PROJECT_DIR (Claude Code) or the working folder (Codex).
    if (args.includes("--project")) args[args.indexOf("--project") + 1] = project;
    const reqs = [
      { id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "accept", version: "0" } } },
      { id: 2, method: "tools/list" },
      { id: 3, method: "tools/call", params: { name: "memory_stats", arguments: {} } },
      { id: 4, method: "tools/call", params: { name: "memory_search", arguments: { query: PROBE_QUERY } } },
    ];
    const recordTool = capture === "tools" || capture === "auto";
    if (recordTool) reqs.push({ id: 5, method: "tools/call", params: { name: "memory_record_learning", arguments: { text: `${PROBE_QUERY}: a throw-away note, removed afterwards`, kind: "tool" } } });
    // smoke() lays the entry's env over the shell's, and an installer entry may carry the user's
    // AD_ROOT: the throw-away root goes into the entry's env, so it wins over both.
    const probeEnv = { ...(entry.env ?? {}), AD_ROOT: root, ...(host === "claude-code" ? { CLAUDE_PROJECT_DIR: project } : {}) };
    // Codex binds from the working folder, so its probe starts there; the others bind from
    // --project or CLAUDE_PROJECT_DIR and start in a neutral folder that holds no lock on the probe.
    const r = await smoke({ ...entry, args, env: probeEnv }, reqs, { cwd: CWD_BOUND.has(host) ? project : os.tmpdir(), env, timeoutMs });
    const tools = (r.got?.[2]?.result?.tools ?? []).map((t) => t.name).sort();
    const stats = textOf(r.got?.[3]);
    const search = r.got?.[4];
    const record = r.got?.[5];
    result = {
      error: r.error ?? null,
      tools,
      bound: /^scope: project\b/.test(stats),
      boundNote: stats.split("\n")[0].replace(tmp, "<probe>") || null,
      searchOk: Boolean(search?.result) && !search.result.isError,
      recordOk: recordTool ? Boolean(record?.result) && !record.result.isError : null,
    };
    return result;
  } finally {
    // smoke() resolved only after the server exited; whatever still holds the folder is reported.
    const left = removeProbe(tmp, rm);
    if (left && result) result.leftover = left;
  }
}

const row = (rows, code, host) => rows.find((r) => r.code === code && (!host || !r.host || r.host === host));

/** Build the record; → { record, failed: [codes] }. Pure but for the probe and the doctor run. */
export async function buildRecord(opts = {}) {
  const ctx = opts.ctx ?? makeContext(opts);
  const host = opts.host;
  const hostDef = hostById(host);
  // Doctor's rows, as `doctor --json` prints them (one builder; nothing re-implemented here).
  const lines = [];
  const doctorCtx = { ...ctx, out: (l) => lines.push(String(l)) };
  await doctor({ ...opts, ctx: doctorCtx, json: true, readOnly: true });
  let rows = [];
  try {
    rows = JSON.parse(lines.at(-1) ?? "[]");
  } catch {
    rows = [];
  }
  const mine = rows.filter((r) => !r.host || r.host === host);
  const doctorFailed = mine.filter((r) => !r.ok && r.section !== "readiness").map((r) => r.code);

  const version = host === "claude-code" ? await Promise.resolve(ctx.claudeVersion?.()).catch(() => null) : host === "codex" ? codexVersionOf(ctx) : null;
  const { route, entry, capture, plugin } = routeOf(ctx, host);
  const p = entry ? await probe(entry, { host, env: ctx.env, capture, timeoutMs: opts.probeTimeoutMs, rm: opts.rmProbe }) : null;
  const manual = [];

  const hostField = { id: host, name: hostDef?.name ?? host, version: version ?? null };
  if (host === "claude-code") {
    const s = claudeSurface(opts.surface, ctx.env);
    hostField.surface = s.value;
    hostField.surfaceSource = s.source;
    if (!s.value) manual.push("Say which Claude Code you used: rerun with --surface cli, desktop or vscode.");
  }

  const toolsOk = Boolean(p && p.tools.includes("memory_search"));
  const toolsVisible = { ok: toolsOk, tools: p?.tools ?? [], how: p ? "the installed entry answered initialize + tools/list" : "no memory entry or plugin to start", ...(p?.error ? { error: p.error } : {}) };
  if (!version) manual.push(`Write ${hostDef?.name ?? host}'s version into host.version (from its About box or --version).`);
  if (PACKAGE_ROUTE[host]) manual.push(`If you set up memory with ${PACKAGE_ROUTE[host]} rather than the installer, say so in the issue: accept probes the installer's entry only.`);
  manual.push(`Confirm the tools show in ${hostDef?.name ?? host}'s MCP list.`);

  const projectBound = { ok: Boolean(p?.bound), how: "memory_stats from a throw-away project folder, started the way the host starts it", note: p?.boundNote ?? null };

  const hooksRow = row(rows, "ready.hooks", host);
  const captureRow = row(rows, "ready.capture", host);
  const capturePath = {
    path: capture ?? "none",
    ok: capture === "hooks" ? Boolean(hooksRow?.ok) : capture ? p?.recordOk === true : false,
    note: (capture === "hooks" ? hooksRow?.note : captureRow?.note ?? hooksRow?.note) ?? null,
    ...(p?.recordOk !== null && p?.recordOk !== undefined ? { recordToolProbe: p.recordOk ? "saved a marked note in the throw-away store" : "the record tool failed" } : {}),
  };
  if (capture === "hooks") manual.push("Type a correction in a session and check you see the 'saved for review' notice.");

  const recallCheck = {
    probe: p ? (p.searchOk ? "passed" : "failed") : "not run",
    how: "memory_search answered in the throw-away project",
    inHost: opts.recall ?? "manual",
  };
  if (!opts.recall) manual.push("In a new session, check that an accepted learning comes back, then rerun with --recall passed (or failed).");

  const record = {
    schema: ACCEPT_SCHEMA,
    date: new Date(opts.now ?? Date.now()).toISOString().slice(0, 10),
    package: { name: PRODUCT.package, version: ctx.version ?? null, installedBy: ctx.installedBy ?? null },
    host: hostField,
    os: { platform: ctx.platform ?? process.platform, release: os.release(), arch: process.arch, node: process.versions.node },
    route,
    installCommand: installCommandFor(ctx, host, route, plugin),
    toolsVisible,
    projectBound,
    capturePath,
    recallCheck,
    ...(host === "codex" ? { hooksTrust: { ok: Boolean(hooksRow?.ok), note: row(rows, "hooks.trust", "codex")?.note ?? hooksRow?.note ?? "none of ad's hooks found" } } : {}),
    doctor: { failed: doctorFailed },
    // The throw-away probe folder (no memory of yours in it) when it couldn't be removed.
    ...(p?.leftover ? { probeLeftover: ctx.display(p.leftover) } : {}),
    manualSteps: manual,
  };
  if (host === "codex" && !record.hooksTrust.ok) manual.push("Open Codex, run /hooks and trust ad's hooks, then rerun accept.");
  const failed = [
    ...(route === "none" ? ["route"] : []),
    ...(toolsOk ? [] : ["toolsVisible"]),
    ...(projectBound.ok ? [] : ["projectBound"]),
    ...(capturePath.ok ? [] : ["capturePath"]),
    ...(recallCheck.probe === "passed" && recallCheck.inHost !== "failed" ? [] : ["recallCheck"]),
    ...(host === "codex" && !record.hooksTrust.ok ? ["hooksTrust"] : []),
  ];
  record.result = failed.length ? "fail" : "pass";
  record.failed = failed;
  return { record, failed, ctx };
}

/** The verb: build, write one file, print where and the next step. 0 pass, 1 a check failed, 2 bad flags. */
export async function accept(argv, opts = {}) {
  const f = parseAcceptFlags(argv);
  const out = opts.out ?? ((l) => console.log(l));
  if (f.error) {
    out(`${f.error}\nusage: accept --host claude-code|codex|cursor|vscode|gemini [--surface cli|desktop|vscode] [--recall passed|failed] [--out <file>]`);
    return 2;
  }
  const { record, failed, ctx } = await buildRecord({ ...opts, ...f, out });
  const file = path.resolve(opts.cwd ?? process.cwd(), f.out ?? path.join(ctx.root, "acceptance", `${f.host}-${record.date}.json`));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
  out(`${record.result === "pass" ? "✓" : "✗"} ${record.host.name} acceptance: ${record.result}${failed.length ? ` (${failed.join(", ")})` : ""}`);
  for (const s of record.manualSteps) out(`· manual: ${s}`);
  if (record.probeLeftover) out(`· couldn't remove the throw-away probe folder ${record.probeLeftover} (no memory of yours in it): delete it when nothing holds it`);
  out(`Wrote ${ctx.display(file)}`);
  out(NEXT_STEP);
  return failed.length ? 1 : 0;
}
