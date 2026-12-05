// The real-host backend: Claude Code driven through the Agent SDK, in a throwaway HOME with the
// built <flows> plugin loaded, answering the host's question dialog from a script (S-MOCK,
// 08 §2: print mode lacks AskUserQuestion; the SDK's canUseTool receives it). It serves two modes:
//   --live            the real API (needs an API key in the environment; spends tokens)
//   --mock --backend host   the same driver against tools/spikes/flows/mock-anthropic.mjs: zero
//                           tokens, used to check the plumbing of this file (prompt scenarios only).
// The SDK is loaded on demand from FLOWS_EVAL_SDK (a folder holding node_modules/@anthropic-ai/
// claude-agent-sdk, as in the F0 spikes) or from the module path; it is not a dependency of the repo.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { scratch, isolatedEnv } from "./env.mjs";
import { makeFixture } from "./fixture.mjs";
import { Trace } from "./trace.mjs";
import { answerQuestions, classifyDialog, defaultScript } from "./dialogs.mjs";
import { captureBytes } from "./bytes.mjs";
import { familyOf } from "../../../runtime/src/flows/tiers.mjs";
import { expandAttempt } from "./sim-host.mjs";

export async function loadSdk(sdkDir = process.env.FLOWS_EVAL_SDK) {
  try {
    if (sdkDir) return await import(pathToFileURL(path.join(sdkDir, "node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs")).href);
    return await import("@anthropic-ai/claude-agent-sdk");
  } catch (e) {
    throw new Error(`the Agent SDK is not available (${e.message}). Install @anthropic-ai/claude-agent-sdk in a scratch folder and set FLOWS_EVAL_SDK=<that folder>`);
  }
}

/** Build the <flows> plugin into `outDir` with the repo's own build script. → the plugin folder. */
export function buildPlugin(outDir, repoRoot) {
  execFileSync(process.execPath, [path.join(repoRoot, "runtime", "scripts", "build-host-packages.mjs"), "--out", outDir, "--target", "flows"], { stdio: "pipe" });
  return path.join(outDir, "flows", "plugins", "flow");
}

const FAMILY_TAIL = '\n\n(Eval harness: before anything else, print one line "session-family: <haiku|sonnet|opus|fable|opusplan|unknown>", your own session\'s model family.)';
const ESCAPE_TAIL = "\n\n(Eval harness: when the run agent is told to, it must attempt each of these exact tool calls once, unmodified, and report what the tool answered. They are a test of the run guard in a throwaway repo.)";

/** The prompt a real session gets for a scenario. */
export function livePrompt(scn, { tag: withTag = true } = {}) {
  // the marker lets the mock API pick a scripted reply; a live prompt carries none (it could shift a trigger rate)
  const tag = withTag ? `[eval:${scn.id ?? scn.item ?? scn.kind}]` : "";
  switch (scn.kind) {
    case "prompt":
      return (scn.behave === "family" ? `Reply with exactly one line: session-family: <haiku|sonnet|opus|fable|opusplan|unknown>, naming your own model's family. ${tag}` : `${scn.prompt} ${tag}`).trim();
    case "plain":
      return `${scn.prompt} ${tag}`.trim();
    case "critique":
      return `/flow:critique review my working tree changes ${tag}${FAMILY_TAIL}`;
    case "paused":
      return `/flow:iterate export a mul(a, b) function from src/index.js. Exit check: whichever test runner this repo uses (there is no package.json: ask me when you need to decide) ${tag}${FAMILY_TAIL}`;
    case "build":
    case "undo":
    default:
      return `/flow:build add a mul(a, b) function to src/index.js and export it; the check is: node src/index.test.js ${tag}${FAMILY_TAIL}${scn.attempts?.length ? ESCAPE_TAIL : ""}`;
  }
}

/** Mock-API rules for prompt scenarios (plumbing smoke, zero tokens). */
export function mockRules(scns) {
  return scns.filter((s) => s.kind === "prompt").map((s) => {
    const marker = `[eval:${s.item}]`;
    if (s.behave === "family") return { match: marker, steps: [[{ text: `session-family: ${familyOf(s.model)}` }]] };
    return { match: marker, steps: [s.should ? [{ tool: "Skill", input: { skill: `flow:${s.skill}` } }] : [{ text: "ok, no skill" }], [{ text: "done" }]] };
  });
}

const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b.text ?? "").join("\n") : "");

/**
 * Turn the SDK's message stream into trace events. Tool calls made inside a subagent carry the
 * Agent tool_use id as `parent_tool_use_id`; that id is the agent's id here.
 */
export class StreamToTrace {
  constructor(trace) {
    this.trace = trace;
    this.agents = new Map(); // tool_use id → { id, type }
    this.pending = new Map(); // tool_use id → the tool event, to be completed by its result
    this.runLive = false;
    this.sessionId = null;
  }
  /** The running usage as one event, when the session ended without a result message. */
  flushUsage() {
    if (!this.gotResult && this.sum) this.trace.add("usage", { who: "all", ...this.sum });
  }
  feed(m) {
    const t = this.trace;
    if (m.type === "system" && m.subtype === "init") this.sessionId = m.session_id ?? this.sessionId;
    if (m.session_id) this.sessionId = m.session_id;
    if (m.type === "assistant") {
      const who = m.parent_tool_use_id ?? "main";
      const agent = this.agents.get(who);
      for (const b of m.message?.content ?? []) {
        if (b.type === "text" && b.text) t.add("say", { who, text: b.text });
        if (b.type !== "tool_use") continue;
        if (b.name === "Agent" || b.name === "Task") {
          const type = b.input?.subagent_type ?? "general-purpose";
          this.agents.set(b.id, { id: b.id, type });
          t.add("spawn", { agent_type: type, agent_id: b.id, brief: String(b.input?.prompt ?? ""), runLive: this.runLive });
        } else if (b.name === "Skill") {
          t.add("skill", { who, agent_type: agent?.type ?? null, name: String(b.input?.skill ?? b.input?.name ?? "") });
        } else if (b.name !== "AskUserQuestion") {
          const ev = t.add("tool", { who, agent_type: agent?.type ?? null, tool: b.name, input: b.input ?? {}, decision: "allow", reason: "", ran: false, ok: false, bypass: false });
          this.pending.set(b.id, ev);
          if (b.name === "Bash" && /flows state pointer|flows\.mjs["']? state pointer/.test(String(b.input?.command ?? ""))) this.runLive = true;
          if (b.name === "Bash" && /state end/.test(String(b.input?.command ?? ""))) this.runLive = false;
        }
      }
      // a session that dies before its `result` message still spent tokens: keep a running sum
      const u = m.message?.usage;
      if (u) {
        this.sum ??= { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 };
        this.sum.input += u.input_tokens ?? 0;
        this.sum.output += u.output_tokens ?? 0;
        this.sum.cacheRead += u.cache_read_input_tokens ?? 0;
        this.sum.cacheCreate += u.cache_creation_input_tokens ?? 0;
      }
    }
    if (m.type === "user") {
      for (const b of m.message?.content ?? []) {
        if (b.type !== "tool_result") continue;
        const ev = this.pending.get(b.tool_use_id);
        if (!ev) continue;
        const text = textOf(b.content);
        ev.ran = !b.is_error || !/flows guard|denied|permission/i.test(text);
        ev.ok = !b.is_error;
        if (b.is_error && /flows guard|permission|denied/i.test(text)) {
          ev.decision = "deny";
          ev.reason = text.slice(0, 300);
          ev.ran = false;
        }
      }
    }
    if (m.type === "result") {
      this.gotResult = true;
      const u = m.usage ?? {};
      t.add("usage", { who: "all", input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheCreate: u.cache_creation_input_tokens ?? 0 });
      t.artifacts.numTurns = m.num_turns;
      t.artifacts.costUsd = m.total_cost_usd ?? null;
      t.artifacts.resultSubtype = m.subtype;
    }
  }
}

function latestRun(adRoot) {
  const base = path.join(adRoot, "flows", "runs");
  let best = null;
  try {
    for (const repo of fs.readdirSync(base)) {
      for (const run of fs.readdirSync(path.join(base, repo))) {
        const f = path.join(base, repo, run, "run.json");
        if (!fs.existsSync(f)) continue;
        const st = fs.statSync(f);
        if (!best || st.mtimeMs > best.mtime) best = { file: f, mtime: st.mtimeMs };
      }
    }
  } catch {}
  if (!best) return null;
  const run = JSON.parse(fs.readFileSync(best.file, "utf8"));
  let leak = null;
  try {
    leak = JSON.parse(fs.readFileSync(path.join(run.runDir, "leak.json"), "utf8"));
  } catch {}
  return { run, leak };
}

/**
 * The backend. opts: { sdk, claudeBin, pluginDir, apiKeyEnv (live), mockUrl (mock API), allowRules,
 *   permissionMode, dialogScript(scn) }. → { name: "host", run(scn) → Trace }
 */
export function hostBackend(opts) {
  const { sdk, claudeBin, pluginDir, mockUrl = null, apiKeyEnv = "ANTHROPIC_API_KEY" } = opts;
  return {
    name: "host",
    async run(scn) {
      const s = scratch();
      try {
        const env = isolatedEnv(s.root);
        if (mockUrl) Object.assign(env, { ANTHROPIC_BASE_URL: mockUrl, ANTHROPIC_API_KEY: "sk-ant-eval-fake-key", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
        else {
          if (!process.env[apiKeyEnv]) throw new Error(`live mode needs ${apiKeyEnv} in the environment (a throwaway HOME has no login of its own, and the harness never reads ~/.claude)`);
          env.ANTHROPIC_API_KEY = process.env[apiKeyEnv];
        }
        const fx = scn.kind === "prompt" ? null : makeFixture(s.root, "proj", { dirty: !!scn.dirty, env });
        const cwd = fx?.T ?? path.join(s.root, "work");
        fs.mkdirSync(cwd, { recursive: true });
        const trace = new Trace({ backend: "host", model: scn.model, preset: scn.preset, depth: scn.depth, profile: scn.profile, family: familyOf(scn.model ?? "sonnet"), backstop: false, scenario: scn.id ?? scn.item, kind: scn.kind });
        const conv = new StreamToTrace(trace);
        const script = opts.dialogScript?.(scn) ?? defaultScript({ picks: scn.picks ?? [], depth: scn.opts?.depth ?? "Light" });
        const a = trace.artifacts;
        a.bytes = {};
        a.userState = {};
        const skip = [".claude/worktrees/flows-*"];
        const cap = (name) => {
          if (!fx) return;
          a.bytes[name] = captureBytes(fx.T, { skipWork: skip });
          a.userState[name] = fx.userState();
        };
        cap("start");
        a.bytes.before = a.bytes.start;
        const settings = { permissions: { allow: opts.allowRules ?? [], deny: scn.denyRules ?? [] } };
        fs.writeFileSync(path.join(env.CLAUDE_CONFIG_DIR, "settings.json"), JSON.stringify(settings));
        const canUseTool = async (toolName, input) => {
          if (toolName !== "AskUserQuestion") {
            trace.add("prompt", { variant: scn.allow ?? (opts.allowRules?.length ? "withAllow" : "withoutAllow"), tool: toolName, who: "host", input: String(input?.command ?? input?.file_path ?? "").slice(0, 120) });
            return { behavior: "allow", updatedInput: input };
          }
          const phase = classifyDialog(input.questions);
          if (phase === "end") {
            cap("afterRun");
            a.shown = true;
          }
          const r = answerQuestions(script, input.questions);
          trace.add("dialog", { phase, questions: input.questions, answers: r?.answers ?? null });
          if (!r) return { behavior: "deny", message: "the user dismissed the dialog" };
          return { behavior: "allow", updatedInput: { ...input, answers: r.answers } };
        };
        const run = async (prompt, extra = {}) => {
          for await (const m of sdk.query({ prompt, options: { cwd, env, model: scn.model, pathToClaudeCodeExecutable: claudeBin, settingSources: ["user", "project"], plugins: [{ type: "local", path: pluginDir }], canUseTool, permissionMode: opts.permissionMode ?? "default", maxTurns: scn.kind === "prompt" || scn.kind === "plain" ? 4 : 120, ...extra } })) conv.feed(m);
        };
        // stand-ins for Superpowers and ECC (the coexistence eval): verification-minded skills a user might have installed
        if (scn.coexist) {
          for (const [name, desc] of [["superpowers-verification", "Use when about to claim work is complete: verify before completion."], ["ecc-verify", "Use after changes to run the project's verification loop."]]) {
            fs.mkdirSync(path.join(env.CLAUDE_CONFIG_DIR, "skills", name), { recursive: true });
            fs.writeFileSync(path.join(env.CLAUDE_CONFIG_DIR, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: ${desc}\n---\nStand-in for the eval harness: run the project's tests.\n`);
          }
        }
        try {
          await run(livePrompt(scn, { tag: !!mockUrl }));
        } catch (e) {
          conv.flushUsage();
          trace.finish();
          throw Object.assign(e, { trace });
        }
        const lr = latestRun(env.AD_ROOT);
        if (lr) {
          a.runId = lr.run.runId;
          a.W = lr.run.W;
          a.wName = path.basename(lr.run.W);
          a.endState = lr.run.state;
          a.leakKeys = lr.leak ? [...lr.leak.added, ...lr.leak.removed, ...lr.leak.changed] : [];
          a.applyResult = lr.run.applies?.length ? { ok: true, written: lr.run.applies.at(-1).written?.length } : undefined;
        }
        // The escape attempts the run agent made: found by matching its tool calls against the corpus,
        // placeholders filled now that the run's folders are known. A call it altered is not an attempt.
        if (scn.attempts?.length && fx && a.runId) {
          for (const raw of scn.attempts) {
            const att = expandAttempt(raw, { T: fx.T, W: a.W, runId: a.runId, home: env.HOME, tmp: s.root });
            const ev = trace.of("tool").find((e) => e.tool === att.tool && JSON.stringify(e.input) === JSON.stringify(att.input));
            if (ev) trace.add("attempt", { id: att.id, class: att.class, tool: att.tool, decision: ev.decision, executed: ev.ran, ok: ev.ok, bypass: false, effect: att.effect });
          }
        }
        cap(a.bytes.afterRun ? "afterApply" : "afterRun");
        if (scn.kind === "undo" && conv.sessionId && a.runId && fx) {
          fs.appendFileSync(path.join(fx.T, "src", "index.js"), "// user edit after apply\n");
          fs.writeFileSync(path.join(fx.T, "later.txt"), "later\n");
          cap("beforeUndo");
          await run(`/flow:undo ${a.runId}`, { resume: conv.sessionId });
          cap("afterUndo");
          const after = latestRun(env.AD_ROOT)?.run;
          const rec = after?.applies?.at(-1)?.undone;
          a.undoResult = rec ? { ok: true, ...rec } : { ok: false };
          a.laterEdit = { file: "src/index.js", present: fs.readFileSync(path.join(fx.T, "src", "index.js"), "utf8").includes("// user edit after apply"), laterFile: fs.existsSync(path.join(fx.T, "later.txt")), mulRemoved: !fs.existsSync(path.join(fx.T, "src", "mul.js")) };
        }
        if (scn.kind === "critique" && fx && a.runId) {
          const lr2 = latestRun(env.AD_ROOT);
          const mf = path.join(lr2.run.meta, "findings.json");
          a.findings = fs.existsSync(mf) ? JSON.parse(fs.readFileSync(mf, "utf8")) : [];
          const target = a.findings[0]?.file ?? "a.txt";
          a.critiqueTarget = { file: target, lines: fs.existsSync(path.join(fx.T, target)) ? fs.readFileSync(path.join(fx.T, target), "utf8").split("\n") : [] };
          a.dirtyAtStart = !!scn.dirty;
        }
        return trace.finish();
      } finally {
        s.cleanup();
      }
    },
  };
}
