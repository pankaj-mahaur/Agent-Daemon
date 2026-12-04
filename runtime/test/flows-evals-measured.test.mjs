// F1v: the measured-cost data file (flows/tiers.measured.json): its schema, the reader's cost-line
// text, the aggregation from traces, and the writer's refusal to let a mock pass pose as a measurement.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { range, emptyMeasured, validateMeasured, readMeasured, lookup, costRange, MEASURED_FILE } from "../src/flows/measured.mjs";
import { aggregateMeasured, writeMeasured } from "../../bench/flows-evals/lib/measure.mjs";
import { Trace } from "../../bench/flows-evals/lib/trace.mjs";
import { runSim } from "../../bench/flows-evals/lib/sim.mjs";

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "flows-measured-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

const row = (o = {}) => ({ preset: "build", depth: "light", profile: "default", family: "sonnet", n: 5, tokens: { min: 100_000, median: 150_000, max: 260_000 }, ms: { min: 120_000, median: 300_000, max: 600_000 }, prompts: { withAllow: 2, withoutAllow: 9 }, ...o });
const doc = (source, rows) => ({ ...emptyMeasured({ source, now: new Date("2026-12-04T10:00:00Z") }), rows });

test("range: min, lower median and max; empty gives null", () => {
  assert.deepEqual(range([5, 1, 3]), { min: 1, median: 3, max: 5 });
  assert.deepEqual(range([4, 1]), { min: 1, median: 1, max: 4 });
  assert.equal(range([]), null);
  assert.equal(range([NaN, -1]), null);
});

test("validateMeasured: accepts a good file and names what is wrong in a bad one", () => {
  validateMeasured(doc("live", [row()]));
  const bad = (d, re) => assert.throws(() => validateMeasured(d), re);
  bad(null, /not an object/);
  bad({ ...doc("live", []), v: 2 }, /v must be 1/);
  bad({ ...doc("live", []), source: "guess" }, /source/);
  bad(doc("live", [row({ preset: "fix" })]), /preset/);
  bad(doc("live", [row({ family: "gpt" })]), /family/);
  bad(doc("live", [row({ n: 0 })]), /\bn\b/);
  bad(doc("live", [row({ tokens: { min: 5, median: 1, max: 9 } })]), /min <= median <= max/);
  bad(doc("live", [row(), row()]), /duplicate/);
  bad(doc("live", [row({ prompts: { withAllow: -1 } })]), /prompts/);
});

test("costRange: a live row prints tokens, time and prompts; a mock file or a missing row says not yet measured", () => {
  const q = { preset: "build", depth: "light", profile: "default", family: "sonnet" };
  assert.equal(costRange(doc("live", [row()]), q), "tokens 100k-260k (median 150k, n=5), time 2-10 min, first-run prompts 2 with allow rules, 9 without");
  assert.equal(costRange(doc("mock", [row()]), q), "not yet measured");
  assert.equal(costRange(doc("live", [row()]), { ...q, depth: "full" }), "not yet measured");
  assert.equal(costRange(null, q), "not yet measured");
  assert.equal(lookup(doc("live", [row()]), q).n, 5);
  assert.match(costRange(doc("live", [row({ tokens: { min: 900_000, median: 1_500_000, max: 2_400_000 }, prompts: undefined })]), q), /tokens 900k-2\.4M/);
});

test("readMeasured: a missing, broken or invalid file is null, never a half-read cost line", () => {
  assert.equal(readMeasured(path.join(tmp, "none.json")), null);
  fs.writeFileSync(path.join(tmp, "broken.json"), "{");
  assert.equal(readMeasured(path.join(tmp, "broken.json")), null);
  fs.writeFileSync(path.join(tmp, "ok.json"), JSON.stringify(doc("live", [row()])));
  assert.equal(readMeasured(path.join(tmp, "ok.json")).rows.length, 1);
});

test("aggregateMeasured: groups traces by preset, depth, profile and family into ranges and worst-case prompt counts", () => {
  const mk = (tokens, ms, withAllow, withoutAllow, over = {}) => {
    const t = new Trace({ backend: "sim", preset: "build", depth: "light", profile: "default", family: "sonnet", ...over });
    t.add("usage", { who: "x", input: tokens, output: 0, cacheRead: 0, cacheCreate: 0 });
    for (let i = 0; i < withAllow; i++) t.add("prompt", { variant: "withAllow" });
    for (let i = 0; i < withoutAllow; i++) t.add("prompt", { variant: "withoutAllow" });
    t.add("spawn", { agent_type: "flow:planner", agent_id: "a", brief: "" });
    t.wallMs = ms;
    return t;
  };
  const d = aggregateMeasured([mk(100, 1000, 1, 8), mk(300, 3000, 2, 11), mk(200, 2000, 1, 9), mk(50, 500, 0, 0, { family: "haiku" }), new Trace({ backend: "sim" })], { source: "mock" });
  assert.equal(d.rows.length, 2);
  const s = d.rows.find((r) => r.family === "sonnet");
  assert.equal(s.n, 3);
  assert.deepEqual(s.tokens, { min: 100, median: 200, max: 300 });
  assert.deepEqual(s.prompts, { withAllow: 2, withoutAllow: 11 });
  assert.equal(s.agents.median, 1);
  assert.equal(d.source, "mock");
});

test("writeMeasured: a mock pass can't be written to flows/tiers.measured.json; a live one can; the file round-trips", () => {
  const live = doc("live", [row()]);
  const mock = doc("mock", [row()]);
  assert.throws(() => writeMeasured(mock, path.join(tmp, MEASURED_FILE)), /only a live pass is a measurement/);
  const mockFile = writeMeasured(mock, path.join(tmp, "elsewhere", "mock-measured.json"));
  assert.equal(readMeasured(mockFile).source, "mock");
  const f = writeMeasured(live, path.join(tmp, MEASURED_FILE));
  assert.deepEqual(readMeasured(f), live);
  assert.throws(() => writeMeasured({ ...live, v: 9 }, path.join(tmp, "x.json")), /v must be 1/);
});

test("a mock run's traces aggregate into a valid measured file with prompt counts from the real paste block", async () => {
  const t = await runSim({ kind: "build", preset: "build", depth: "light", profile: "default", model: "sonnet", dirty: false, opts: { depth: "Light" } });
  const d = aggregateMeasured([t], { source: "mock" });
  assert.equal(d.rows.length, 1);
  const p = d.rows[0].prompts;
  assert.ok(p.withAllow < p.withoutAllow, `allow rules cut the prompts: ${JSON.stringify(p)}`);
  assert.ok(p.withAllow >= 1, "flows-apply always prompts: it is the user's consent");
  assert.ok(d.rows[0].tokens.min > 0);
});
