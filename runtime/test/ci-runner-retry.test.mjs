// W8: a run that waits for a runner is told apart from a failure; PR and push runs
// are re-run, release runs only reported, and the workflow can't do more than that.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { action, classifyRun, MAX_ATTEMPTS, RELEASE_WORKFLOWS } from "../scripts/ci-runner-retry.mjs";

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const yml = fs.readFileSync(path.resolve(RUNTIME, "..", ".github", "workflows", "ci-runner-retry.yml"), "utf8").replace(/\r\n/g, "\n");

const NOW = Date.parse("2026-12-05T12:00:00Z");
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const run = (o = {}) => ({ id: 1, status: "queued", event: "pull_request", path: ".github/workflows/test.yml", run_attempt: 1, created_at: ago(20), ...o });

test("a run queued 15+ min with 0 jobs has no runner; under 15 it is still waiting", () => {
  assert.equal(classifyRun(run(), [], NOW).kind, "no-runner");
  assert.equal(classifyRun(run({ created_at: ago(5) }), [], NOW).kind, "waiting");
  assert.equal(classifyRun(run({ created_at: ago(5) }), [], NOW, { minutes: 4 }).kind, "no-runner");
});

test("one leg queued with no runner (macOS) while others ran: re-run the failed/cancelled jobs only", () => {
  const jobs = [
    { name: "ubuntu-latest / node 22", status: "completed" },
    { name: "macos-latest / node 22", status: "queued", runner_name: null, created_at: ago(18) },
  ];
  const c = classifyRun(run({ status: "in_progress" }), jobs, NOW);
  assert.equal(c.kind, "no-runner");
  assert.deepEqual(c.queuedJobs, ["macos-latest / node 22"]);
  assert.equal(action(c), "rerun-failed");
  assert.equal(classifyRun(run({ status: "in_progress" }), [{ name: "x", status: "in_progress", runner_name: "r" }], NOW).kind, "ok", "a running job is not a wait");
});

test("release runs are reported, never re-run; retries stop at the cap", () => {
  for (const wf of RELEASE_WORKFLOWS) assert.equal(action(classifyRun(run({ event: "workflow_dispatch", path: `.github/workflows/${wf}` }), [], NOW)), "report", wf);
  assert.equal(action(classifyRun(run(), [], NOW)), "rerun");
  assert.equal(action(classifyRun(run({ run_attempt: MAX_ATTEMPTS }), [], NOW)), "give-up");
  assert.equal(action(classifyRun(run({ created_at: ago(1) }), [], NOW)), "none");
});

test("the workflow: schedule + dispatch, actions:write in the job only, script does the work", () => {
  assert.match(yml, /\non:\n {2}schedule:\n {4}- cron: "\*\/15 \* \* \* \*"\n {2}workflow_dispatch:/);
  assert.match(yml, /^permissions:\n {2}contents: read$/m);
  assert.match(yml, /\n {6}actions: write\n/);
  assert.doesNotMatch(yml, /contents: write|id-token|secrets\./, "it can re-run runs and nothing else");
  assert.match(yml, /node runtime\/scripts\/ci-runner-retry\.mjs --repo "\$GITHUB_REPOSITORY" --minutes 15/);
  assert.doesNotMatch(yml, /run: [^\n]*\$\{\{\s*inputs\./, "inputs go through env");
});
