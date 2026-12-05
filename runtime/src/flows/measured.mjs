// The measured-cost companion of flows/tiers.json (plugin-skills-workflows 05 F1v): token, time
// and first-run prompt ranges per preset, depth, profile and session family, recorded by the
// F1v eval harness (bench/flows-evals) and read for `flows context`'s cost line. Until a LIVE
// pass has written the file the line says "not yet measured": a file whose `source` is not
// "live" (a mock pass) is valid but never read as a measurement.
//
// File: flows/tiers.measured.json
//   { "v": 1, "source": "live"|"mock", "generated": "<ISO>", "host": "claude-code 2.1.x",
//     "build": "<flows plugin version>",
//     "rows": [ { "preset", "depth", "profile", "family", "n",
//                 "tokens": {min, median, max}, "ms": {min, median, max}, "agents": {min, median, max},
//                 "prompts": { "withAllow": <int|null>, "withoutAllow": <int|null> } } ] }
// Pure functions only: no file reads here besides readMeasured.

import fs from "node:fs";

export const MEASURED_FILE = "tiers.measured.json";
export const PRESET_NAMES = Object.freeze(["build", "iterate", "critique", "parallel"]);
export const DEPTHS = Object.freeze(["light", "full"]);
export const PROFILES = Object.freeze(["default", "quality", "budget", "inherit"]);
export const FAMILIES = Object.freeze(["haiku", "sonnet", "opus", "fable", "opusplan", "unknown"]);

const isNum = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isInt = (v) => Number.isInteger(v) && v >= 0;

/** { min, median, max } of a list of numbers (median: the lower middle for an even count). */
export function range(values) {
  const v = values.filter(isNum).sort((a, b) => a - b);
  if (!v.length) return null;
  return { min: v[0], median: v[Math.floor((v.length - 1) / 2)], max: v[v.length - 1] };
}

export function emptyMeasured({ source = "mock", host = "unknown", build = "unknown", now = new Date() } = {}) {
  return { v: 1, source, generated: now.toISOString(), host, build, rows: [] };
}

function checkRange(r, what, { positive = false } = {}) {
  if (!r || !isNum(r.min) || !isNum(r.median) || !isNum(r.max)) throw new Error(`measured: ${what} needs numeric min, median, max`);
  if (positive && !(r.min > 0)) throw new Error(`measured: ${what} must be above 0 (a run that reported no usage is not a measurement)`);
  if (!(r.min <= r.median && r.median <= r.max)) throw new Error(`measured: ${what} must satisfy min <= median <= max`);
}

/** Check a measured document's shape; throws on anything `flows context` couldn't use. → the doc. */
export function validateMeasured(doc) {
  const fail = (m) => {
    throw new Error(`measured: ${m}`);
  };
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) fail("not an object");
  if (doc.v !== 1) fail("v must be 1");
  if (doc.source !== "live" && doc.source !== "mock") fail('source must be "live" or "mock"');
  if (typeof doc.generated !== "string" || Number.isNaN(Date.parse(doc.generated))) fail("generated must be an ISO date");
  if (!Array.isArray(doc.rows)) fail("rows missing");
  const seen = new Set();
  for (const k of ["host", "build"]) if (doc[k] !== undefined && typeof doc[k] !== "string") fail(`${k} must be a string`);
  doc.rows.forEach((r, i) => {
    const at = `row ${i}`;
    if (!r || typeof r !== "object") fail(`${at}: not an object`);
    if (!PRESET_NAMES.includes(r.preset)) fail(`${at}: preset`);
    if (!DEPTHS.includes(r.depth)) fail(`${at}: depth`);
    if (!PROFILES.includes(r.profile)) fail(`${at}: profile`);
    if (!FAMILIES.includes(r.family)) fail(`${at}: family`);
    if (!isInt(r.n) || r.n < 1) fail(`${at}: n`);
    const key = [r.preset, r.depth, r.profile, r.family].join("/");
    if (seen.has(key)) fail(`${at}: duplicate ${key}`);
    seen.add(key);
    checkRange(r.tokens, `${at} tokens`, { positive: true });
    checkRange(r.ms, `${at} ms`, { positive: true });
    if (r.agents !== undefined) checkRange(r.agents, `${at} agents`);
    const p = r.prompts ?? {};
    for (const k of ["withAllow", "withoutAllow"]) if (p[k] !== null && p[k] !== undefined && !isInt(p[k])) fail(`${at}: prompts.${k}`);
  });
  return doc;
}

/** Read and check a measured file; → the doc, or null when it is missing or unusable. */
export function readMeasured(file) {
  try {
    return validateMeasured(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

/** The row for one (preset, depth, profile, family) from a LIVE pass, or null. */
export function lookup(doc, { preset, depth, profile, family }) {
  if (!doc || doc.source !== "live") return null;
  return doc.rows.find((r) => r.preset === preset && r.depth === depth && r.profile === profile && r.family === family) ?? null;
}

const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));
const min = (ms) => Math.max(1, Math.round(ms / 60000));

/** The measured part of the cost line: tokens, time and (when known) prompts; or "not yet measured". */
export function costRange(doc, q) {
  const r = lookup(doc, q);
  if (!r) return "not yet measured";
  const parts = [`tokens ${k(r.tokens.min)}-${k(r.tokens.max)} (median ${k(r.tokens.median)}, n=${r.n})`, `time ${min(r.ms.min)}-${min(r.ms.max)} min`];
  const p = r.prompts ?? {};
  if (isInt(p.withAllow) || isInt(p.withoutAllow)) parts.push(`first-run prompts ${p.withAllow ?? "?"} with allow rules, ${p.withoutAllow ?? "?"} without`);
  return parts.join(", ");
}
