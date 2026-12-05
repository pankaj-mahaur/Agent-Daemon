// `ad rules sync …` — rule sync from the committed rules.lock (Phase D G1.4).
//   rules sync [--check] [--json]   read-only, for CI: exit 0 in sync, 1 drift, 2 missing, 3 invalid
//   rules sync --write              the user, in their own terminal (the review token); no --yes
//   rules sync --uninstall          the same gate; removes exactly the blocks

import path from "node:path";
import { PRODUCT } from "../product.mjs";

export function syncUsage(command = (v) => `ad ${v}`) {
  return [
    `${PRODUCT.displayName} rule sync (.agent-daemon/rules.lock):`,
    `  ${command("rules sync --check")} [--json]   compare the instruction files with rules.lock (exit 0 in sync, 1 drift, 2 missing, 3 invalid)`,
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
      out(`${name}: no ${sync.LOCK_FILE} here; nothing to sync.`);
      return 0;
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
