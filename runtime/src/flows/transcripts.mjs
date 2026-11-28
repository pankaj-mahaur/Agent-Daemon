// The run table's used model (plugin-skills-workflows 03 §3; FD45; S-TIER 08 §5). Neither the
// Agent hand-back nor the workflow notification carries the model a subagent ran on, but each
// workflow agent's transcript does: <session>/subagents/workflows/<run>/agent-*.jsonl, one JSON
// object per line, `message.model` on assistant turns. The host doesn't cap a per-call model at
// the session's, so a model above the session's family is flagged here (the ceiling is ours).

import fs from "node:fs";
import path from "node:path";
import TIERS from "./tiers-data.mjs";
import { familyOf } from "./tiers.mjs";

const RANK = Object.fromEntries(TIERS.families.map((f, i) => [f, i]));
/** opusplan plans on Opus: its ceiling is Opus. */
const ceilingOf = (session) => (session === "opusplan" ? "opus" : session);

/**
 * → { rows: [{ agent, models: [id], family, above }], flagged: n, session }
 * `dir` is the workflow run's transcript folder; unreadable lines are skipped.
 */
export function usedModels(dir, session, { maxBytes = 8 * 1024 * 1024 } = {}) {
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^agent-.*\.jsonl$/.test(f)).sort();
  } catch {
    return { rows: [], flagged: 0, session, missing: true };
  }
  const ceiling = ceilingOf(session);
  const rows = files.map((f) => {
    const models = new Set();
    let text = "";
    try {
      const fd = fs.openSync(path.join(dir, f), "r");
      try {
        const size = Math.min(fs.fstatSync(fd).size, maxBytes);
        const buf = Buffer.alloc(size);
        fs.readSync(fd, buf, 0, size, 0);
        text = buf.toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
    } catch {}
    for (const line of text.split("\n")) {
      if (!line.includes('"model"')) continue;
      try {
        const m = JSON.parse(line)?.message?.model;
        if (typeof m === "string" && m && m !== "<synthetic>") models.add(m);
      } catch {}
    }
    const fams = [...models].map(familyOf);
    const top = fams.reduce((a, b) => ((RANK[b] ?? -1) > (RANK[a] ?? -1) ? b : a), fams[0] ?? "unknown");
    const above = ceiling in RANK && top in RANK && RANK[top] > RANK[ceiling];
    return { agent: f.replace(/\.jsonl$/, ""), models: [...models], family: top, above };
  });
  return { rows, flagged: rows.filter((r) => r.above).length, session };
}
