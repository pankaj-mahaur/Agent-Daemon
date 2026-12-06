// Rule sync from a committed rules.lock (Phase D G1.4, design D7 / C-WRITE).
//
// The lock (.agent-daemon/rules.lock, JSON, reviewed in a PR) is the source of truth. Each
// sync-eligible note (02 §2.3) renders as one line inside an `agent-daemon-rules` block in
// the instruction files the lock opts into. Only the text between (and including) the
// markers is ever written; the start marker records the body hash and how many line breaks
// were added before it, so an uninstall gives back the file byte for byte.
//
//   check      read-only; per file: ok | missing | stale | edited | orphan | invalid
//   write      the caller has already proven the user's own terminal (sync-cli.mjs)
//   uninstall  removes exactly the blocks (and a file or folder only ad created)

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const LOCK_FILE = path.join(".agent-daemon", "rules.lock");
export const NS = "agent-daemon-rules";
const START_RE = new RegExp(`^<!-- ${NS}:start v1 sha256=([0-9a-f]{64}) pad=([0-2])( new([0-2]))? -->$`);
const END_LINE = `<!-- ${NS}:end -->`;
const ANY_MARKER = new RegExp(`<!-- ${NS}:(start|end)\\b`);

const CURSOR_SKELETON = ["---", "description: Project rules kept by rule sync", "alwaysApply: true", "---", ""];

/** Every format rule sync knows. skeleton: what a file ad creates holds outside the block. */
export const FORMATS = Object.freeze({
  agents: { file: "AGENTS.md", skeleton: [] },
  claude: { file: "CLAUDE.md", skeleton: [] },
  gemini: { file: "GEMINI.md", skeleton: [] },
  cursor: { file: path.join(".cursor", "rules", `${NS}.mdc`), skeleton: CURSOR_SKELETON },
  copilot: { file: path.join(".github", "copilot-instructions.md"), skeleton: [] },
});

const ELIGIBLE_PROVENANCE = new Set(["user-prompt", "user-cli"]);
const sha = (s) => createHash("sha256").update(s).digest("hex");

/** One note as the line it renders to: no links, images, HTML comments or markers (02 §2.3). */
export function renderRule(text) {
  let t = String(text ?? "");
  t = t.replace(/<!--[\s\S]*?(-->|$)/g, " ");
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  t = t.replace(/<!--|-->/g, " ");
  t = t.replace(new RegExp(`${NS}:`, "gi"), `${NS}\\:`);
  t = t.replace(/\s+/g, " ").trim();
  return t ? `- ${t}` : "";
}

/** The approval a note carries: sha256 of its rendered line. */
export const approvalOf = (text) => sha(renderRule(text));

/** → { lock, errors, skipped: [{id, why}] } — skipped notes are never rendered. */
export function parseLock(raw) {
  const errors = [];
  let j;
  try {
    j = JSON.parse(raw);
  } catch (e) {
    return { lock: null, errors: [`rules.lock isn't JSON (${e.message})`], skipped: [] };
  }
  if (!j || typeof j !== "object" || j.version !== 1) errors.push("rules.lock needs \"version\": 1");
  const targets = Array.isArray(j?.targets) ? j.targets : null;
  if (!targets) errors.push("rules.lock needs a \"targets\" list");
  for (const t of targets ?? []) if (!Object.hasOwn(FORMATS, t)) errors.push(`unknown target "${t}" (known: ${Object.keys(FORMATS).join(", ")})`);
  if (targets && new Set(targets).size !== targets.length) errors.push("a target is listed twice");
  if (!Array.isArray(j?.rules)) errors.push("rules.lock needs a \"rules\" list");
  const rules = [];
  const skipped = [];
  const ids = new Set();
  for (const r of Array.isArray(j?.rules) ? j.rules : []) {
    if (!r || typeof r.id !== "string" || !r.id || typeof r.text !== "string") {
      errors.push("each rule needs a string \"id\" and \"text\"");
      continue;
    }
    if (ids.has(r.id)) errors.push(`rule "${r.id}" is listed twice`);
    ids.add(r.id);
    const line = renderRule(r.text);
    const why =
      r.scope !== "project" ? "not project scope"
      : !ELIGIBLE_PROVENANCE.has(r.provenance) ? "not from the user (provenance)"
      : r.kind === "fact" || r.user_fact === true ? "a user fact"
      : !line ? "renders empty"
      : typeof r.approved !== "string" || !/^[0-9a-f]{12,64}$/.test(r.approved) || !sha(line).startsWith(r.approved) ? "not approved with its rendered text"
      : null;
    if (why) skipped.push({ id: r.id, why, approval: line ? sha(line) : null });
    else rules.push({ id: r.id, line });
  }
  return { lock: errors.length ? null : { targets: [...targets], rules }, errors, skipped };
}

/** The lines between the markers. */
export const renderBody = (rules) => ["## Project rules", "", ...rules.map((r) => r.line)];
const bodyHash = (bodyLines) => sha(bodyLines.join("\n"));

/**
 * The block in a file's text. → { block: null } | { block: {start, end, pad, hash, body} } | { error }
 * start/end are character offsets; end is past the end marker's line break, if any.
 */
export function findBlock(text) {
  const lines = [];
  for (let i = 0, k = 0; i <= text.length; ) {
    const n = text.indexOf("\n", i);
    const stop = n < 0 ? text.length : n + 1;
    if (stop === i) break;
    const raw = text.slice(i, stop);
    lines.push({ at: i, stop, text: raw.replace(/\r?\n$/, ""), k: k++ });
    i = stop;
  }
  const starts = lines.filter((l) => ANY_MARKER.test(l.text) && l.text.includes(`${NS}:start`));
  const ends = lines.filter((l) => ANY_MARKER.test(l.text) && l.text.includes(`${NS}:end`));
  if (!starts.length && !ends.length) return { block: null };
  if (starts.length !== 1 || ends.length !== 1) return { error: "more than one block, or a marker without its pair" };
  const s = starts[0];
  const e = ends[0];
  const m = START_RE.exec(s.text);
  if (!m || e.text !== END_LINE || e.k < s.k) return { error: "a marker was changed" };
  const body = lines.slice(s.k + 1, e.k).map((l) => l.text);
  return { block: { start: s.at, end: e.stop, hash: m[1], pad: Number(m[2]), created: Boolean(m[3]), dirs: Number(m[4] ?? 0), body } };
}

const eolOf = (text) => (text.includes("\r\n") ? "\r\n" : "\n");
const blockText = (bodyLines, pad, eol, created = false, dirs = 0) => [`<!-- ${NS}:start v1 sha256=${bodyHash(bodyLines)} pad=${pad}${created ? ` new${dirs}` : ""} -->`, ...bodyLines, END_LINE].join(eol) + eol;

/** The file's text with the block in place (inserted or replaced). Text outside the markers is kept. */
export function applyBlock(text, bodyLines, { skeleton = [], dirs = 0 } = {}) {
  if (text === null) {
    const sk = skeleton.length ? skeleton.join("\n") : "";
    return sk + blockText(bodyLines, 0, "\n", true, dirs);
  }
  const eol = eolOf(text);
  const f = findBlock(text);
  if (f.error) throw new Error(f.error);
  if (f.block) return text.slice(0, f.block.start) + blockText(bodyLines, f.block.pad, eol, f.block.created, f.block.dirs) + text.slice(f.block.end);
  const pad = text === "" ? 0 : /\r?\n$/.test(text) ? 1 : 2;
  return text + eol.repeat(pad) + blockText(bodyLines, pad, eol);
}

/** The text without the block and the line breaks ad added before it. null: delete the file. */
export function removeBlock(text, { skeleton = [] } = {}) {
  const f = findBlock(text);
  if (f.error) throw new Error(f.error);
  if (!f.block) return text;
  const eol = eolOf(text);
  let before = text.slice(0, f.block.start);
  const pads = eol.repeat(f.block.pad);
  if (f.block.pad && before.endsWith(pads)) before = before.slice(0, before.length - pads.length);
  const rest = before + text.slice(f.block.end);
  const sk = skeleton.join("\n");
  if (f.block.created && rest === sk && f.block.start === sk.length) return null;
  return rest;
}

/** The state of one file against the body it should hold. */
export function fileState(text, want) {
  if (text === null) return want ? "missing" : "absent";
  const f = findBlock(text);
  if (f.error) return "invalid";
  if (!f.block) return want ? "missing" : "absent";
  if (bodyHash(f.block.body) !== f.block.hash) return "edited";
  if (!want) return "orphan";
  return bodyHash(f.block.body) === bodyHash(want) ? "ok" : "stale";
}

const readOr = (file, fsx) => {
  try {
    return fsx.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
};

/** The exit code for a list of states: 0 in sync, 1 drift, 2 missing, 3 invalid (4: no rules.lock, see checkSync). */
export const NOT_SET_UP = 4;
export function exitFor(states) {
  if (states.includes("invalid")) return 3;
  if (states.some((s) => s === "stale" || s === "edited" || s === "orphan")) return 1;
  if (states.includes("missing")) return 2;
  return 0;
}

/** Read-only. → { errors, skipped, files: [{target, file, state}], code } */
export function checkSync(projectRoot, { fsx = fs } = {}) {
  const raw = readOr(path.join(projectRoot, LOCK_FILE), fsx);
  const parsed = raw === null ? { lock: { targets: [], rules: [] }, errors: [], skipped: [], none: true } : parseLock(raw);
  const files = [];
  for (const [target, fmt] of Object.entries(FORMATS)) {
    const want = parsed.lock?.targets.includes(target) ? renderBody(parsed.lock.rules) : null;
    const state = fileState(readOr(path.join(projectRoot, fmt.file), fsx), want);
    if (want || state !== "absent") files.push({ target, file: fmt.file, state });
  }
  // No rules.lock and no block anywhere: not set up (4), never "in sync".
  const code = parsed.errors.length ? 3 : parsed.none && !files.length ? NOT_SET_UP : exitFor(files.map((f) => f.state));
  return { none: Boolean(parsed.none), lock: parsed.lock, errors: parsed.errors, skipped: parsed.skipped, files, code };
}

export const atomicWrite = (file, text, fsx) => {
  fsx.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fsx.writeFileSync(tmp, text);
    fsx.renameSync(tmp, file);
  } catch (e) {
    try {
      fsx.unlinkSync(tmp);
    } catch {}
    throw e;
  }
};

/** A symlink on the way to a target (the file or a folder under the project): never written through. */
export function linkOn(projectRoot, rel, fsx) {
  let cur = projectRoot;
  for (const part of rel.split(path.sep)) {
    cur = path.join(cur, part);
    try {
      if (fsx.lstatSync(cur).isSymbolicLink()) return rel;
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  }
  return null;
}

/** How many folders on the way to rel don't exist yet (what ad would create). */
function missingDirs(projectRoot, rel, fsx) {
  let n = 0;
  for (let d = path.dirname(rel); d && d !== "."; d = path.dirname(d)) if (!fsx.existsSync(path.join(projectRoot, d))) n++;
  return n;
}

/**
 * Brings every target in line with the lock and removes orphan blocks. Refuses (nothing
 * written) when a block was edited by hand or a file is invalid. → { written: [file], refused? }
 */
export function writeSync(projectRoot, { fsx = fs } = {}) {
  const st = checkSync(projectRoot, { fsx });
  if (st.none) return { written: [], refused: "no rules.lock here" };
  if (st.errors.length) return { written: [], refused: st.errors.join("; ") };
  const bad = st.files.filter((f) => f.state === "edited" || f.state === "invalid");
  if (bad.length) return { written: [], refused: `${bad.map((f) => `${f.file} (${f.state})`).join(", ")}: fix or remove the block by hand first` };
  const links = st.files.map((f) => linkOn(projectRoot, f.file, fsx)).filter(Boolean);
  if (links.length) return { written: [], refused: `${links.join(", ")}: a symlink on the way; rule sync doesn't write through links` };
  const lock = st.lock;
  const written = [];
  for (const f of st.files) {
    if (f.state === "ok") continue;
    const fmt = FORMATS[f.target];
    const abs = path.join(projectRoot, fmt.file);
    const text = readOr(abs, fsx);
    if (f.state === "orphan") {
      const next = removeBlock(text, fmt);
      if (next === null) unlinkCreated(projectRoot, fmt.file, findBlock(text).block.dirs, fsx);
      else atomicWrite(abs, next, fsx);
    } else atomicWrite(abs, applyBlock(text, renderBody(lock.rules), { ...fmt, dirs: text === null ? missingDirs(projectRoot, fmt.file, fsx) : 0 }), fsx);
    written.push(fmt.file);
  }
  return { written };
}

/** Deletes a file ad created and the folders it leaves empty, never above the project. */
function unlinkCreated(projectRoot, rel, dirs, fsx) {
  fsx.unlinkSync(path.join(projectRoot, rel));
  let d = path.dirname(rel);
  for (let i = 0; i < dirs && d && d !== "." && d !== path.sep; i++, d = path.dirname(d)) {
    try {
      fsx.rmdirSync(path.join(projectRoot, d));
    } catch {
      break;
    }
  }
}

/** Removes every block (and what ad created for it). → { removed: [file], refused? } */
export function uninstallSync(projectRoot, { fsx = fs } = {}) {
  const removed = [];
  const bad = [];
  const plan = [];
  for (const fmt of Object.values(FORMATS)) {
    const abs = path.join(projectRoot, fmt.file);
    const text = readOr(abs, fsx);
    if (text === null) continue;
    const f = findBlock(text);
    if (f.error) bad.push(`${fmt.file} (damaged markers)`);
    else if (f.block && bodyHash(f.block.body) !== f.block.hash) bad.push(`${fmt.file} (edited by hand inside the block)`);
    else if (f.block && linkOn(projectRoot, fmt.file, fsx)) bad.push(`${fmt.file} (a symlink on the way)`);
    else if (f.block) plan.push({ fmt, abs, text, dirs: f.block.dirs });
  }
  if (bad.length) return { removed, refused: `${bad.join(", ")}: fix it by hand first` };
  for (const { fmt, abs, text, dirs } of plan) {
    const next = removeBlock(text, fmt);
    if (next === null) unlinkCreated(projectRoot, fmt.file, dirs, fsx);
    else atomicWrite(abs, next, fsx);
    removed.push(fmt.file);
  }
  return { removed };
}
