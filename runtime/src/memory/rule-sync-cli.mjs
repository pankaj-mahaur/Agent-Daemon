// `ad rules sync …` — rule sync from the committed rules.lock (Phase D G1.4).
//   rules sync [--check] [--json]   read-only, for CI: exit 0 in sync, 1 drift, 2 missing, 3 invalid, 4 not set up
//   rules sync --write              the user, in their own terminal (the review token); no --yes
//   rules sync --uninstall          the same gate; removes exactly the blocks
//   rules lock propose              a proposed rules.lock from the accepted notes (lockMain below)

import path from "node:path";
import { PRODUCT } from "../product.mjs";

export function syncUsage(command = (v) => `ad ${v}`) {
  return [
    `${PRODUCT.displayName} rule sync (.agent-daemon/rules.lock):`,
    `  ${command("rules sync --check")} [--json]   compare the instruction files with rules.lock (exit 0 in sync, 1 drift, 2 missing, 3 invalid, 4 not set up)`,
    `  ${command("rules sync --write")}            write the managed blocks (you, in your terminal)`,
    `  ${command("rules sync --uninstall")}        remove the managed blocks (you, in your terminal)`,
  ].join("\n");
}

const STATE_TEXT = {
  ok: "in sync",
  missing: "missing: no block yet",
  stale: "drift: the block differs from rules.lock",
  edited: "drift: the block was edited by hand (not overwritten)",
  orphan: "drift: a block for a target rules.lock no longer lists",
  invalid: "invalid: damaged or repeated markers",
};

/** → exit code */
export async function syncMain(argv = [], o = {}) {
  const out = o.out ?? ((l) => console.log(l));
  const env = o.env ?? process.env;
  const isTTY = o.isTTY ?? (() => Boolean(process.stdin.isTTY && process.stdout.isTTY));
  const command = o.command ?? ((v) => `ad ${v}`);
  const name = PRODUCT.displayName;
  const known = new Set(["--check", "--write", "--uninstall", "--json"]);
  const bad = argv.find((a) => !known.has(a));
  const modes = argv.filter((a) => a !== "--json" && a !== "--check");
  if (argv.includes("--help") || argv.includes("-h")) {
    out(syncUsage(command));
    return 0;
  }
  if (bad || modes.length > 1 || (modes.length && argv.includes("--check"))) {
    if (bad === "--yes" || bad === "-y") out(`${name}: rule sync has no --yes; run --write in your own terminal.`);
    else if (bad) out(`${name}: unknown option ${bad}`);
    out(syncUsage(command));
    return 1;
  }
  const mode = modes[0] ?? "--check";
  const sync = await import("../rules/sync.mjs");
  const projectRoot = o.projectRoot ?? (await projectRootOf(o.cwd ?? process.cwd()));
  const fsx = o.fsx;

  if (mode === "--check") {
    const st = sync.checkSync(projectRoot, fsx ? { fsx } : {});
    if (argv.includes("--json")) {
      out(JSON.stringify(st, null, 2));
      return st.code;
    }
    if (st.none && !st.files.length) {
      out(`${name}: not set up: no ${sync.LOCK_FILE} here. Run \`${command("rules lock propose")}\` to propose one.`);
      return st.code;
    }
    for (const e of st.errors) out(`error: ${e}`);
    for (const s of st.skipped) out(`not synced: rule ${s.id} (${s.why})${s.approval && s.why.startsWith("not approved") ? `; approve its rendered line with "approved": "${s.approval.slice(0, 12)}"` : ""}`);
    for (const f of st.files) out(`${f.file}: ${STATE_TEXT[f.state]}`);
    if (st.code === 1 || st.code === 2) out(`Run \`${command("rules sync --write")}\` in your own terminal to update.`);
    return st.code;
  }

  const fromAgent = env.AD_TOOL_SHELL === "1" || !isTTY();
  if (fromAgent) {
    out(`${name}: instruction files are changed by the user, in their own terminal. Nothing changed.`);
    return 1;
  }
  const rs = await import("./review-service.mjs");
  const t = await (o.token ?? (() => rs.reviewToken({ ask: o.ask, out })))();
  if (!t?.token || !rs.isReviewToken(t.token)) {
    out(`${name}: nothing changed: this needs your own terminal (${t?.refused ?? "not your own terminal"}).`);
    return 1;
  }
  const r = mode === "--write" ? sync.writeSync(projectRoot, fsx ? { fsx } : {}) : sync.uninstallSync(projectRoot, fsx ? { fsx } : {});
  if (r.refused) {
    out(`${name}: ${r.refused}. Nothing changed.`);
    return 1;
  }
  const done = r.written ?? r.removed;
  const verb = mode === "--write" ? "updated" : "removed the block from";
  out(done.length ? `${name}: ${verb} ${done.join(", ")}.` : `${name}: nothing to do.`);
  return 0;
}

async function projectRootOf(cwd) {
  const { gitRoots } = await import("../hooks/git-root.mjs");
  const g = gitRoots(path.resolve(cwd));
  return g?.top ?? path.resolve(cwd);
}

// `ad rules lock propose`: the accepted, sync-eligible notes of this project (trust.mjs
// syncEligibleSql), each with the `approved` sha of its rendered line, for the user to review
// and commit. A new lock is written as is; an existing (committed) lock is replaced only with
// the user's own-terminal review token, after the diff is shown.

export const DEFAULT_TARGETS = Object.freeze(["agents", "claude"]);

/** The proposed lock object. rows: [{id, text}] in id order; old: the current lock (parsed JSON) or null. */
export function proposeLock(rows, old, { approvalOf }) {
  const targets = Array.isArray(old?.targets) && old.targets.length ? [...old.targets] : [...DEFAULT_TARGETS];
  const rules = [];
  for (const r of rows) {
    const approved = approvalOf(r.text);
    if (!approved || approved === approvalOf("")) continue; // renders empty
    rules.push({ id: `note-${r.id}`, text: r.text, scope: "project", provenance: r.provenance, approved });
  }
  return { version: 1, targets, rules };
}

/** A line diff (LCS) of two texts: lines prefixed "  ", "- " or "+ ". */
export function lineDiff(a, b) {
  const x = a.split("\n");
  const y = b.split("\n");
  const n = x.length;
  const m = y.length;
  const L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) {
      out.push(`  ${x[i]}`);
      i++;
      j++;
    } else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) out.push(`+ ${y[j++]}`);
    else out.push(`- ${x[i++]}`);
  }
  return out;
}

/** → exit code */
export async function lockMain(argv = [], o = {}) {
  const out = o.out ?? ((l) => console.log(l));
  const env = o.env ?? process.env;
  const isTTY = o.isTTY ?? (() => Boolean(process.stdin.isTTY && process.stdout.isTTY));
  const command = o.command ?? ((v) => `ad ${v}`);
  const name = PRODUCT.displayName;
  const fsx = o.fsx ?? (await import("node:fs")).default;
  if (argv[0] !== "propose" || argv.length > 1) {
    out(`${name}: usage: ${command("rules lock propose")}   write a proposed .agent-daemon/rules.lock from this project's accepted notes`);
    return argv[0] === "--help" || argv[0] === "-h" ? 0 : 1;
  }
  const sync = await import("../rules/sync.mjs");
  const { syncEligibleSql } = await import("./trust.mjs");
  const cwd = o.cwd ?? process.cwd();
  const projectRoot = o.projectRoot ?? (await projectRootOf(cwd));
  const handle = o.handle ?? (await (await import("./episodic.mjs")).db().catch(() => null));
  if (!handle) {
    out(`${name}: the memory store can't be opened.`);
    return 1;
  }
  const projectId = o.projectId !== undefined ? o.projectId : (await import("./projects.mjs")).projectIdOf(cwd);
  if (!projectId) {
    out(`${name}: this folder isn't a known project; nothing to propose.`);
    return 1;
  }
  const rows = handle.all(`SELECT id, text, provenance FROM learnings WHERE project_id = ? AND ${syncEligibleSql()} ORDER BY id`, [projectId]);
  const file = path.join(projectRoot, sync.LOCK_FILE);
  let oldRaw = null;
  try {
    oldRaw = fsx.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  let old = null;
  if (oldRaw !== null) {
    try {
      old = JSON.parse(oldRaw);
    } catch {
      old = null;
    }
  }
  const next = `${JSON.stringify(proposeLock(rows, old, { approvalOf: sync.approvalOf }), null, 2)}\n`;
  if (oldRaw === next) {
    out(`${name}: ${sync.LOCK_FILE} already matches the accepted notes (${rows.length}).`);
    return 0;
  }
  for (const l of lineDiff(oldRaw ?? "", next)) out(l);
  if (oldRaw !== null) {
    const fromAgent = env.AD_TOOL_SHELL === "1" || !isTTY();
    const rs = fromAgent ? null : await import("./review-service.mjs");
    const t = fromAgent ? null : await (o.token ?? (() => rs.reviewToken({ ask: o.ask, out })))();
    if (!t?.token || !(o.isReviewToken ?? rs.isReviewToken)(t.token)) {
      out(`${name}: ${sync.LOCK_FILE} exists; replacing it needs your own terminal. Nothing changed.`);
      return 1;
    }
  }
  // Never through a symlink (the folder or the file could point outside the project), and
  // written whole (temp file + rename): a half-written lock is never left behind.
  if (sync.linkOn(projectRoot, sync.LOCK_FILE, fsx)) {
    out(`${name}: ${sync.LOCK_FILE}: a symlink on the way; not written through links. Nothing changed.`);
    return 1;
  }
  sync.atomicWrite(file, next, fsx);
  out(`${name}: wrote ${sync.LOCK_FILE} (${rows.length} rule${rows.length === 1 ? "" : "s"}). Review it, commit it, then run \`${command("rules sync --write")}\`.`);
  return 0;
}
