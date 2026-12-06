// CI quality numbers (runtime/scripts/ci-quality.mjs): pure maths on a saved fixture, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeStats, failedTestNames, renderSection, replaceSection, median, percentile, dur, main, START, END } from "../scripts/ci-quality.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, "fixtures", "ci-quality", "runs.json");
const data = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));

test("median and percentile", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([]), null);
  assert.equal(percentile([10, 20, 20, 30, 40, 60, 120], 90), 120);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
  assert.equal(dur(20000), "20 s");
  assert.equal(dur(65000), "1 min 05 s");
  assert.equal(dur(null), "–");
});

test("pass rates per job: first try, after reruns, fixed by a rerun; skipped jobs are not counted", () => {
  const s = computeStats(data);
  assert.equal(s.n, 3);
  assert.equal(s.runsRetried, 1);
  assert.deepEqual(s.jobs.map((j) => j.name), ["ubuntu-latest / node 22", "windows-latest / node 22"]);
  const [u, w] = s.jobs;
  assert.equal(u.runs, 3);
  assert.equal(u.firstPass, 2 / 3);
  assert.equal(u.finalPass, 1);
  assert.equal(u.rerunFixed, 1);
  assert.equal(w.firstPass, 2 / 3);
  assert.equal(w.finalPass, 2 / 3);
  assert.equal(w.rerunFixed, 0);
});

test("a job cancelled on the first try and passed on a rerun is not a first-try pass", () => {
  const job = (conclusion, d) => ({ name: "j", conclusion, created_at: `2026-11-01T10:00:0${d}Z`, started_at: `2026-11-01T10:00:0${d}Z`, completed_at: `2026-11-01T10:01:0${d}Z` });
  const s = computeStats({ runs: [{ id: 9, attempts: [{ attempt: 1, jobs: [job("cancelled", 0)] }, { attempt: 2, jobs: [job("success", 1)] }] }, { id: 8, attempts: [{ attempt: 1, jobs: [job("cancelled", 0)] }] }] });
  assert.deepEqual([s.jobs[0].runs, s.jobs[0].firstPass, s.jobs[0].finalPass, s.jobs[0].rerunFixed], [1, 0, 1, 1]);
});

test("durations come from the last attempt that ran the job; waits from every attempt", () => {
  const [u, w] = computeStats(data).jobs;
  assert.equal(u.medianMs, 300_000); // 240 s (rerun), 360 s, 300 s
  assert.equal(u.waitMedianMs, 20_000); // 10, 20, 30, 20
  assert.equal(w.medianMs, 600_000);
  assert.equal(w.waitMedianMs, 60_000);
  const all = computeStats(data).wait;
  assert.deepEqual(all, { medianMs: 30_000, p90Ms: 120_000, maxMs: 120_000 });
});

test("a failed test is flaky when a later attempt of the same job passed", () => {
  const { tests } = computeStats(data);
  const lock = tests.find((t) => t.test === "lock race under load");
  assert.deepEqual(lock, { job: "ubuntu-latest / node 22", test: "lock race under load", failures: 1, fixedByRerun: 1 });
  const p = tests.find((t) => t.test === "path | check");
  assert.equal(p.fixedByRerun, 0);
});

test("test names from TAP and spec lines in a gh failed log; summary headers dropped", () => {
  const log = [
    "ubuntu-latest / node 22\tRun tests\t2026-11-30T10:04:00.1234567Z not ok 12 - lock race under load",
    "ubuntu-latest / node 22\tRun tests\t2026-11-30T10:04:00.1234567Z     not ok 3 - subtest name # TODO",
    "ubuntu-latest / node 22\tRun tests\t2026-11-30T10:04:00.1234567Z \u{2716} failing tests:",
    "ubuntu-latest / node 22\tRun tests\t2026-11-30T10:04:00.1234567Z \u{2716} spec name (12.5ms)",
    "ubuntu-latest / node 22\tRun tests\t2026-11-30T10:04:00.1234567Z ok 13 - passes",
  ].join("\n");
  assert.deepEqual(failedTestNames(log), ["lock race under load", "subtest name", "spec name"]);
  assert.deepEqual(failedTestNames("not ok 3 - parses #tag lines"), ["parses #tag lines"]);
});

test("the section is marked, dated, names N and how to regenerate, and escapes pipes", () => {
  const sec = renderSection(computeStats(data), { date: "2026-12-01", oldest: "2026-11-28T10:00:00Z", newest: "2026-11-30T10:00:00Z" });
  assert.ok(sec.startsWith(START) && sec.endsWith(END));
  assert.match(sec, /Generated 2026-12-01 from the last 3 completed `test\.yml` runs on `main` \(2026-11-28 to 2026-11-30\); 1 of them were rerun/);
  assert.match(sec, /node runtime\/scripts\/ci-quality\.mjs --runs 3 --write/);
  assert.match(sec, /\| ubuntu-latest \/ node 22 \| 3 \| 66\.7% \| 100% \| 1 \| 5 min 00 s \| 20 s \| 30 s \|/);
  assert.match(sec, /path \\\| check/);
  assert.match(sec, /median 30 s, p90 2 min 00 s, max 2 min 00 s/);
});

test("replaceSection swaps only the marked block, or appends it once", () => {
  const doc = `# T\n\nbefore\n\n${START}\nold\n${END}\n\nafter\n`;
  const next = replaceSection(doc, `${START}\nnew\n${END}`);
  assert.equal(next, `# T\n\nbefore\n\n${START}\nnew\n${END}\n\nafter\n`);
  const appended = replaceSection("# T\n", `${START}\nx\n${END}`);
  assert.match(appended, /## CI quality numbers\n\n<!-- ci-quality:start/);
  assert.equal(replaceSection(appended, `${START}\ny\n${END}`).split(START).length, 2);
  assert.throws(() => replaceSection(`${END}\n${START}\nold\n`, "x"), /no end marker/);
});

test("main --from --write rewrites a doc offline", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-ciq-"));
  try {
    const doc = path.join(dir, "testing.md");
    fs.writeFileSync(doc, `# Testing\n\n${START}\nold\n${END}\n`);
    const out = process.stdout.write;
    process.stdout.write = () => true;
    try {
      main(["--from", FIXTURE, "--doc", doc, "--write"]);
    } finally {
      process.stdout.write = out;
    }
    const text = fs.readFileSync(doc, "utf8");
    assert.match(text, /Generated 2026-12-01 from the last 3/);
    assert.doesNotMatch(text, /\nold\n/);
    assert.throws(() => main(["--runs", "0", "--from", FIXTURE]), /whole number/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
