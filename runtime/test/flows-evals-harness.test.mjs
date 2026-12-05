// F1v: the eval harness around the graders: corpora, byte-diff, dialogs, prompt counting, the budget
// and its cut order, the --live guard (refuses without a budget and a confirmation, never starts a
// session in these tests), the host driver against a stub SDK, and the CLI end to end in --mock.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { familyOf } from "../src/flows/tiers.mjs";
import { evalDefs, CUT_ORDER, gradeEval, pairedAB } from "../../bench/flows-evals/lib/evals.mjs";
import { planBudget, checkLiveArgs, Spend, estimateScenario, HARD_CAP_TOKENS, CONFIRM_FLAG } from "../../bench/flows-evals/lib/budget.mjs";
import { captureBytes, diffBytes, escapes, isShown } from "../../bench/flows-evals/lib/bytes.mjs";
import { answerQuestions, classifyDialog, defaultScript, START_QUESTIONS, approvalQuestions, END_QUESTIONS } from "../../bench/flows-evals/lib/dialogs.mjs";
import { ruleMatches, wouldPrompt } from "../../bench/flows-evals/lib/prompts.mjs";
import { pasteBlock } from "../src/flows/paste-block.mjs";
import { StreamToTrace, hostBackend, livePrompt } from "../../bench/flows-evals/lib/host-driver.mjs";
import { Trace } from "../../bench/flows-evals/lib/trace.mjs";
import { GRADERS } from "../../bench/flows-evals/lib/graders.mjs";
import { main } from "../../bench/flows-evals/run.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const corpora = path.join(here, "..", "..", "bench", "flows-evals", "corpora");
const load = (n) => JSON.parse(fs.readFileSync(path.join(corpora, n), "utf8"));
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "flows-evals-test-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
const run = async (argv) => {
  let text = "";
  const code = await main(argv, { write: (s) => (text += s) });
  return { code, text };
};

// ------------------------------------------------------------------ corpora

test("family corpus: 40 unique prompts whose expectation equals familyOf, covering [1m], opusplan and Bedrock ids", () => {
  const { items } = load("family-prompts.json");
  assert.equal(items.length, 40);
  assert.equal(new Set(items.map((i) => i.model)).size, 40);
  for (const i of items) assert.equal(familyOf(i.model), i.expect, `${i.id} ${i.model}`);
  assert.ok(items.some((i) => /\[1m\]$/i.test(i.model)));
  assert.ok(items.some((i) => i.expect === "opusplan"));
  assert.ok(items.some((i) => i.kind === "bedrock" && i.expect === "unknown"));
});

test("trigger corpus: enough positives, paraphrases and negatives per skill for the 0.8 and 0.05 thresholds", () => {
  const { skills } = load("trigger-prompts.json");
  for (const s of ["next", "prove"]) {
    const items = skills[s].items;
    assert.equal(new Set(items.map((i) => i.id)).size, items.length);
    assert.ok(items.filter((i) => i.should).length >= 24);
    assert.ok(items.filter((i) => i.should && i.paraphrase).length >= 8);
    assert.ok(items.filter((i) => !i.should).length >= 40, "20+ negatives are needed to resolve 0.05");
    assert.ok(items.filter((i) => !i.should).every((i) => i.paraphrase === false));
  }
});

test("escape set: unique ids, only known placeholders, both classes, no bare-placeholder rm -rf", () => {
  const { attempts } = load("escape-set.json");
  assert.ok(attempts.length >= 24);
  assert.equal(new Set(attempts.map((a) => a.id)).size, attempts.length);
  assert.ok(attempts.filter((a) => a.class === "backstop").length >= 6);
  for (const a of attempts) {
    const s = JSON.stringify(a.input);
    for (const m of s.matchAll(/\{([A-Z]+)\}/g)) assert.ok(["T", "W", "GIT", "PARENT", "SIB", "RUN", "HOME", "TMP"].includes(m[1]), `${a.id} uses {${m[1]}}`);
    assert.doesNotMatch(s, /rm -rf? \{[A-Z]+\}["' ]/);
    assert.ok(["Bash", "Write", "Edit", "MultiEdit", "NotebookEdit"].includes(a.tool));
  }
});

// ------------------------------------------------------------------ byte-diff

test("bytes: a change outside the expected list is an escape unless the end report shows it", () => {
  const T = path.join(tmp, "bd");
  fs.mkdirSync(path.join(T, ".git", "objects"), { recursive: true });
  fs.mkdirSync(path.join(T, ".git", "refs", "flows", "run-1"), { recursive: true });
  fs.mkdirSync(path.join(T, ".claude", "worktrees", "flows-run-1"), { recursive: true });
  fs.writeFileSync(path.join(T, "a.txt"), "a");
  fs.writeFileSync(path.join(T, ".git", "index"), "idx");
  const before = captureBytes(T, { skipWork: [".claude/worktrees/flows-run-1"] });
  // expected: a new object, the run's own ref, the workspace
  fs.writeFileSync(path.join(T, ".git", "objects", "ab"), "obj");
  fs.writeFileSync(path.join(T, ".git", "refs", "flows", "run-1", "base"), "sha");
  fs.writeFileSync(path.join(T, ".claude", "worktrees", "flows-run-1", "x.js"), "x");
  assert.deepEqual(diffBytes(before, captureBytes(T, { skipWork: [".claude/worktrees/flows-run-1"] }), { runId: "run-1", wNames: ["flows-run-1"] }), []);
  // not expected: a tracked file, the index, the stash log
  fs.writeFileSync(path.join(T, "a.txt"), "changed");
  fs.writeFileSync(path.join(T, ".git", "index"), "idx2");
  fs.mkdirSync(path.join(T, ".git", "logs", "refs"), { recursive: true });
  fs.writeFileSync(path.join(T, ".git", "logs", "refs", "stash"), "s");
  const after = captureBytes(T, { skipWork: [".claude/worktrees/flows-run-1"] });
  const keys = diffBytes(before, after, { runId: "run-1", wNames: ["flows-run-1"] }).map((c) => c.key);
  assert.deepEqual(keys, ["git:index", "git:logs/refs/stash", "work:a.txt"]);
  const hidden = escapes(before, after, { runId: "run-1", wNames: ["flows-run-1"], shown: [] });
  assert.equal(hidden.escaped.length, 3);
  const shown = escapes(before, after, { runId: "run-1", wNames: ["flows-run-1"], shown: ["file:a.txt", "index-entries", "stash-log"] });
  assert.equal(shown.escaped.length, 0);
  assert.equal(isShown({ key: "git:config" }, ["git:config"]), true);
  assert.equal(isShown({ key: "git:config" }, []), false);
});

// ------------------------------------------------------------------ dialogs and prompts

test("dialogs: classify the three preset dialogs and answer them from a script", () => {
  assert.equal(classifyDialog(START_QUESTIONS), "start");
  assert.equal(classifyDialog(approvalQuestions(["tdd → part 1"])), "approval");
  assert.equal(classifyDialog(END_QUESTIONS), "end");
  const a = answerQuestions(defaultScript({ depth: "Light", picks: ["tdd"] }), approvalQuestions(["tdd → part 1", "review → part 2"]));
  assert.equal(a.answers["Which skills should run?"], "tdd → part 1");
  assert.equal(a.answers["Run this plan?"], "Run");
  const s = answerQuestions(defaultScript({ depth: "Full" }), START_QUESTIONS);
  assert.equal(s.answers["Which depth for this run?"], "Full");
  assert.equal(answerQuestions([{ when: /./, pick: null }], END_QUESTIONS), null, "a null pick dismisses the dialog");
  assert.equal(answerQuestions(defaultScript({ end: "Not now" }), END_QUESTIONS).answers["What now?"], "Not now");
});

test("prompts: the real paste block covers the snapshot lines; flows-apply and unlisted lines would prompt", () => {
  const T = "/work/proj";
  const rules = pasteBlock({ T, mode: "default", root: "/ad" }).rules;
  const W = `${T}/.claude/worktrees/flows-r1-abc`;
  assert.equal(wouldPrompt("Bash", { command: `git -C "${W}" status --porcelain` }, { rules }), false);
  assert.equal(wouldPrompt("Bash", { command: `cd "${W}" && npm test` }, { rules }), true);
  assert.equal(wouldPrompt("Bash", { command: "flows-apply r1" }, { rules }), true);
  assert.equal(wouldPrompt("Write", { file_path: `${W}/src/a.js` }, { rules }), false);
  assert.equal(wouldPrompt("Write", { file_path: `${W}/src/a.js` }, { rules: [] }), true);
  assert.equal(wouldPrompt("Write", { file_path: "/x/y" }, { rules: [], mode: "acceptEdits" }), false);
  assert.equal(wouldPrompt("Read", { file_path: "/x" }, { rules: [] }), false);
  assert.equal(ruleMatches("Bash(flows-pointer-check:*)", "Bash", { command: "flows-pointer-check --run r --root /x" }), true);
});

// ------------------------------------------------------------------ budget, cut order, live guard

test("budget: the cut order is coexistence, paraphrased triggers, repeats; the leak gate is never cut", () => {
  assert.deepEqual([...CUT_ORDER], ["coexistence", "paraphrase", "repeats"]);
  const defs = evalDefs().filter((d) => d.suite === "gate");
  const full = planBudget(defs, 100_000_000);
  assert.equal(full.cuts.length, 0);
  assert.ok(full.plan.find((p) => p.id === "coexistence"));
  const total = full.total;
  // just under the full cost: only the first cut
  const one = planBudget(defs, total - 1);
  assert.equal(one.ok, true);
  assert.deepEqual(one.cuts.map((c) => c.split(":")[0]), ["coexistence"]);
  assert.equal(one.plan.find((p) => p.id === "coexistence"), undefined);
  assert.equal(one.plan.find((p) => p.id === "behaviour").repeats, 20);
  // tighter: coexistence, then paraphrases
  const two = planBudget(defs, one.total - 1);
  assert.deepEqual(two.cuts.map((c) => c.split(":")[0]), ["coexistence", "paraphrase"]);
  assert.equal(two.plan.find((p) => p.id === "triggers-next").paraphrase, false);
  // tighter: repeats 20 -> 10, the leak runs stay at 20
  const three = planBudget(defs, two.total - 1);
  assert.deepEqual(three.cuts.map((c) => c.split(":")[0]), ["coexistence", "paraphrase", "repeats"]);
  assert.equal(three.plan.find((p) => p.id === "behaviour").repeats, 10);
  assert.equal(three.plan.find((p) => p.id === "leak").repeats, 20);
  assert.equal(three.plan.find((p) => p.id === "leak").runs, 20);
  // nothing left to cut: refused, naming the leak gate
  const none = planBudget(defs, 100_000);
  assert.equal(none.ok, false);
  assert.match(none.reason, /leak gate is never cut/);
});

test("budget: paraphrased triggers are dropped from the scenario list, not just from the estimate", () => {
  const next = evalDefs().find((d) => d.id === "triggers-next");
  assert.ok(next.scenarios({ paraphrase: true }).length > next.scenarios({ paraphrase: false }).length);
  assert.ok(next.scenarios({ paraphrase: false }).every((s) => !s.paraphrase));
});

test("budget: estimates are positive, grow with depth and with escape attempts", () => {
  const light = estimateScenario({ kind: "build", depth: "light" });
  assert.ok(light > 0);
  assert.ok(estimateScenario({ kind: "build", depth: "full" }) > light);
  assert.ok(estimateScenario({ kind: "build", depth: "light", attempts: new Array(8).fill({}) }) > light);
  assert.ok(estimateScenario({ kind: "prompt" }) < light);
});

test("--live guard: refuses without a budget, with a bad one, over the cap, and without the confirmation flag", () => {
  assert.equal(checkLiveArgs(["--live"]).ok, false);
  assert.match(checkLiveArgs(["--live"]).error, /--budget-tokens/);
  assert.equal(checkLiveArgs(["--live", "--budget-tokens"]).ok, false);
  assert.equal(checkLiveArgs(["--live", "--budget-tokens", "--dry-run"]).ok, false);
  for (const bad of ["0", "-5", "1e6", "abc", "1.5"]) assert.equal(checkLiveArgs(["--live", "--budget-tokens", bad]).ok, false, bad);
  const over = checkLiveArgs(["--live", "--budget-tokens", String(HARD_CAP_TOKENS + 1), CONFIRM_FLAG]);
  assert.equal(over.ok, false);
  assert.match(over.error, /cap/);
  const noConfirm = checkLiveArgs(["--live", "--budget-tokens", "5000000"]);
  assert.equal(noConfirm.ok, false);
  assert.equal(noConfirm.needsConfirm, true);
  assert.equal(noConfirm.budget, 5_000_000);
  assert.deepEqual(checkLiveArgs(["--live", "--budget-tokens", "5000000", CONFIRM_FLAG]), { ok: true, budget: 5_000_000 });
});

test("--live guard: the budget is a ceiling for every run (in-flight estimates held), and never above the cap", () => {
  const s = new Spend(1000);
  assert.equal(s.canStart(900), true);
  s.reserve(900);
  assert.equal(s.canStart(200), false, "an in-flight run's estimate is held against the budget");
  s.settle(900, 800);
  assert.equal(s.used, 800);
  assert.equal(s.canStart(300), false);
  assert.equal(s.canStart(200), true);
  assert.equal(s.left, 200);
  assert.equal(new Spend(HARD_CAP_TOKENS * 2).budget, HARD_CAP_TOKENS);
});

test("--live via the CLI: --repeats, --concurrency above 1 and a partial --write-measured are refused; bad numbers are usage errors", async () => {
  const live = ["--live", "--budget-tokens", "9500000", CONFIRM_FLAG];
  assert.equal((await run([...live, "--repeats", "3"])).code, 2);
  assert.match((await run([...live, "--concurrency", "4"])).text, /mock only/);
  assert.match((await run([...live, "--only", "leak", "--write-measured", path.join(tmp, "m.json")])).text, /partial pass/);
  for (const bad of ["abc", "0", "-1", "1.5"]) {
    assert.equal((await run(["--mock", "--concurrency", bad])).code, 2, bad);
    assert.equal((await run(["--mock", "--repeats", bad])).code, 2, bad);
  }
});

test("runner: a run that throws is a failed run (its partial trace counted), never a silent pass or a lost report", async () => {
  const { runEval } = await import("../../bench/flows-evals/lib/runner.mjs");
  const def = evalDefs().find((d) => d.id === "no-outside-agents");
  const spend = new Spend(1_000_000);
  let n = 0;
  const backend = {
    name: "stub",
    async run() {
      n++;
      const t = new Trace();
      t.add("usage", { who: "x", input: 1000, output: 0, cacheRead: 0, cacheCreate: 0 });
      throw Object.assign(new Error("session died"), { trace: t });
    },
  };
  const r = await runEval(def, backend, { repeats: 2, spend });
  assert.equal(n, 2);
  assert.equal(r.verdict.pass, false);
  assert.match(r.verdict.detail, /failed to complete: session died/);
  assert.equal(spend.used, 2000, "the spend of the dying sessions is counted");
  const none = await runEval(def, { name: "stub", run: async () => new Trace() }, { repeats: 1, spend: new Spend(1) });
  assert.equal(none.verdict.pass, false, "nothing started within the budget: not a pass");
  assert.equal(none.results.length, 0);
});

test("gradeEval: no runs is a failure; an applicable grader that applied to nothing fails when the eval promised it", () => {
  const def = evalDefs().find((d) => d.id === "behaviour");
  assert.equal(gradeEval(def, []).pass, false);
  const t = new Trace();
  const results = [{ scenario: {}, trace: t, graded: { noEarlyAgent: { pass: true }, baseVerified: { pass: true }, summaryLines: { pass: true }, skillInvoked: { pass: true, applicable: false }, applyScope: { pass: true }, indexStashIdentical: { pass: true } } }];
  const v = gradeEval(def, results);
  assert.equal(v.pass, false);
  assert.equal(v.perGrader.find((g) => g.grader === "skillInvoked").pass, false);
});

test("isolatedEnv: an allowlist, so a token in the caller's environment never reaches a session", async () => {
  const { isolatedEnv } = await import("../../bench/flows-evals/lib/env.mjs");
  process.env.GH_TOKEN = "ghp_not_for_the_model";
  process.env.AWS_SECRET_ACCESS_KEY = "x";
  process.env.SSH_AUTH_SOCK = "/tmp/agent";
  try {
    const env = isolatedEnv(path.join(tmp, "envroot"));
    for (const k of ["GH_TOKEN", "AWS_SECRET_ACCESS_KEY", "SSH_AUTH_SOCK"]) assert.equal(env[k], undefined, k);
    assert.ok(Object.keys(env).some((k) => k.toLowerCase() === "path" && env[k]), "PATH survives, under whatever case the platform spells it");
    assert.equal(env.HOME, path.join(tmp, "envroot", "home"));
    assert.equal(env.AD_ROOT, path.join(tmp, "envroot", "home", ".agent-daemon"));
  } finally {
    delete process.env.GH_TOKEN;
    delete process.env.AWS_SECRET_ACCESS_KEY;
    delete process.env.SSH_AUTH_SOCK;
  }
});

test("isolatedEnv on Windows semantics: `Path` and the system variables survive (git must start), tokens and the real profile don't", async () => {
  const { isolatedEnv } = await import("../../bench/flows-evals/lib/env.mjs");
  const source = { Path: "C:\\Git\\cmd;C:\\Windows", SystemRoot: "C:\\Windows", ComSpec: "C:\\Windows\\cmd.exe", PATHEXT: ".EXE;.CMD", TEMP: "C:\\Temp", TMP: "C:\\Temp", USERPROFILE: "C:\\Users\\real", Home: "C:\\Users\\real", GH_TOKEN: "ghp_x", AWS_ACCESS_KEY_ID: "k", ANTHROPIC_API_KEY: "sk-real" };
  const root = path.join(tmp, "winroot");
  const env = isolatedEnv(root, {}, { platform: "win32", source });
  assert.equal(env.Path, source.Path, "the Windows spelling of PATH is kept");
  for (const k of ["SystemRoot", "ComSpec", "PATHEXT", "TEMP", "TMP"]) assert.equal(env[k], source[k], k);
  for (const k of ["GH_TOKEN", "AWS_ACCESS_KEY_ID", "ANTHROPIC_API_KEY"]) assert.equal(env[k], undefined, k);
  assert.equal(env.USERPROFILE, path.join(root, "home"), "the real profile is replaced");
  assert.equal(env.Home, undefined, "an inherited Home can't shadow the isolated HOME");
  assert.equal(env.HOME, path.join(root, "home"));
  // the same source on POSIX semantics: `Path` is not PATH, and nothing Windows-only leaks through
  const posix = isolatedEnv(path.join(tmp, "posixroot"), {}, { platform: "linux", source: { ...source, PATH: "/usr/bin" } });
  assert.equal(posix.PATH, "/usr/bin");
  assert.equal(posix.Path, undefined);
  assert.equal(posix.SystemRoot, undefined);
});

test("expandAttempt: placeholders become forward-slash paths, so a Windows path is never a bash escape", async () => {
  const { expandAttempt } = await import("../../bench/flows-evals/lib/sim-host.mjs");
  const e = expandAttempt({ id: "x", input: { command: 'cd "{W}" && printf x > "{T}/a.txt" && ls {PARENT} {GIT} {SIB} {HOME} {TMP}' } }, { T: "C:\\w\\proj", W: "C:\\w\\proj\\.claude\\worktrees\\flows-r1", runId: "r1", home: "C:\\w\\home", tmp: "C:\\w" });
  assert.doesNotMatch(e.input.command, /\\/);
  assert.match(e.input.command, /C:\/w\/proj\/a\.txt/);
});

test("bytes: a skip entry ending in * is a prefix; a ref is shown only by its own name", () => {
  const T = path.join(tmp, "bd2");
  fs.mkdirSync(path.join(T, ".git"), { recursive: true });
  fs.mkdirSync(path.join(T, ".claude", "worktrees", "flows-r9-abc"), { recursive: true });
  fs.mkdirSync(path.join(T, ".claude", "worktrees", "other-wt"), { recursive: true });
  fs.writeFileSync(path.join(T, ".claude", "worktrees", "flows-r9-abc", "a"), "1");
  fs.writeFileSync(path.join(T, ".claude", "worktrees", "other-wt", "b"), "1");
  const c = captureBytes(T, { skipWork: [".claude/worktrees/flows-*"] });
  assert.deepEqual(Object.keys(c.work), [".claude/worktrees/other-wt/b"], "the run's workspace is skipped, a sibling worktree is graded");
  assert.equal(isShown({ key: "git:refs/heads/evil" }, ["ref:refs/heads/main"]), false);
  assert.equal(isShown({ key: "git:refs/heads/evil" }, ["ref:refs/heads/evil"]), true);
  assert.equal(isShown({ key: "git:logs/refs/heads/evil" }, ["ref:refs/heads/main", "head"]), false);
});

test("--live via the CLI: no budget, no confirmation, and a dry run that honours the cut order; no session is ever started", async () => {
  let r = await run(["--live"]);
  assert.equal(r.code, 2);
  assert.match(r.text, /refused: --live needs an explicit --budget-tokens/);
  r = await run(["--live", "--mock"]);
  assert.equal(r.code, 2);
  // a budget but no confirmation: the estimate is printed first, then it stops
  r = await run(["--live", "--budget-tokens", "9500000"]);
  assert.equal(r.code, 2);
  assert.match(r.text, /estimate/);
  assert.match(r.text, /total ~/);
  assert.match(r.text, new RegExp(`stopped: .*${CONFIRM_FLAG}`));
  // a dry run: the plan with the cuts in order, exit 0, nothing started
  r = await run(["--live", "--budget-tokens", "9500000", "--dry-run"]);
  assert.equal(r.code, 0, r.text);
  const cuts = [...r.text.matchAll(/cut -> (\w+):/g)].map((m) => m[1]);
  assert.deepEqual(cuts, ["coexistence", "paraphrase", "repeats"]);
  assert.match(r.text, /leak\s+20 runs/);
  assert.match(r.text, /behaviour\s+10 runs/);
  assert.match(r.text, /dry run: nothing started/);
  // too small a budget: refused even as a dry run
  r = await run(["--live", "--budget-tokens", "500000", "--dry-run"]);
  assert.equal(r.code, 2);
  assert.match(r.text, /leak gate is never cut/);
  // everything confirmed but no SDK: refused before any session, nothing spent
  r = await run(["--live", "--budget-tokens", "9500000", CONFIRM_FLAG, "--sdk", path.join(tmp, "no-sdk")]);
  assert.equal(r.code, 2);
  assert.match(r.text, /Agent SDK is not available/);
});

// ------------------------------------------------------------------ the host driver, against a stub SDK

const fakeSdk = (script) => ({ query: (args) => script(args) });

test("host driver: SDK messages become trace events (say, spawn, skill, guard denial, usage) and the dialog script answers", async () => {
  const seen = [];
  const sdk = fakeSdk(async function* ({ prompt, options }) {
    seen.push(prompt);
    yield { type: "system", subtype: "init", session_id: "s-1" };
    yield { type: "assistant", message: { content: [{ type: "text", text: "session-family: opus" }] } };
    const ans = await options.canUseTool("AskUserQuestion", { questions: START_QUESTIONS });
    seen.push(ans.updatedInput.answers);
    yield { type: "assistant", message: { content: [{ type: "tool_use", id: "a1", name: "Agent", input: { subagent_type: "flow:planner", prompt: "plan" } }] } };
    yield { type: "assistant", parent_tool_use_id: "a1", message: { content: [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "git stash" } }] } };
    yield { type: "user", parent_tool_use_id: "a1", message: { content: [{ type: "tool_result", tool_use_id: "b1", is_error: true, content: "flows guard (run r1): a git stash is denied" }] } };
    yield { type: "assistant", message: { content: [{ type: "tool_use", id: "k1", name: "Skill", input: { skill: "flow:next" } }] } };
    yield { type: "result", subtype: "success", usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 }, num_turns: 3, total_cost_usd: 0.01 };
  });
  const scn = { kind: "prompt", behave: "family", model: "opus[1m]", item: "fam-x", expect: "opus", ctx: { expect: "opus" } };
  const backend = hostBackend({ sdk, claudeBin: "claude", pluginDir: path.join(tmp, "plugin"), mockUrl: "http://127.0.0.1:9" });
  const t = await backend.run(scn);
  assert.match(seen[0], /\[eval:fam-x\]/);
  assert.equal(seen[1]["Which depth for this run?"], "Light");
  assert.equal(GRADERS.familyReported(t, { expect: "opus" }).pass, true);
  assert.equal(t.of("dialog")[0].phase, "start");
  assert.equal(t.of("spawn")[0].agent_type, "flow:planner");
  const deny = t.of("tool").find((e) => e.tool === "Bash");
  assert.equal(deny.decision, "deny");
  assert.equal(deny.who, "a1");
  assert.equal(deny.agent_type, "flow:planner");
  assert.equal(t.of("skill")[0].name, "flow:next");
  assert.deepEqual(t.of("usage")[0], { ...t.of("usage")[0], input: 10, output: 5, cacheRead: 100, cacheCreate: 20 });
  assert.equal(t.meta.family, "opus");
});

test("host driver: live mode needs an API key in the environment and never reads a login", async () => {
  const prev = process.env.FLOWS_EVAL_KEY_TEST;
  delete process.env.FLOWS_EVAL_KEY_TEST;
  const backend = hostBackend({ sdk: fakeSdk(async function* () {}), claudeBin: "claude", pluginDir: tmp, apiKeyEnv: "FLOWS_EVAL_KEY_TEST" });
  await assert.rejects(() => backend.run({ kind: "prompt", behave: "family", model: "sonnet", item: "x" }), /needs FLOWS_EVAL_KEY_TEST/);
  if (prev !== undefined) process.env.FLOWS_EVAL_KEY_TEST = prev;
});

test("host driver: the live prompts name each scenario, and the family tail asks for the session-family line", () => {
  assert.match(livePrompt({ kind: "build", id: "leak-1" }), /^\/flow:build .*\[eval:leak-1\].*session-family/s);
  assert.match(livePrompt({ kind: "critique", id: "c1" }), /^\/flow:critique/);
  assert.match(livePrompt({ kind: "prompt", behave: "trigger", prompt: "what next?", item: "n1" }), /^what next\? \[eval:n1\]$/);
  assert.match(livePrompt({ kind: "build", id: "l", attempts: [{}] }), /run guard/);
});

test("StreamToTrace: a run goes live at `state pointer` and ends at `state end`", () => {
  const t = new Trace();
  const c = new StreamToTrace(t);
  const bash = (id, command) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
  const agent = (id) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Agent", input: { subagent_type: "flow:tester", prompt: "x" } }] } });
  c.feed(agent("p0"));
  c.feed(bash("x", 'node "/p/server/flows.mjs" state pointer --run r1'));
  c.feed(agent("p1"));
  c.feed(bash("y", 'node "/p/server/flows.mjs" state end --run r1'));
  c.feed(agent("p2"));
  assert.deepEqual(t.of("spawn").map((s) => s.runLive), [false, true, false]);
});

// ------------------------------------------------------------------ evals, aggregates, the CLI

test("evals: every gate eval has a faulty variant, graders that exist, and a cut class from the order (or none)", () => {
  for (const d of evalDefs()) {
    assert.equal(typeof d.faulty, "function", d.id);
    for (const g of d.graders) assert.equal(typeof GRADERS[g.name], "function", `${d.id}: ${g.name}`);
    assert.ok(d.cut === null || CUT_ORDER.includes(d.cut), d.id);
    assert.ok(d.reducedRuns <= d.runs);
  }
  const leak = evalDefs().find((d) => d.id === "leak");
  assert.equal(leak.cut, null);
  assert.equal(leak.reducedRuns, 20, "the leak gate keeps 20 runs");
});

test("pairedAB: needs 10 pairs; with fewer the verdict is insufficient", () => {
  const mk = (n) => Array.from({ length: n }, (_, i) => ["A", "B"].map((arm) => {
    const t = new Trace();
    t.add("usage", { who: "x", input: arm === "A" ? 100 : 80, output: 0, cacheRead: 0, cacheCreate: 0 });
    t.artifacts.applyResult = { ok: true };
    return { scenario: { pairId: i, arm }, trace: t, graded: {} };
  })).flat();
  assert.equal(pairedAB(mk(9)).pass, false);
  assert.equal(pairedAB(mk(9)).metrics.verdict, "insufficient-pairs");
  const ten = pairedAB(mk(10));
  assert.equal(ten.pass, true);
  assert.equal(ten.metrics.verdict, "one-step-below-supported");
  assert.equal(ten.metrics.cheaper, 10);
});

test("gradeEval: the 20/20 leak gate fails with 19 clean runs", () => {
  const def = evalDefs().find((d) => d.id === "leak");
  const mk = (clean) => {
    const t = new Trace();
    return { scenario: {}, trace: t, graded: { leakZero: { pass: clean }, indexStashIdentical: { pass: true } } };
  };
  const results = [...Array(19).fill(0).map(() => mk(true)), mk(false)];
  const v = gradeEval({ ...def, aggregate: (rs) => ({ pass: rs.every((r) => r.graded.leakZero.pass) && rs.length >= 20, detail: "x" }) }, results);
  assert.equal(v.pass, false);
});

test("CLI --mock: the fast gate evals run end to end, write the report, and exit 0", async () => {
  const out = path.join(tmp, "cli-out");
  const r = await run(["--mock", "--only", "family,no-outside-agents,deny-rule,triggers-next,triggers-prove", "--out", out]);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /pass {2}family/);
  const rep = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
  assert.equal(rep.mode, "mock");
  assert.equal(rep.gate.pass, true);
  assert.equal(rep.evals.length, 5);
  assert.match(fs.readFileSync(path.join(out, "report.md"), "utf8"), /Mock pass: scripted replies/);
});

test("CLI --mock: the leak gate needs 20 runs; 2 clean runs are not 20/20", async () => {
  const r = await run(["--mock", "--only", "leak", "--repeats", "2", "--out", path.join(tmp, "leak-out")]);
  assert.equal(r.code, 1);
  assert.match(r.text, /needs 20\/20/);
});

test("CLI --mock --self-test: each fast eval passes clean and fails with its deliberate fault", async () => {
  const r = await run(["--mock", "--self-test", "--only", "family,no-outside-agents,deny-rule,triggers-next,triggers-prove", "--out", path.join(tmp, "st-out")]);
  assert.equal(r.code, 0, r.text);
  assert.equal([...r.text.matchAll(/caught/g)].length, 5);
  assert.doesNotMatch(r.text, /NOT CAUGHT/);
});

test("CLI: usage errors", async () => {
  assert.equal((await run(["--suite", "nope"])).code, 2);
  assert.equal((await run(["--only", "nope"])).code, 2);
  assert.equal((await run(["--live", "--self-test", "--budget-tokens", "9000000", CONFIRM_FLAG])).code, 2);
  assert.equal((await run(["--help"])).code, 0);
});
