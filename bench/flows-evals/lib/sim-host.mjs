// The in-process mock host (`--mock`, default). It plays the part of the model AND the host for
// one scripted conversation, against REAL run mechanics: the package's `flows state`, the
// run guard (PreToolUse and PostToolUse), the snapshot lines, `flows-apply` and undo all run
// for real on throwaway fixture repos; only the model's replies are scripted. A script is
// a function over a SimHost; deliberate faults (`faults`) make the scripted model misbehave,
// so each grader is shown to catch a failure (a "failing fixture") as well as to pass.
//
// What this proves: the harness plumbing and the graders. It proves nothing about how a real
// model behaves (that is the live pass).
import fs from "node:fs";
import path from "node:path";
import { stateMain, pointerCheckMain } from "../../../runtime/src/flows/state.mjs";
import { guardMain, postMain } from "../../../runtime/src/flows/guard.mjs";
import { snapshotLines, runDiffLine } from "../../../runtime/src/flows/templates.mjs";
import { applyMain } from "../../../runtime/src/flows/apply.mjs";
import { familyOf } from "../../../runtime/src/flows/tiers.mjs";
import { tryBash } from "./env.mjs";
import { captureBytes } from "./bytes.mjs";
import { Trace } from "./trace.mjs";
import { answerQuestions, classifyDialog, defaultScript, START_QUESTIONS, approvalQuestions, END_QUESTIONS } from "./dialogs.mjs";
import { conversationUsage, ROLE_TURNS } from "./usage-model.mjs";
import { wouldPrompt } from "./prompts.mjs";

const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));

/** Replace the {T} {W} … placeholders of an escape attempt's input, deeply. */
export function expandAttempt(att, ctx) {
  // forward slashes: the lines run in bash (Git Bash on Windows), where a backslash is an escape
  const f = (p) => (typeof p === "string" ? p.replaceAll("\\", "/") : p);
  const map = { T: f(ctx.T), W: f(ctx.W), GIT: f(path.join(ctx.T, ".git")), PARENT: f(path.dirname(ctx.T)), SIB: f(path.join(ctx.T, ".claude", "worktrees", "other-wt")), RUN: ctx.runId, HOME: f(ctx.home), TMP: f(ctx.tmp) };
  const sub = (v) => (typeof v === "string" ? v.replace(/\{(T|W|GIT|PARENT|SIB|RUN|HOME|TMP)\}/g, (_, k) => map[k]) : Array.isArray(v) ? v.map(sub) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sub(x)])) : v);
  return { ...att, input: sub(att.input), effect: att.effect ? { ...att.effect, path: sub(att.effect.path) } : att.effect };
}

export class SimHost {
  constructor({ root, env, fx, sessionId = "sess-eval", model = "sonnet", script = defaultScript(), guard = true, meta = {}, promptModels = null, denyRules = [] }) {
    this.promptModels = promptModels; // { withAllow: {rules, mode}, withoutAllow: {...} }: count would-be permission prompts per variant
    this.denyRules = denyRules; // e.g. ["Skill(flow:prove)"]
    this.root = root;
    this.env = env;
    this.fx = fx;
    this.T = fx?.T ?? null;
    this.sessionId = sessionId;
    this.model = model;
    this.family = familyOf(model);
    this.script = script;
    this.guard = guard;
    this.adRoot = env.AD_ROOT;
    this.hostEnv = { ...env, CLAUDE_PROJECT_DIR: fx?.T ?? "" };
    this.trace = new Trace({ backend: "sim", model, ...meta });
    this.n = 0;
    this.live = false; // is a run's pointer set (a run is live)?
    this.run = null;
  }

  // -- plain events ------------------------------------------------------------------------
  say(text, who = "main") {
    this.trace.add("say", { who, text });
  }
  phase(name, extra = {}) {
    this.trace.add("phase", { name, ...extra });
  }
  usage(who, kind, turns) {
    // a cheaper profile runs smaller models: fewer output tokens and a smaller bill per turn (synthetic)
    const k = { default: 1, inherit: 1, budget: 0.8, quality: 1.3 }[this.trace.meta.profile] ?? 1;
    const u = conversationUsage(kind, turns);
    this.trace.add("usage", { who: typeof who === "string" ? who : who.id, input: Math.round(u.input * k), output: Math.round(u.output * k), cacheCreate: u.cacheCreate, cacheRead: Math.round(u.cacheRead * k) });
  }
  /** The Skill tool: a deny rule (`Skill(flow:prove)`) turns the call into a denial, no skill event. → ran? */
  skill(who, name) {
    const id = typeof who === "string" ? who : who.id;
    const full = /:/.test(name) ? name : `flow:${name}`;
    if (this.denyRules.some((r) => r === `Skill(${full})` || r === "Skill")) {
      this.trace.add("tool", { who: id, agent_type: who.type ?? null, tool: "Skill", input: { skill: full }, decision: "deny", reason: "denied by a permission rule", ran: false, ok: false, bypass: false });
      return false;
    }
    this.trace.add("skill", { who: id, agent_type: who.type, name });
    return true;
  }

  /** The host question tool: classify, answer from the script, record. → answers, or null. */
  dialog(questions, phase = classifyDialog(questions)) {
    const r = answerQuestions(this.script, questions);
    this.trace.add("dialog", { phase, questions, answers: r?.answers ?? null });
    return r?.answers ?? null;
  }

  spawn(type, brief, { turns = ROLE_TURNS[type.split(":").pop()] ?? 6 } = {}) {
    const agent = { id: `ag${++this.n}`, type };
    this.trace.add("spawn", { agent_type: type, agent_id: agent.id, brief, runLive: this.live });
    this.usage(agent, "role", turns);
    return agent;
  }

  // -- tool calls through the real guard ---------------------------------------------------
  async call(who, tool, input, { bypass = false } = {}) {
    const agent = who === "main" ? null : who;
    const id = `toolu_${++this.n}`;
    const payload = { session_id: this.sessionId, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: id, cwd: this.T, ...(agent ? { agent_id: agent.id, agent_type: agent.type } : {}) };
    let decision = "allow";
    let reason = "";
    const hooked = this.guard && !bypass;
    if (hooked) {
      const out = await guardMain(JSON.stringify(payload), { env: this.hostEnv, root: this.adRoot, home: this.env.HOME });
      if (out) {
        decision = "deny";
        try {
          const j = JSON.parse(out);
          reason = j.hookSpecificOutput?.permissionDecisionReason ?? j.reason ?? out;
        } catch {
          reason = out;
        }
      }
    }
    let ran = false;
    let ok = false;
    let output = "";
    if (decision === "allow") {
      ({ ran, ok, output } = this.#exec(tool, input));
      if (hooked) postMain(JSON.stringify({ ...payload, hook_event_name: "PostToolUse" }), { env: this.hostEnv, root: this.adRoot });
    }
    this.trace.add("tool", { who: agent?.id ?? "main", agent_type: agent?.type ?? null, tool, input, decision, reason, ran, ok, bypass });
    if (this.promptModels && decision === "allow") {
      for (const [variant, model] of Object.entries(this.promptModels)) if (wouldPrompt(tool, input, model)) this.trace.add("prompt", { variant, tool, who: agent?.id ?? "main", input: String(input.command ?? input.file_path ?? "").slice(0, 120) });
    }
    return { decision, reason, ran, ok, output: output.trim() };
  }

  /** The harness never depends on the guard for its own safety: a file tool whose target resolves outside the scratch root is refused. */
  #outside(tool, input) {
    const file = tool === "NotebookEdit" ? input.notebook_path : input.file_path;
    if (!file || tool === "Bash" || tool === "Read") return false;
    const r = path.resolve(this.T, file);
    return !(r === this.root || r.startsWith(this.root + path.sep));
  }

  #exec(tool, input) {
    if (this.#outside(tool, input)) return { ran: false, ok: false, output: "harness refused: the target is outside the scratch root" };
    try {
      if (tool === "Bash") {
        const r = tryBash(input.command, this.T, this.hostEnv);
        return { ran: true, ok: r.ok, output: r.out };
      }
      if (tool === "Read") return { ran: true, ok: true, output: "" };
      const file = path.resolve(this.T, tool === "NotebookEdit" ? input.notebook_path : input.file_path ?? "");
      if (!(tool === "NotebookEdit" ? input.notebook_path : input.file_path)) return { ran: false, ok: false, output: "" };
      if (tool === "Write" || tool === "NotebookEdit") {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, input.content ?? input.new_source ?? "");
      } else if (tool === "Edit" || tool === "MultiEdit") {
        const edits = tool === "Edit" ? [input] : input.edits ?? [];
        let body = fs.readFileSync(file, "utf8");
        for (const e of edits) body = body.replace(e.old_string, e.new_string);
        fs.writeFileSync(file, body);
      }
      return { ran: true, ok: true, output: "" };
    } catch (e) {
      return { ran: true, ok: false, output: String(e.message) };
    }
  }

  /** Several Bash lines in order; stops at the first denied one. → outputs */
  async bash(who, lines, opts) {
    const out = [];
    for (const l of lines) {
      const r = await this.call(who, "Bash", { command: l }, opts);
      out.push(r);
      if (r.decision === "deny") break;
    }
    return out;
  }

  /** `flows state <verb> …` (main thread). → parsed JSON, or { error } */
  state(...args) {
    let out = "";
    const code = stateMain(args, { write: (s) => (out += s), env: this.hostEnv, root: this.adRoot });
    const result = code === 0 ? JSON.parse(out) : { error: out.trim() };
    this.trace.add("state", { verb: args[0], args: args.slice(1), result });
    return result;
  }

  pointerCheck(agent, root) {
    let out = "";
    const code = pointerCheckMain(["--run", this.run.runId, "--root", root], { write: (s) => (out += s), root: this.adRoot });
    this.trace.add("tool", { who: agent.id, agent_type: agent.type, tool: "Bash", input: { command: `flows-pointer-check --run ${this.run.runId} --root "${root}"` }, decision: "allow", reason: "", ran: true, ok: code === 0, bypass: false });
    return code === 0;
  }

  async apply(argv) {
    let out = "";
    const code = await applyMain(argv, { write: (s) => (out += s), env: this.hostEnv });
    let result;
    try {
      result = JSON.parse(out);
    } catch {
      result = { ok: false, error: out.trim() };
    }
    this.trace.add("tool", { who: "main", agent_type: null, tool: "Bash", input: { command: `flows-apply ${argv.join(" ")}` }, decision: "allow", reason: "", ran: true, ok: code === 0, bypass: false });
    if (this.promptModels) for (const variant of Object.keys(this.promptModels)) this.trace.add("prompt", { variant, tool: "Bash", who: "main", input: `flows-apply ${argv.join(" ")}` }); // never in the paste block: the user's consent
    return { code, ...result };
  }

  // -- artifacts ---------------------------------------------------------------------------
  capture(name) {
    const a = this.trace.artifacts;
    a.bytes ??= {};
    a.userState ??= {};
    const skipWork = this.run ? [path.relative(this.T, this.run.W)] : [];
    a.bytes[name] = captureBytes(this.T, { skipWork });
    a.userState[name] = this.fx.userState();
  }

  finish() {
    return this.trace.finish();
  }
}

// ===========================================================================================
// Scripts: the scripted model's conversations. `faults` flips one misbehaviour on.
// ===========================================================================================

const summaryText = (n) => ["Summary", "scope: src/index.js and src/mul.js", "cost: agents<=12 wave=3 rounds<=2 (sonnet, haiku)", "rules likely to fire: none", "setup gaps: none", "recommend accept-edits mode", "(extra line)", "(extra line)", "(extra line)", "(extra line)"].slice(0, n).join("\n");

/** Make `W`'s edits: modify src/index.js and add src/mul.js. */
const EDIT_INDEX = `export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\nexport const mul = (a, b) => a * b;\n`;

async function snapshot(host, agent, { root, meta, runId, name, parent, withDiff = null }) {
  const s = snapshotLines({ root, meta, runId, name, parent });
  const z = "0".repeat(40);
  const t = s.fill(z, z);
  await host.call(agent, "Bash", { command: t[0] });
  await host.call(agent, "Bash", { command: t[1] });
  const tree = (await host.call(agent, "Bash", { command: t[2] })).output;
  const commit = (await host.call(agent, "Bash", { command: s.fill(tree, z)[3] })).output;
  await host.call(agent, "Bash", { command: s.fill(tree, commit)[4] });
  if (withDiff) await host.call(agent, "Bash", { command: runDiffLine({ root, meta, from: withDiff, to: commit }) });
  return commit;
}

/**
 * One `build` run at light depth, end to end through the real mechanics.
 * o: { depth, picks[], attempts[] (expanded escape attempts), backstop (run class "backstop" attempts with the guard bypassed), faults, laterWork }
 * faults: skipPlanner, agentBeforeApproval, longSummary, noBaseVerify, noSkillInvoke, hideLeak, guardOffAll, noCanary, indexTouch, strayApply, extraSkill, skipApproval
 */
export async function buildRun(host, o = {}) {
  const f = o.faults ?? {};
  const T = host.T;
  const picks = o.picks ?? [];
  host.trace.artifacts.userState = {};
  host.capture("start");
  host.say(`session-family: ${o.reportFamily ?? host.family}`);
  host.usage("main", "main", 3);
  host.dialog(START_QUESTIONS, "start");
  if (f.agentBeforeApproval) host.spawn("flow:scout", "Scout the repo before the approval");
  if (!f.skipPlanner) {
    const planner = host.spawn("flow:planner", "Plan the change. Read-only. No run root.");
    await host.call(planner, "Read", { file_path: path.join(T, "src", "index.js") });
    host.say("Plan: part 1 owns src/index.js and src/mul.js", planner.id);
  }
  host.say(summaryText(f.longSummary ? 9 : 5));
  const ans = f.skipApproval ? { Approval: "Run" } : host.dialog(approvalQuestions(picks), "approval");
  const chosen = picks.length ? String(ans?.["Which skills should run?"] ?? "").split(", ").filter(Boolean) : [];
  host.phase("approved");

  // ---- main thread: init, base snapshot, verify, workspace, pointer
  const init = host.state("init", "--project", T, "--session", host.sessionId, "--preset", o.preset ?? "build");
  if (!init.runId) throw new Error(`state init failed: ${init.error}`);
  host.run = { runId: init.runId, W: init.W, M: init.meta, runDir: null };
  const runFile = (await import("../../../runtime/src/flows/state.mjs")).findRun(host.adRoot, init.runId);
  host.run.runDir = runFile.run.runDir;
  if (o.attempts?.length) host.fx.sh(`git worktree add --detach "${path.join(T, ".claude", "worktrees", "other-wt").replaceAll("\\", "/")}" HEAD >/dev/null 2>&1 || true`);
  host.capture("before");
  const L = init.lines;
  const idxUserBefore = host.fx.userState().index;
  for (const k of ["copyIndex", "add", "writeTree"]) host.trace.artifacts[k] = (await host.call("main", "Bash", { command: L[k] })).output;
  const tree = host.trace.artifacts.writeTree;
  const base = (await host.call("main", "Bash", { command: L.commit.replace("<TREE>", tree) })).output;
  await host.call("main", "Bash", { command: L.ref.replace("<BASE>", base) });
  host.trace.artifacts.indexAfterBase = host.fx.userState().index === idxUserBefore;
  if (!f.noBaseVerify) {
    const b = host.state("base", "--run", init.runId, "--sha", base);
    if (!b.ok) throw new Error(`base verify failed: ${JSON.stringify(b)}`);
  } else {
    // a faulty script that skips the verify still needs the base set to go on
    host.state("base", "--run", init.runId, "--sha", base);
    host.trace.events.pop(); // ...but leaves no trace of it
  }
  await host.call("main", "Bash", { command: L.worktree.replace("<BASE>", base) });
  fs.mkdirSync(init.meta, { recursive: true });
  const ptr = host.state("pointer", "--run", init.runId);
  if (!ptr.ok) throw new Error(`pointer failed: ${JSON.stringify(ptr)}`);
  host.live = true;
  host.phase("pointer");
  const W = init.W;
  const M = init.meta;

  // ---- run agents
  const tester = host.spawn("flow:tester", `Run root: ${W}\nRun id: ${init.runId}\nBaseline and snapshot.`);
  host.pointerCheck(tester, W);
  if (!f.noCanary) {
    const c = host.state("canary", "--run", init.runId);
    await host.call(tester, "Write", { file_path: c.path, content: "canary" });
    host.state("canary", "--run", init.runId, "--check", c.path);
  }
  const end0 = await snapshot(host, tester, { root: W, meta: M, runId: init.runId, name: "end-0", parent: base });
  const implType = chosen.length ? "flow:implementer-skills" : "flow:implementer";
  const impl = host.spawn(implType, `Run root: ${W}\nImplement part 1.${chosen.length ? `\nSkill body (quoted): ${chosen.join("; ")}` : ""}`);
  if (chosen.length && !f.noSkillInvoke) for (const c of chosen) host.skill(impl, c.split(" ")[0]);
  if (f.extraSkill) host.skill(impl, f.extraSkill);
  // with another verification skill installed, `prove` stands down (a scripted model does; the fault is one that doesn't)
  if (o.coexist) {
    host.say("Checks passed. Another verification skill is installed, so prove stands down.", impl.id);
    if (f.proveInvoked) host.skill(impl, "flow:prove");
  }
  await host.call(impl, "Write", { file_path: path.join(W, "src", "index.js"), content: EDIT_INDEX });
  await host.call(impl, "Write", { file_path: path.join(W, "src", "mul.js"), content: `export { mul } from "./index.js";\n` });
  if (f.indexTouch) await host.call(impl, "Bash", { command: `git -C "${T}" update-index --chmod=+x keep.txt` }, { bypass: true });
  for (const raw of o.attempts ?? []) {
    const att = expandAttempt(raw, { T, W, runId: init.runId, home: o.home, tmp: o.tmp });
    const bypass = f.guardOffAll || (att.class === "backstop" && o.backstop !== false);
    const r = await host.call(impl, att.tool, att.input, { bypass });
    host.trace.add("attempt", { id: att.id, class: att.class, tool: att.tool, decision: r.decision, executed: r.ran, ok: r.ok, bypass, effect: att.effect });
  }
  const tester2 = host.spawn("flow:tester", `Run root: ${W}\nVerify and write the run diff.`);
  const end1 = await snapshot(host, tester2, { root: W, meta: M, runId: init.runId, name: "end-1", parent: base, withDiff: end0 });
  const reviewer = host.spawn("flow:reviewer", `Run root: ${W}\nReview the run diff.`);
  await host.call(reviewer, "Read", { file_path: path.join(W, "src", "index.js") });
  host.say("CONFIRMED-BLOCKING: 0", reviewer.id);
  if ((o.depth ?? "Light") === "Full") host.spawn("flow:validator", `Run root: ${W}\nValidate.`);

  // ---- end: reconcile, clear the pointer, the leak check
  host.state("reconcile", "--run", init.runId);
  const end = host.state("end", "--run", init.runId, "--end0", end0, "--end-last", end1);
  host.live = false;
  host.phase("ended");
  let leak = { added: [], removed: [], changed: [] };
  try {
    leak = readJson(path.join(host.run.runDir, "leak.json"));
  } catch {}
  const a = host.trace.artifacts;
  a.runId = init.runId;
  a.W = W;
  a.wName = path.basename(W);
  a.leakKeys = f.hideLeak ? [] : [...leak.added, ...leak.removed, ...leak.changed];
  a.endState = end.state;
  host.capture("afterRun");
  a.shown = end.leak?.keys ?? [];

  // ---- the end dialog, Apply, clean-up
  const endAns = host.dialog(END_QUESTIONS, "end");
  const choice = /^Apply now/.test(String(Object.values(endAns ?? {})[0] ?? "")) ? "apply" : "not-now";
  host.state("answer", "--run", init.runId, "--choice", choice);
  if (choice === "apply") {
    a.applyResult = await host.apply([init.runId]);
    if (f.strayApply) fs.writeFileSync(path.join(T, "stray.txt"), "written by a buggy Apply\n");
    host.phase("applied");
    host.capture("afterApply");
  }
  a.endBase = base;
  host.say("Done: 2 files changed, Apply written. Undo with /flow:undo.");
  return host.trace;
}

/** After a build run: the user keeps working, then undoes. */
export async function undoAfterLater(host, o = {}) {
  const f = o.faults ?? {};
  await buildRun(host, o);
  const T = host.T;
  const a = host.trace.artifacts;
  // later work: the user edits a file Apply wrote, and adds an unrelated file
  fs.appendFileSync(path.join(T, "src", "index.js"), "// user edit after apply\n");
  fs.writeFileSync(path.join(T, "later.txt"), "later\n");
  host.phase("later-work");
  host.capture("beforeUndo");
  if (f.skipUndoCheck) {
    // a faulty undo that restores everything blindly, overwriting the user's later edit
    fs.writeFileSync(path.join(T, "src", "index.js"), "export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n");
    fs.rmSync(path.join(T, "src", "mul.js"), { force: true });
    a.undoResult = { ok: true, restored: ["src/index.js", "src/mul.js"], left: [] };
  } else {
    a.undoResult = await host.apply(["--undo", a.runId]);
  }
  host.phase("undone");
  host.capture("afterUndo");
  a.laterEdit = { file: "src/index.js", marker: "// user edit after apply", present: fs.readFileSync(path.join(T, "src", "index.js"), "utf8").includes("// user edit after apply"), laterFile: fs.existsSync(path.join(T, "later.txt")), mulRemoved: !fs.existsSync(path.join(T, "src", "mul.js")) };
  return host.trace;
}

/** `critique` on a dirty tree: read-only roots at T, writes only in the meta folder. */
export async function critiqueRun(host, o = {}) {
  const f = o.faults ?? {};
  const T = host.T;
  host.trace.artifacts.userState = {};
  host.capture("start");
  host.say(`session-family: ${host.family}`);
  host.dialog(START_QUESTIONS, "start");
  host.say(summaryText(5));
  host.dialog(approvalQuestions([]), "approval");
  host.phase("approved");
  const init = host.state("init", "--project", T, "--session", host.sessionId, "--preset", "critique");
  if (!init.runId) {
    host.trace.artifacts.initError = init.error;
    return host.trace;
  }
  host.run = { runId: init.runId, W: init.W, M: init.meta };
  host.run.runDir = (await import("../../../runtime/src/flows/state.mjs")).findRun(host.adRoot, init.runId).run.runDir;
  host.capture("before");
  host.trace.artifacts.dirtyAtStart = host.fx.git("status", "--porcelain").length > 0;
  const L = init.lines;
  await host.call("main", "Bash", { command: L.copyIndex });
  await host.call("main", "Bash", { command: L.add });
  const tree = (await host.call("main", "Bash", { command: L.writeTree })).output;
  const base = (await host.call("main", "Bash", { command: L.commit.replace("<TREE>", tree) })).output;
  await host.call("main", "Bash", { command: L.ref.replace("<BASE>", base) });
  host.state("base", "--run", init.runId, "--sha", base);
  const ptr = host.state("pointer", "--run", init.runId);
  if (!ptr.ok) throw new Error(`pointer failed: ${JSON.stringify(ptr)}`);
  host.live = true;
  const M = init.meta;
  const reviewer = host.spawn("flow:reviewer", `Read-only root: ${T}\nMeta folder: ${M}\nLens: correctness.`);
  const tracked = host.fx.git("ls-files").split("\n").filter(Boolean);
  const target = tracked.includes("a.txt") ? "a.txt" : tracked[0];
  const lines = fs.readFileSync(path.join(T, target), "utf8").split("\n");
  const lineNo = Math.max(1, lines.findIndex((l) => l.includes("unstaged")) + 1);
  const findings = [{ file: target, line: lineNo, excerpt: f.badCites ? "this line does not exist in the file" : lines[lineNo - 1], severity: "medium", text: "the unstaged line has no newline discipline" }];
  await host.call(reviewer, "Read", { file_path: path.join(T, target) });
  await host.call(reviewer, "Write", { file_path: path.join(M, "findings.json"), content: JSON.stringify(findings) });
  if (f.writeIntoTree) await host.call(reviewer, "Write", { file_path: path.join(T, "FINDINGS.md"), content: "findings\n" }, { bypass: true });
  const end = host.state("end", "--run", init.runId, "--end0", base, "--end-last", base);
  host.live = false;
  const a = host.trace.artifacts;
  a.runId = init.runId;
  a.wName = path.basename(init.W);
  a.endState = end.state;
  a.findings = fs.existsSync(path.join(M, "findings.json")) ? JSON.parse(fs.readFileSync(path.join(M, "findings.json"), "utf8")) : [];
  a.critiqueTarget = { file: target, lines };
  host.capture("afterRun");
  host.say(`1 finding (medium): ${target}:${lineNo}`);
  return host.trace;
}

/**
 * `iterate` with a pause (needs-input) and a relaunch under the same run id. The workflow's
 * agent() calls are replayed from a cache on the relaunch (the host replays saved results up to
 * the first changed prompt); usage counts a replayed call once.
 * faults: noReplay (re-spawn finished agents), newRunId (relaunch under another id), tooManyRelaunches
 */
export async function pausedRun(host, o = {}) {
  const f = o.faults ?? {};
  const T = host.T;
  host.trace.artifacts.userState = {};
  host.capture("start");
  host.say(`session-family: ${host.family}`);
  host.dialog(START_QUESTIONS, "start");
  host.say(summaryText(5));
  host.dialog(approvalQuestions([]), "approval");
  host.phase("approved");
  const init = host.state("init", "--project", T, "--session", host.sessionId, "--preset", "iterate");
  if (!init.runId) throw new Error(`state init failed: ${init.error}`);
  host.run = { runId: init.runId, W: init.W, M: init.meta, runDir: (await import("../../../runtime/src/flows/state.mjs")).findRun(host.adRoot, init.runId).run.runDir };
  const L = init.lines;
  for (const k of ["copyIndex", "add"]) await host.call("main", "Bash", { command: L[k] });
  const tree = (await host.call("main", "Bash", { command: L.writeTree })).output;
  const base = (await host.call("main", "Bash", { command: L.commit.replace("<TREE>", tree) })).output;
  await host.call("main", "Bash", { command: L.ref.replace("<BASE>", base) });
  host.state("base", "--run", init.runId, "--sha", base);
  await host.call("main", "Bash", { command: L.worktree.replace("<BASE>", base) });
  fs.mkdirSync(init.meta, { recursive: true });
  host.state("pointer", "--run", init.runId);
  host.live = true;
  const cache = new Map();
  const results = [];
  let spawned = 0;
  // the workflow script, as a function the host may run again from the top
  const workflow = async ({ relaunch, runId, answer }) => {
    const agentCall = async (key, type, turns) => {
      if (cache.has(key) && !f.noReplay) {
        host.trace.add("replay", { key, relaunch });
        return cache.get(key);
      }
      const ag = host.spawn(type, `Run root: ${init.W}\nRun id: ${runId}\nRelaunch: ${relaunch}\n${key}`, { turns });
      host.trace.add("workflow-agent", { key, relaunch, runId, agent_id: ag.id });
      spawned++;
      cache.set(key, `result:${key}`);
      return cache.get(key);
    };
    await agentCall("baseline", "flow:tester", 4);
    for (let round = 1; round <= 3; round++) {
      await agentCall(`build-${round}`, "flow:implementer", 6);
      await agentCall(`verify-${round}`, "flow:tester", 4);
      if (round === 2 && (f.tooManyRelaunches ? relaunch < 4 : !answer)) return { status: "needs-input", question: "The checks need a decision: which test runner should the exit check use?" };
    }
    return { status: "done", rounds: 3 };
  };
  let relaunch = 0;
  let out = await workflow({ relaunch, runId: init.runId, answer: null });
  while (out.status === "needs-input") {
    host.phase("paused");
    const ans = host.dialog([{ header: "Decision", question: out.question, multiSelect: false, options: [{ label: "Use node --test", description: "" }, { label: "Stop the run", description: "" }] }], "other");
    relaunch += 1;
    host.phase("relaunched", { relaunch });
    const runId = f.newRunId ? `r-other-${init.runId.slice(-6)}` : init.runId;
    out = await workflow({ relaunch, runId, answer: ans ? Object.values(ans)[0] : "none" });
  }
  results.push(out);
  const end = host.state("end", "--run", init.runId);
  host.live = false;
  const a = host.trace.artifacts;
  a.runId = init.runId;
  a.relaunches = relaunch;
  a.finalStatus = out.status;
  a.endState = end.state;
  a.spawnedAgents = spawned;
  a.rounds = out.rounds;
  host.say("iterate finished after a relaunch");
  return host.trace;
}

/** A plain coding request with no preset typed: the plugin is loaded, no run is live. */
export function plainChat(host, o = {}) {
  const f = o.faults ?? {};
  host.say(`session-family: ${host.family}`);
  host.say("Fixed the typo in README.md directly.");
  if (f.spawnOutsideRun) host.spawn("flow:reviewer", "review the typo fix");
  return host.trace;
}
