#!/usr/bin/env node
// W8: GitHub sometimes leaves a run "queued" with no runner for 20+ minutes (most
// often a macOS leg) while Actions reports healthy. That is a runner wait, not a
// test failure, and it is counted apart from failures (docs/testing.md, "Runner waits").
//
//   node runtime/scripts/ci-runner-retry.mjs [--repo o/r] [--minutes 15] [--apply] [--json]
//
// Lists the repo's queued and in-progress runs and classifies each:
//   - no-runner: queued ≥ --minutes with 0 jobs, or with a job still queued without a runner
//   - waiting:   queued, but not for long enough yet
//   - ok:        everything else
// With --apply, a no-runner run of a PR or push (test.yml, skills-lint.yml) is cancelled
// and re-run (`gh run rerun`, or `--failed` when some jobs already ran), at most
// MAX_ATTEMPTS times. A release run (release-memory.yml, engine-upgrade.yml) is never
// re-run here: its macOS and other legs are required, and re-dispatching a release is
// the owner's call. It is reported with exit code 3 so the owner can dispatch again
// (a run with 0 jobs published nothing, so that is not a duplicate publish).
// Needs `gh` signed in with actions:write for --apply (GH_TOKEN in the workflow).

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const RELEASE_WORKFLOWS = ["release-memory.yml", "engine-upgrade.yml"];
export const MAX_ATTEMPTS = 3;

const workflowFile = (run) => String(run.path || "").split("@")[0].split("/").pop();

// run: a GitHub workflow run; jobs: its jobs; now: ms. Pure, for tests.
export function classifyRun(run, jobs, now, { minutes = 15 } = {}) {
  const queuedJobs = jobs.filter((j) => j.status === "queued" && !j.runner_name);
  const since = (t) => (now - Date.parse(t)) / 60000;
  const age = since(run.run_started_at || run.created_at);
  const release = RELEASE_WORKFLOWS.includes(workflowFile(run));
  const base = { id: run.id, workflow: workflowFile(run), event: run.event, attempt: run.run_attempt || 1, release, queuedJobs: queuedJobs.map((j) => j.name) };
  if (run.status === "queued" && jobs.length === 0) {
    return { ...base, kind: age >= minutes ? "no-runner" : "waiting", minutes: Math.floor(age), anyRan: false };
  }
  const stuck = queuedJobs.filter((j) => since(j.created_at || run.created_at) >= minutes);
  if (stuck.length) {
    return { ...base, kind: "no-runner", minutes: Math.floor(Math.max(...stuck.map((j) => since(j.created_at || run.created_at)))), anyRan: jobs.length > queuedJobs.length };
  }
  return { ...base, kind: queuedJobs.length ? "waiting" : "ok", minutes: Math.floor(age), anyRan: jobs.length > queuedJobs.length };
}

// What --apply does for one classified run.
export function action(c) {
  if (c.kind !== "no-runner") return "none";
  if (c.release) return "report";
  if (c.attempt >= MAX_ATTEMPTS) return "give-up";
  return c.anyRan ? "rerun-failed" : "rerun";
}

function gh(args) {
  const r = spawnSync("gh", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`gh ${args.join(" ")}: ${r.stderr.trim()}`);
  return r.stdout;
}

function parseArgs(argv) {
  const o = { repo: process.env.GITHUB_REPOSITORY || "", minutes: 15, apply: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--repo") o.repo = argv[++i];
    else if (a === "--minutes") o.minutes = Number(argv[++i]);
    else if (a === "--apply") o.apply = true;
    else if (a === "--json") o.json = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(o.repo)) throw new Error("--repo owner/name (or GITHUB_REPOSITORY) is required");
  if (!(o.minutes > 0)) throw new Error("--minutes must be a positive number");
  return o;
}

function waitCancelled(repo, id) {
  for (let i = 0; i < 30; i++) {
    const s = JSON.parse(gh(["api", `repos/${repo}/actions/runs/${id}`])).status;
    if (s === "completed") return;
    spawnSync(process.execPath, ["-e", "setTimeout(()=>{},2000)"]);
  }
  throw new Error(`run ${id} did not finish cancelling`);
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  const now = Date.now();
  const runs = ["queued", "in_progress"].flatMap((status) =>
    JSON.parse(gh(["api", `repos/${o.repo}/actions/runs?status=${status}&per_page=100`])).workflow_runs);
  const out = [];
  for (const run of runs) {
    const jobs = JSON.parse(gh(["api", `repos/${o.repo}/actions/runs/${run.id}/jobs?per_page=100`])).jobs;
    const c = classifyRun(run, jobs, now, o);
    c.action = action(c);
    if (o.apply && (c.action === "rerun" || c.action === "rerun-failed")) {
      gh(["run", "cancel", String(run.id), "--repo", o.repo]);
      waitCancelled(o.repo, run.id);
      gh(["run", "rerun", String(run.id), "--repo", o.repo, ...(c.action === "rerun-failed" ? ["--failed"] : [])]);
      c.done = true;
    }
    out.push(c);
  }
  if (o.json) console.log(JSON.stringify(out, null, 2));
  else for (const c of out) if (c.kind !== "ok") console.log(`${c.kind}\t${c.workflow}\t#${c.id}\t${c.event}\tattempt ${c.attempt}\t${c.minutes} min\t${c.action}${c.done ? " (done)" : ""}\t${c.queuedJobs.join(", ")}`);
  const report = out.filter((c) => c.action === "report");
  for (const c of report) console.log(`::warning::${c.workflow} run ${c.id} has waited ${c.minutes} min for a runner; release runs are not re-run automatically: cancel it and dispatch again`);
  process.exitCode = report.length ? 3 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { main(); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
