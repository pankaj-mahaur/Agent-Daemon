// Where handoff.v1 packets live (G3.1): <project>/.agent-daemon/handoffs/<id>.json
// with <id>.md beside it — the folder the handoff skill already writes to. The
// project is the git work tree's top (a worktree is its own project), else cwd.
// Automatic packets (precompact, session-end, quota) are pruned to the newest
// KEEP_AUTO; a manual one is never pruned.

import fs from "node:fs";
import path from "node:path";
import { gitRoots } from "../hooks/git-root.mjs";
import { SCHEMA, buildHandoff, parseHandoff, renderMarkdown, validateHandoff } from "./schema.mjs";

export const KEEP_AUTO = 20;

export function projectRoot(cwd) {
  const abs = path.resolve(String(cwd || process.cwd()));
  return gitRoots(abs)?.top ?? abs;
}
export const handoffsDir = (cwd) => path.join(projectRoot(cwd), ".agent-daemon", "handoffs");

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Write a packet (validated) and its Markdown view. @returns {{file, md, handoff}} */
export function writeHandoff(input, { cwd = input?.project?.cwd, now } = {}) {
  const h = buildHandoff({ ...input, project: { ...input?.project, cwd: input?.project?.cwd || projectRoot(cwd) } }, now ? { now } : {});
  const v = validateHandoff(h);
  if (!v.ok) throw new Error(`handoff not written: ${v.errors.join("; ")}`);
  const dir = handoffsDir(cwd ?? h.project.cwd);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${h.id}.json`);
  const md = path.join(dir, `${h.id}.md`);
  writeAtomic(file, `${JSON.stringify(h, null, 2)}\n`);
  writeAtomic(md, renderMarkdown(h));
  prune(dir);
  return { file, md, handoff: h };
}

/** Packets in a project, newest first. A file that isn't a v1 packet is skipped. */
export function listHandoffs(cwd) {
  const dir = handoffsDir(cwd);
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /^handoff-.+\.json$/.test(n));
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    try {
      out.push({ file: path.join(dir, n), handoff: parseHandoff(fs.readFileSync(path.join(dir, n), "utf8")) });
    } catch {
      // not ours, or a newer major version
    }
  }
  return out.sort((a, b) => b.handoff.createdAt.localeCompare(a.handoff.createdAt) || b.handoff.id.localeCompare(a.handoff.id));
}

/**
 * One packet: "latest" (the newest not yet resumed, else the newest), an id, an id
 * prefix, or a path to a .json file (a packet carried from another machine).
 */
export function readHandoff(cwd, ref = "latest") {
  const r = String(ref || "latest");
  if (r.endsWith(".json")) {
    const local = path.join(handoffsDir(cwd), path.basename(r));
    if (path.basename(r) === r && fs.existsSync(local)) return { file: local, handoff: parseHandoff(fs.readFileSync(local, "utf8")) };
    const p = path.resolve(cwd, r);
    if (fs.existsSync(p)) return { file: p, handoff: parseHandoff(fs.readFileSync(p, "utf8")), external: path.dirname(p) !== path.resolve(handoffsDir(cwd)) };
  }
  const all = listHandoffs(cwd);
  if (r === "latest") return all.find((x) => !x.handoff.consumed) ?? all[0] ?? null;
  return all.find((x) => x.handoff.id === r) ?? all.find((x) => x.handoff.id.startsWith(r)) ?? null;
}

/** Record that a host picked the packet up (the next `latest` skips it). */
export function markConsumed(file, by, now = new Date()) {
  const h = parseHandoff(fs.readFileSync(file, "utf8"));
  h.consumed = { at: new Date(now).toISOString(), by };
  writeAtomic(file, `${JSON.stringify(h, null, 2)}\n`);
  return h;
}

function prune(dir) {
  const auto = [];
  for (const n of fs.readdirSync(dir)) {
    if (!/^handoff-.+\.json$/.test(n)) continue;
    try {
      const h = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8"));
      // Manual packets and unread quota packets are never pruned.
      if (h?.schema === SCHEMA && h.reason !== "manual" && !(h.reason === "quota" && !h.consumed)) auto.push({ n, at: String(h.createdAt) });
    } catch {
      // leave what we can't read
    }
  }
  auto.sort((a, b) => b.at.localeCompare(a.at));
  for (const { n } of auto.slice(KEEP_AUTO)) {
    for (const f of [n, n.replace(/\.json$/, ".md")]) fs.rmSync(path.join(dir, f), { force: true });
  }
}
