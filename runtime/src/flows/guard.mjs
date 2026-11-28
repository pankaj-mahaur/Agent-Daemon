// The flows run guard (plugin-skills-workflows 03 §2.1 "The run guard"; FD40, FD41). A
// PreToolUse hook in exec form on Edit, Write, MultiEdit, NotebookEdit, Bash and PowerShell:
//   node "${CLAUDE_PLUGIN_ROOT}/server/flows.mjs" guard     (PreToolUse)
//   node "${CLAUDE_PLUGIN_ROOT}/server/flows.mjs" post      (PostToolUse, PostToolUseFailure)
//
// Outside a run it costs one failed file open: the session's pointer (written by `flows state`
// on the main thread) is missing, so it prints nothing and exits 0. It never answers `allow`
// (O20): a call it doesn't object to goes on to the host's own permission rules.
//
// Inside a run (the pointer exists) it screens every call that carries an `agent_id` (and,
// in `main-thread` mode, the main thread's own calls), logs each decision to the run's
// guard.jsonl, and denies on any internal error. A write to the run's canary path is denied
// with the run's nonce in the reason and logged as a canary hit, so the main thread can prove
// the guard is live (`flows state canary`). The post hook logs every screened call that ran,
// so `flows state reconcile` can count calls the guard never saw.
//
// The host's version: the payload carries no version, but the session transcript does; outside
// a run the guard refreshes <ad root>/flows/host.json at most once a day (one stat otherwise),
// and `flows context` prints it (coordinator decision, 28 Nov 2026).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { adRoot } from "../ad-root.mjs";

export const GUARDED_TOOLS = Object.freeze(["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash", "PowerShell"]);
export const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9-]{5,63}$/;
const HOST_REFRESH_MS = 24 * 3600 * 1000;

export const flowsDir = (root) => path.join(root, "flows");
export const pointerFile = (root, sessionId) => path.join(flowsDir(root), "sessions", `${sessionId}.json`);
export const hostFile = (root) => path.join(flowsDir(root), "host.json");
export const canaryName = (runId, nonce) => `.flows-canary-${runId}-${nonce}`;

/** The real path of `p`, judged by its nearest existing ancestor (so a link can't point out). */
export function realOf(p) {
  let cur = p;
  const rest = [];
  for (let n = 0; n < 4096; n++) {
    try {
      const r = fs.realpathSync.native(cur);
      return rest.length ? path.join(r, ...rest.reverse()) : r;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return p;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
  return p;
}

/** Check a pointer's shape; → the pointer or throws. */
export function checkPointer(ptr) {
  const abs = (s) => typeof s === "string" && path.isAbsolute(s) && !/[\0\n\r]/.test(s);
  if (!ptr || ptr.v !== 1) throw new Error("pointer version");
  if (!RUN_ID.test(ptr.runId ?? "")) throw new Error("pointer run id");
  if (!["workspace", "main-thread", "critique"].includes(ptr.mode)) throw new Error("pointer mode");
  if (!abs(ptr.T) || !abs(ptr.runDir) || (ptr.meta !== null && !abs(ptr.meta))) throw new Error("pointer paths");
  if (!Array.isArray(ptr.writeRoots) || !ptr.writeRoots.every(abs)) throw new Error("pointer roots");
  if (!Array.isArray(ptr.readRoots ?? []) || !(ptr.readRoots ?? []).every(abs)) throw new Error("pointer read roots");
  if (typeof ptr.nonce !== "string" || !/^[0-9a-f]{16,64}$/.test(ptr.nonce)) throw new Error("pointer nonce");
  return ptr;
}

/** The screen's context for one run. */
export function screenContext(ptr, { platform = process.platform, home = os.homedir(), tmp = os.tmpdir(), real = realOf } = {}) {
  let tmpReal = null;
  try {
    tmpReal = real(tmp);
  } catch {}
  return {
    writeRoots: ptr.writeRoots,
    readRoots: ptr.readRoots ?? [],
    meta: ptr.meta,
    tmp: tmpReal,
    protect: [ptr.T, ptr.common].filter(Boolean),
    home,
    platform,
    runId: ptr.runId,
    real,
    toolchain: [path.dirname(path.dirname(process.execPath))],
  };
}

const deny = (reason) => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });

/**
 * Decide one call inside a live run. → { d: "allow"|"deny"|"skip", why?, canary? }
 * "skip": the call isn't screened (the main thread in workspace mode, or an unguarded tool).
 */
export async function decide(payload, ptr, opts = {}) {
  const agent = typeof payload.agent_id === "string" && payload.agent_id !== "";
  if (!agent && ptr.mode !== "main-thread") return { d: "skip" };
  const tool = payload.tool_name;
  if (!GUARDED_TOOLS.includes(tool)) return { d: "skip" };
  const input = payload.tool_input ?? {};
  const ctx = screenContext(ptr, opts);
  const canary = canaryName(ptr.runId, "");
  const nonceNote = `guard-nonce:${ptr.nonce}`;
  if (tool === "PowerShell") return { d: "deny", why: "run agents use the Bash tool (Git Bash on Windows), not PowerShell" };
  if (tool === "Bash") {
    const cmd = typeof input.command === "string" ? input.command : null;
    if (cmd === null) return { d: "deny", why: "no command" };
    if (cmd.includes(canary)) return { d: "deny", why: `the canary write is denied (${nonceNote})`, canary: true };
    const { screenBash } = await import("./bash-screen.mjs");
    const why = screenBash(cmd, ctx);
    return why ? { d: "deny", why } : { d: "allow" };
  }
  const file = tool === "NotebookEdit" ? input.notebook_path : input.file_path;
  if (typeof file !== "string" || !path.isAbsolute(file)) return { d: "deny", why: "an edit needs an absolute path" };
  if (path.basename(file).startsWith(canary)) return { d: "deny", why: `the canary write is denied (${nonceNote})`, canary: true };
  const { judgeAbsolute } = await import("./bash-screen.mjs");
  const abs = path.resolve(file);
  // Edits may land in the roots, the meta folder or the OS temp folder (never the user's tree).
  const why = judgeAbsolute(abs, { write: true }, { ...ctx, readRoots: [] });
  return why ? { d: "deny", why: `${tool}: ${why}` } : { d: "allow" };
}

function appendLine(file, obj) {
  fs.appendFileSync(file, JSON.stringify(obj) + "\n");
}

/** Refresh host.json from the transcript's recorded version, at most once a day. */
export function recordHostVersion(payload, root, now = Date.now()) {
  try {
    const file = hostFile(root);
    let st = null;
    try {
      st = fs.statSync(file);
    } catch {}
    if (st && now - st.mtimeMs < HOST_REFRESH_MS) return null;
    const tp = payload.transcript_path;
    if (typeof tp !== "string" || !path.isAbsolute(tp)) return null;
    const fd = fs.openSync(tp, "r");
    let text = "";
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, 64 * 1024);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
    const all = [...text.matchAll(/"version"\s*:\s*"(\d+\.\d+\.\d+)"/g)];
    const version = all.at(-1)?.[1];
    if (!version) return null;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version, seen: new Date(now).toISOString().slice(0, 10) }) + "\n");
    return version;
  } catch {
    return null;
  }
}

function readPointer(root, sid) {
  let raw;
  try {
    raw = fs.readFileSync(pointerFile(root, sid), "utf8");
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  }
  return checkPointer(JSON.parse(raw));
}

/**
 * The PreToolUse entry. → the text to print (a deny decision) or "" (no objection).
 * Never throws: inside a run an internal error is a deny; outside one it is silence.
 */
export async function guardMain(raw, { env = process.env, root = adRoot({ env }), now = Date.now(), ...opts } = {}) {
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return "";
  }
  const sid = payload?.session_id;
  if (typeof sid !== "string" || !SESSION_ID.test(sid)) return "";
  let ptr;
  try {
    ptr = readPointer(root, sid);
  } catch {
    return deny("flows guard: this session's run pointer can't be read; the run's calls are denied until the main thread fixes or clears it");
  }
  if (!ptr) {
    recordHostVersion(payload, root, now);
    return "";
  }
  try {
    const r = await decide(payload, ptr, opts);
    if (r.d === "skip") return "";
    appendLine(path.join(ptr.runDir, "guard.jsonl"), {
      t: new Date(now).toISOString(),
      id: String(payload.tool_use_id ?? ""),
      agent: String(payload.agent_id ?? ""),
      tool: payload.tool_name,
      d: r.d,
      ...(r.why ? { why: r.why.slice(0, 300) } : {}),
      ...(r.canary ? { canary: true } : {}),
    });
    return r.d === "deny" ? deny(`flows guard (run ${ptr.runId}): ${r.why}`) : "";
  } catch (e) {
    return deny(`flows guard (run ${ptr.runId}): internal error, denied (${String(e?.message ?? e).slice(0, 120)})`);
  }
}

/** The PostToolUse / PostToolUseFailure entry: log a screened call that ran. Never blocks. */
export function postMain(raw, { env = process.env, root = adRoot({ env }), now = Date.now() } = {}) {
  try {
    const payload = JSON.parse(raw);
    const sid = payload?.session_id;
    if (typeof sid !== "string" || !SESSION_ID.test(sid)) return "";
    const ptr = readPointer(root, sid);
    if (!ptr) return "";
    const agent = typeof payload.agent_id === "string" && payload.agent_id !== "";
    if (!agent && ptr.mode !== "main-thread") return "";
    if (!GUARDED_TOOLS.includes(payload.tool_name)) return "";
    appendLine(path.join(ptr.runDir, "post.jsonl"), { t: new Date(now).toISOString(), id: String(payload.tool_use_id ?? ""), agent: String(payload.agent_id ?? ""), tool: payload.tool_name, ev: payload.hook_event_name ?? "" });
  } catch {}
  return "";
}
