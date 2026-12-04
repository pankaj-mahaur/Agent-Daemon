// Recording: token, time and first-run prompt counts per preset, depth, profile and session
// family, from the traces of a pass, into the companion data file of tiers.json
// (runtime/src/flows/measured.mjs: flows/tiers.measured.json). A mock pass writes
// `source: "mock"`, which `flows context` never reads as a measurement.
import fs from "node:fs";
import path from "node:path";
import { range, emptyMeasured, validateMeasured, MEASURED_FILE } from "../../../runtime/src/flows/measured.mjs";
import { totalUsage } from "./trace.mjs";

const key = (m) => [m.preset, m.depth, m.profile, m.family].join("/");

/** Agents spawned by a run: every `spawn` event after the approval (the planner counts). */
const agentCount = (t) => t.of("spawn").length;

/** → a measured document from traces that carry meta { preset, depth, profile, family }. */
export function aggregateMeasured(traces, { source = "mock", host = "unknown", build = "unknown", now = new Date() } = {}) {
  const groups = new Map();
  for (const t of traces) {
    const m = t.meta;
    if (!m.preset || !m.depth || !m.profile || !m.family) continue;
    if (!t.of("usage").length) continue;
    const g = groups.get(key(m)) ?? { m, tokens: [], ms: [], agents: [], withAllow: [], withoutAllow: [] };
    g.tokens.push(totalUsage(t).weighted);
    g.ms.push(t.wallMs);
    g.agents.push(agentCount(t));
    const prompts = t.of("prompt");
    if (prompts.length || t.meta.backend === "sim") {
      g.withAllow.push(prompts.filter((p) => p.variant === "withAllow").length);
      g.withoutAllow.push(prompts.filter((p) => p.variant === "withoutAllow").length);
    }
    groups.set(key(m), g);
  }
  const doc = emptyMeasured({ source, host, build, now });
  for (const g of [...groups.values()].sort((a, b) => key(a.m).localeCompare(key(b.m)))) {
    const first = (list) => (list.length ? range(list).min : null); // the first run's count: the smallest seen is the floor, the max the worst case
    const pa = range(g.withAllow);
    const pw = range(g.withoutAllow);
    doc.rows.push({
      preset: g.m.preset,
      depth: g.m.depth,
      profile: g.m.profile,
      family: g.m.family,
      n: g.tokens.length,
      tokens: range(g.tokens),
      ms: range(g.ms),
      agents: range(g.agents),
      // first-run prompts: the worst case over the runs (a user's first run is not the best one)
      prompts: { withAllow: pa ? pa.max : null, withoutAllow: pw ? pw.max : null },
    });
    void first;
  }
  return validateMeasured(doc);
}

/** Write the measured file. A mock document is refused at the repo's real path unless `force`. */
export function writeMeasured(doc, file, { force = false } = {}) {
  validateMeasured(doc);
  if (doc.source !== "live" && path.basename(file) === MEASURED_FILE && !force) {
    throw new Error(`refusing to write a ${doc.source} pass to ${file}: only a live pass is a measurement (use another path for a mock pass)`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n");
  return file;
}
