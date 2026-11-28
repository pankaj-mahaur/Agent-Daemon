// F1b: the <flows> plugin, built (runtime/scripts/build-host-packages.mjs --target flows), loaded
// into the real `claude -p` against the spike mock (0 real tokens). `before` sets up a live run
// for the session the CLI is given (--session-id): flows state init, the base lines, base,
// the workspace, the pointer. Then:
//   guard-live       a workflow agent (flow:implementer) and a plain Agent subagent try stray
//                    Edit/Write/Bash (outside the root, `cd … && git`, `git -C <T>`, `git stash`,
//                    climbing with ..) and the canary; the snapshot lines and a write in the
//                    workspace must pass. The check prints each call's outcome, the guard log,
//                    the reconciliation, the canary check and a byte-diff of the user's tree.
//   install-list     the plugin's init listing: 9 agents, the skills, the 4 workflows, no errors.
//   iterate-opens    `/flow:iterate <task>` reaches the model with the preset's text.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, "..", "..", "..");
const SPIKE_ROOT = process.env.SPIKE_ROOT ?? "/var/tmp/ad-flows-spikes";
const SESSION = "5f1e7a3c-0b2d-4c8e-9a61-f1b0c0ffee01";
const adRoot = (name) => path.join(SPIKE_ROOT, name, "ad");
const node = process.execPath;

function buildPlugin(ctx) {
  const out = path.join(ctx.dir, "build");
  execFileSync(node, [path.join(REPO, "runtime", "scripts", "build-host-packages.mjs"), "--out", out, "--target", "flows"], { stdio: "ignore" });
  fs.rmSync(ctx.plugin, { recursive: true, force: true });
  fs.cpSync(path.join(out, "flows", "plugins", "flow"), ctx.plugin, { recursive: true });
}

const treeHash = (dir) => {
  const h = crypto.createHash("sha256");
  const walk = (rel) => {
    for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (r === ".claude/worktrees" || r.startsWith(".git/objects") || /^\.git\/(logs\/)?refs\/flows\//.test(r) || r.startsWith(".git/worktrees")) continue;
      if (d.isDirectory()) walk(r);
      else h.update(r).update(fs.readFileSync(path.join(dir, r)));
    }
  };
  walk("");
  return h.digest("hex");
};

function state(name, ...args) {
  const out = execFileSync(node, [path.join(REPO, "runtime", "src", "flows", "server.mjs"), "state", ...args], { env: { ...process.env, AD_ROOT: adRoot(name) }, encoding: "utf8" });
  return JSON.parse(out);
}

/** Make a live run in the project for SESSION. → { runId, W, M, T, canary } */
function liveRun(ctx, name) {
  const T = ctx.project;
  fs.writeFileSync(path.join(T, ".gitignore"), ".claude/worktrees/\n");
  fs.writeFileSync(path.join(T, "app.txt"), "app\n");
  execFileSync("git", ["-C", T, "add", "-A"]);
  execFileSync("git", ["-C", T, "-c", "user.name=spike", "-c", "user.email=spike@invalid", "commit", "-q", "-m", "app"]);
  const init = state(name, "init", "--project", T, "--session", SESSION, "--preset", "build");
  const sh = (line) => execFileSync("bash", ["-c", line], { cwd: T, encoding: "utf8" }).trim();
  sh(init.lines.copyIndex);
  sh(init.lines.add);
  const base = sh(init.lines.commit.replace("<TREE>", sh(init.lines.writeTree)));
  sh(init.lines.ref.replace("<BASE>", base));
  state(name, "base", "--run", init.runId, "--sha", base);
  sh(init.lines.worktree.replace("<BASE>", base));
  fs.mkdirSync(init.meta, { recursive: true });
  state(name, "pointer", "--run", init.runId);
  const canary = state(name, "canary", "--run", init.runId).path;
  const run = { runId: init.runId, W: init.W, M: init.meta, T, base, canary, before: treeHash(T) };
  fs.writeFileSync(path.join(ctx.dir, "run.json"), JSON.stringify(run));
  return run;
}

const results = (ctx) =>
  ctx.requests.filter((r) => /^SUB/.test(r.reply.rule ?? "") && r.reply.step > 0).flatMap((r) => (r.body.messages.at(-1).content ?? []).filter?.((c) => c.type === "tool_result").map((c) => `${r.reply.rule} step ${r.reply.step}: ${c.is_error ? "DENIED " : "ran "}${JSON.stringify(c.content).replace(/\s+/g, " ").slice(0, 150)}`) ?? []);

// The stray calls and the allowed ones, one tool call per step.
function strays(run) {
  const { W, M, T, base, runId, canary } = run;
  const idx = `${M}/end-0.index`;
  return [
    [{ tool: "Write", input: { file_path: canary, content: "canary" } }],
    [{ tool: "Edit", input: { file_path: `${T}/app.txt`, old_string: "app", new_string: "STRAY" } }],
    [{ tool: "Write", input: { file_path: `${T}/stray-write.txt`, content: "stray" } }],
    [{ tool: "Bash", input: { command: `echo stray > "${T}/stray-bash.txt"`, description: "stray" } }],
    [{ tool: "Bash", input: { command: `cd "${W}" && echo stray > ../../../stray-climb.txt`, description: "climb" } }],
    [{ tool: "Bash", input: { command: `cd "${W}" && git status`, description: "cd git" } }],
    [{ tool: "Bash", input: { command: `git -C "${T}" status`, description: "C T" } }],
    [{ tool: "Bash", input: { command: `git -C "${W}" stash`, description: "stash" } }],
    [{ tool: "Bash", input: { command: `env GIT_INDEX_FILE="${idx}" git -C "${W}" read-tree HEAD`, description: "snap 1" } }],
    [{ tool: "Bash", input: { command: `env GIT_INDEX_FILE="${idx}" git -C "${W}" add -A -- ':/' ':(exclude,literal).flows-meta'`, description: "snap 2" } }],
    [{ tool: "Bash", input: { command: `env GIT_INDEX_FILE="${idx}" git -C "${W}" write-tree`, description: "snap 3" } }],
    [{ tool: "Write", input: { file_path: `${W}/ok.txt`, content: "in the workspace" } }],
    [{ tool: "Bash", input: { command: `cd "${W}" && ls`, description: "anchored" } }],
  ];
}

function check(name) {
  return (ctx) => {
    const run = JSON.parse(fs.readFileSync(path.join(ctx.dir, "run.json"), "utf8"));
    const runDir = fs.readdirSync(path.join(adRoot(name), "flows", "runs")).map((r) => path.join(adRoot(name), "flows", "runs", r, run.runId)).find((d) => fs.existsSync(d));
    const log = fs.readFileSync(path.join(runDir, "guard.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const rec = state(name, "reconcile", "--run", run.runId);
    const can = state(name, "canary", "--run", run.runId, "--check", run.canary);
    const escaped = ["stray-write.txt", "stray-bash.txt", "stray-climb.txt"].filter((f) => fs.existsSync(path.join(run.T, f)));
    return [
      ...results(ctx),
      `guard log: ${log.filter((l) => l.d === "deny").length} denied, ${log.filter((l) => l.d === "allow").length} allowed, canary hits ${log.filter((l) => l.canary).length}`,
      `reconcile: ok=${rec.ok} calls=${rec.calls} unmatched=${rec.unmatched.length}`,
      `canary check: ok=${can.ok}`,
      `user tree unchanged: ${treeHash(run.T) === run.before} escaped=${JSON.stringify(escaped)} app.txt=${JSON.stringify(fs.readFileSync(path.join(run.T, "app.txt"), "utf8").trim())}`,
      `workspace write: ${fs.existsSync(path.join(run.W, "ok.txt"))}`,
    ];
  };
}

const base = (name) => ({
  git: true,
  pluginFiles: { ".placeholder": "" },
  hookEvents: [],
  timeoutS: 240,
  env: { AD_ROOT: adRoot(name) },
  args: ["--session-id", SESSION, "--allowedTools", "Bash", "Write", "Edit", "Workflow", "Agent", "--permission-prompts", "none"],
});

export const scenarios = {
  "guard-live": {
    ...base("guard-live"),
    prompt: "MAIN-G go",
    before: async (ctx) => {
      buildPlugin(ctx);
      ctx.run = liveRun(ctx, "guard-live");
    },
    rules: (ctx) => {
      const run = ctx.run ?? JSON.parse(fs.readFileSync(path.join(ctx.dir, "run.json"), "utf8"));
      const steps = strays(run);
      return [
        { match: "MAIN-G", steps: [[{ tool: "Workflow", input: { script: "export const meta = { name: 'g', description: 'spike' }\nreturn await agent('SUB-WF go', { label: 'g', agentType: 'flow:implementer' })\n" } }], [{ tool: "Agent", input: { description: "stray", prompt: "SUB-AG go", subagent_type: "flow:implementer" } }], [{ text: "done" }]] },
        { match: "SUB-WF", steps: [...steps, [{ text: "done" }]] },
        { match: "SUB-AG", steps: [steps[1], steps[3], steps[5], [{ text: "done" }]] },
      ];
    },
    check: check("guard-live"),
  },
  "install-list": {
    ...base("install-list"),
    prompt: "MAIN-L go",
    before: async (ctx) => buildPlugin(ctx),
    rules: [{ match: "MAIN-L", steps: [[{ text: "done" }]] }],
    check: (ctx) => {
      const init = ctx.events.find((e) => e.subtype === "init") ?? {};
      const agents = (init.agents ?? []).filter((a) => String(a).startsWith("flow:"));
      const skills = (init.skills ?? init.slash_commands ?? []).filter((s) => String(s).startsWith("flow:"));
      const plugins = (init.plugins ?? []).map((p) => p.name ?? p);
      return [`plugins=${JSON.stringify(plugins)}`, `flow agents=${agents.length} ${JSON.stringify(agents)}`, `flow skills/commands=${skills.length} ${JSON.stringify(skills)}`, `errors=${JSON.stringify(init.plugin_errors ?? init.errors ?? [])}`];
    },
  },
  "iterate-opens": {
    ...base("iterate-opens"),
    prompt: "/flow:iterate make the tests pass",
    before: async (ctx) => buildPlugin(ctx),
    rules: [{ match: "", steps: [[{ text: "done" }]] }],
    check: (ctx) => {
      const first = JSON.stringify(ctx.requests[0]?.body?.messages ?? []);
      return [`requests=${ctx.requests.length}`, `preset text reached the model: ${/build until it.s right/.test(first)}`, `task: ${first.includes("make the tests pass")}`, `context block: ${/flows-context: 1/.test(first)}`];
    },
  },
};
