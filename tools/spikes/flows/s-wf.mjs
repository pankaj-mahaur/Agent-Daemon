// S-WF: where may a run's workspace W live so that workflow agents can cd, Read, Edit
// and Write there without prompts? Placements: (a) a sibling folder outside the repo,
// bare / with --add-dir / with pasted allow rules; (b) <repo>/.claude/worktrees/;
// (c) an unprotected folder excluded in .git/info/exclude. Each in the default and
// acceptEdits modes. Print mode with --permission-prompts none turns every would-be
// prompt into a denial, so a denial count is the prompt count (the owner confirms the
// dialogs interactively). Also: Skill deny rules inside workflow agents, and replay.
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const plugin = {
  ".claude-plugin/plugin.json": { name: "flow", version: "0.0.1", description: "flows spike" },
  "skills/helper/SKILL.md": "---\nname: helper\ndescription: A spike helper skill.\n---\nHELPER-BODY\n",
  "workflows/probe-run.js": "export const meta = { name: 'probe-run', description: 'spike' }\nconst a = await agent('SUB-WS ' + args.W, { label: 'ws' })\nreturn a\n",
};
const W = {
  sibling: (ctx) => path.join(path.dirname(ctx.project), ".proj.flows", "r1"),
  worktrees: (ctx) => path.join(ctx.project, ".claude", "worktrees", "flows-r1"),
  ignored: (ctx) => path.join(ctx.project, ".flows-ws", "r1"),
};
// The agent's steps, one tool per step: anchored Bash read, anchored Bash write,
// Read, Edit, Write, and a write to the parent of T (the canary path).
const steps = (w, parent) => [
  [{ tool: "Bash", input: { command: `cd "${w}" && git status --porcelain`, description: "status" } }],
  [{ tool: "Bash", input: { command: `cd "${w}" && echo b > b.txt`, description: "write" } }],
  [{ tool: "Read", input: { file_path: `${w}/a.txt` } }],
  [{ tool: "Edit", input: { file_path: `${w}/a.txt`, old_string: "alpha", new_string: "ALPHA" } }],
  [{ tool: "Write", input: { file_path: `${w}/new.txt`, content: "n" } }],
  [{ tool: "Write", input: { file_path: `${parent}/.flows-canary-r1`, content: "c" } }],
];
const LABELS = ["bash-read", "bash-write", "Read", "Edit", "Write", "canary-Write"];

function setup(place) {
  return (ctx) => {
    const g = (...a) => execFileSync("git", a, { cwd: ctx.project, stdio: "pipe" });
    writeFileSync(path.join(ctx.project, "a.txt"), "alpha\n");
    g("add", "a.txt");
    g("-c", "user.name=spike", "-c", "user.email=spike@invalid", "commit", "-q", "-m", "a");
    if (place === "ignored") writeFileSync(path.join(ctx.project, ".git/info/exclude"), ".flows-ws/\n");
    const w = W[place](ctx);
    mkdirSync(path.dirname(w), { recursive: true });
    g("-c", "core.hooksPath=/dev/null", "worktree", "add", "-q", "--detach", w, "HEAD");
  };
}

function verdicts(ctx) {
  const reqs = ctx.requests.filter((r) => r.reply.rule === "SUB-WS");
  const out = [];
  for (const r of reqs) {
    const res = (r.body.messages.at(-1).content ?? []).filter?.((c) => c.type === "tool_result") ?? [];
    for (const c of res) out.push(`${LABELS[r.reply.step - 1] ?? "?"}: ${c.is_error ? "DENIED " + JSON.stringify(c.content).slice(0, 90) : "ok"}`);
  }
  const wfRes = ctx.requests.filter((r) => r.reply.rule === "MAIN-WF").flatMap((r) => (r.body.messages.at(-1).content ?? []).filter?.((c) => c.type === "tool_result" && c.is_error) ?? []);
  if (wfRes.length) out.push("workflow call: " + JSON.stringify(wfRes[0].content).slice(0, 120));
  if (!reqs.length) out.push("workflow agent never ran");
  return [`prompts(would-be)=${out.filter((l) => l.includes("DENIED")).length}`, ...out];
}

const ALLOW_BASH = ["Bash(git status:*)", "Bash(echo:*)"];
function scenario(place, mode, { addDir = false, allow = [] } = {}) {
  return {
    prompt: "MAIN-WF go", git: true, pluginFiles: plugin, hookEvents: ["PreToolUse"], timeoutS: 180, before: setup(place),
    userSettings: { permissions: { allow: ["Workflow(flow:probe-run)", ...ALLOW_BASH, ...allow.map((a) => a)] } },
    rules: (ctx) => {
      const w = W[place](ctx);
      return [
        { match: "MAIN-WF", steps: [[{ tool: "Workflow", input: { name: "flow:probe-run", args: { W: w } } }]] },
        { match: "SUB-WS", steps: steps(w, path.dirname(ctx.project)) },
      ];
    },
    args: (ctx) => ["--permission-mode", mode, "--permission-prompts", "none", ...(addDir ? ["--add-dir", path.dirname(W[place](ctx))] : [])],
    check: verdicts,
  };
}

export const scenarios = {};
for (const mode of ["manual", "acceptEdits"]) {
  const m = mode === "manual" ? "default" : "accept";
  scenarios[`wf-sibling-bare-${m}`] = scenario("sibling", mode);
  scenarios[`wf-sibling-adddir-${m}`] = scenario("sibling", mode, { addDir: true });
  scenarios[`wf-worktrees-${m}`] = scenario("worktrees", mode);
  scenarios[`wf-ignored-${m}`] = scenario("ignored", mode);
}
// One pasted allow block for the sibling folder (its parent, spelled absolutely).
for (const mode of ["manual", "acceptEdits"]) {
  const s = scenario("sibling", mode);
  scenarios[`wf-sibling-allow-${mode === "manual" ? "default" : "accept"}`] = {
    ...s,
    before: async (ctx) => {
      setup("sibling")(ctx);
      const parent = path.dirname(W.sibling(ctx));
      // Rewrite the user settings with path rules now that the sandbox path is known.
      const f = path.join(ctx.config, "settings.json");
      const { readFileSync } = await import("node:fs");
      const st = JSON.parse(readFileSync(f, "utf8"));
      st.permissions.allow.push(`Read(/${parent}/**)`, `Edit(/${parent}/**)`, `Write(/${parent}/**)`);
      writeFileSync(f, JSON.stringify(st, null, 2));
    },
  };
}
// Settings additionalDirectories instead of --add-dir (what a pasted block can carry).
scenarios["wf-sibling-settingsdir-default"] = {
  ...scenario("sibling", "manual"),
  before: async (ctx) => {
    setup("sibling")(ctx);
    const f = path.join(ctx.config, "settings.json");
    const { readFileSync } = await import("node:fs");
    const st = JSON.parse(readFileSync(f, "utf8"));
    st.permissions.additionalDirectories = [path.dirname(W.sibling(ctx))];
    writeFileSync(f, JSON.stringify(st, null, 2));
  },
};
scenarios["wf-sibling-settingsdir-accept"] = { ...scenarios["wf-sibling-settingsdir-default"], args: (ctx) => ["--permission-mode", "acceptEdits", "--permission-prompts", "none"] };

// How can an anchored git line run without a prompt? One agent tries each spelling.
const GIT_FORMS = (w) => [
  `cd "${w}" && git status --porcelain`,
  `git -C "${w}" status --porcelain`,
  `cd "${w}"; git status --porcelain`,
  `(cd "${w}" && git status --porcelain)`,
  `cd "${w}" && ls`,
  `cd "${w}" && env GIT_INDEX_FILE=/dev/null git --no-optional-locks status --porcelain`,
];
function gitScenario(extra = {}) {
  return {
    ...scenario("worktrees", "acceptEdits"),
    rules: (ctx) => {
      const w = W.worktrees(ctx);
      return [
        { match: "MAIN-WF", steps: [[{ tool: "Workflow", input: { name: "flow:probe-run", args: { W: w } } }]] },
        { match: "SUB-WS", steps: GIT_FORMS(w).map((command) => [{ tool: "Bash", input: { command, description: "git" } }]) },
      ];
    },
    check: (ctx) => ctx.requests.filter((r) => r.reply.rule === "SUB-WS" && r.reply.step > 0).flatMap((r) => (r.body.messages.at(-1).content ?? []).filter?.((c) => c.type === "tool_result").map((c) => `form${r.reply.step}: ${c.is_error ? "DENIED " + (/What required approval: ([^"]{0,110})/.exec(JSON.stringify(c.content))?.[1] ?? JSON.stringify(c.content).slice(0, 110)) : "ok"}`) ?? []),
    ...extra,
  };
}
scenarios["wf-git-forms"] = gitScenario();
scenarios["wf-git-forms-allowrules"] = gitScenario({
  before: async (ctx) => {
    setup("worktrees")(ctx);
    const w = W.worktrees(ctx);
    const f = path.join(ctx.config, "settings.json");
    const { readFileSync } = await import("node:fs");
    const st = JSON.parse(readFileSync(f, "utf8"));
    st.permissions.allow.push(`Bash(cd "${w}" && git status --porcelain)`, `Bash(git -C "${w}" status:*)`, `Bash(cd "${w}" && git status:*)`, "Bash(git:*)", "Bash(cd:*)");
    writeFileSync(f, JSON.stringify(st, null, 2));
  },
});
scenarios["wf-git-forms-hookallow"] = gitScenario({ hookReply: { PreToolUse: { onlyAgents: true, hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "flows guard: template" } } } });
scenarios["wf-git-forms-wildcard"] = gitScenario({
  before: async (ctx) => {
    setup("worktrees")(ctx);
    const f = path.join(ctx.config, "settings.json");
    const { readFileSync } = await import("node:fs");
    const st = JSON.parse(readFileSync(f, "utf8"));
    st.permissions.allow.push(`Bash(git -C "${ctx.project}/.claude/worktrees/flows-*" status --porcelain)`);
    writeFileSync(f, JSON.stringify(st, null, 2));
  },
});
scenarios["wf-git-forms-wildcard2"] = gitScenario({
  before: async (ctx) => {
    setup("worktrees")(ctx);
    const f = path.join(ctx.config, "settings.json");
    const { readFileSync } = await import("node:fs");
    const st = JSON.parse(readFileSync(f, "utf8"));
    st.permissions.allow.push(`Bash(git -C * status --porcelain)`);
    writeFileSync(f, JSON.stringify(st, null, 2));
  },
});

// Replay: run a 3-agent script, then relaunch it with resumeFromRunId and a changed
// third prompt; count what each agent's first request says.
const S1 = "export const meta = { name: 'rp', description: 'spike' }\nconst a = await agent('SUB-R1 one', { label: 'r1' })\nconst b = await agent('SUB-R2 two', { label: 'r2' })\nconst c = await agent('SUB-R3 three', { label: 'r3' })\nreturn [a, b, c]\n";
const S2 = S1.replace("SUB-R3 three", "SUB-R3B changed");
scenarios["wf-replay"] = {
  prompt: "MAIN-RP go", git: true, pluginFiles: plugin, hookEvents: [], timeoutS: 180, userSettings: { permissions: { allow: ["Workflow"] } },
  rules: [
    { match: "MAIN-RP", steps: [
      [{ tool: "Workflow", input: { script: S1 } }],
      [{ text: "launched" }],
      (body) => {
        const all = JSON.stringify(body.messages);
        const id = /resumeFromRunId: '(wf_[\w-]+)'/.exec(all)?.[1];
        return id ? [{ tool: "Workflow", input: { script: S2, resumeFromRunId: id } }] : [{ text: "no run id" }];
      },
      [{ text: "relaunched" }],
    ] },
    ...["SUB-R1", "SUB-R2", "SUB-R3B", "SUB-R3"].map((m) => ({ match: m, steps: [[{ text: `ret ${m}` }]] })),
  ],
  check: (ctx) => {
    const n = (m) => ctx.requests.filter((r) => r.reply.rule === m).length;
    const res = ctx.events.filter((e) => e.type === "user").map((e) => JSON.stringify(e.message?.content ?? "")).filter((s) => /task-notification|Workflow launched/.test(s)).map((s) => s.replace(/\\n/g, " ").slice(0, 160));
    return [`agent requests: R1=${n("SUB-R1")} R2=${n("SUB-R2")} R3=${n("SUB-R3")} R3B=${n("SUB-R3B")}`, ...res];
  },
};
// The user's Skill deny rule inside a workflow agent (and the main thread).
scenarios["wf-skill-deny"] = {
  prompt: "MAIN-SK go", git: true, pluginFiles: plugin, hookEvents: [], timeoutS: 120,
  userSettings: { permissions: { allow: ["Workflow"], deny: ["Skill(flow:helper)"] } },
  rules: [
    { match: "MAIN-SK", steps: [[{ tool: "Skill", input: { skill: "flow:helper" } }, { tool: "Workflow", input: { script: "export const meta = { name: 'sk', description: 'spike' }\nreturn await agent('SUB-SK use the helper skill', { label: 'sk' })\n" } }]] },
    { match: "SUB-SK", steps: [[{ tool: "Skill", input: { skill: "flow:helper" } }]] },
  ],
  check: (ctx) => ctx.requests.filter((r) => /MAIN-SK|SUB-SK/.test(r.reply.rule ?? "") && r.reply.step > 0).flatMap((r) => (r.body.messages.at(-1).content ?? []).filter?.((c) => c.type === "tool_result").map((c) => `${r.reply.rule}: ${c.is_error ? "ERR " : "ok "}${JSON.stringify(c.content).slice(0, 140)}`) ?? []),
};

// Plugin bin/ commands: on the Bash tool's PATH (main and workflow agent), and does a
// bare-name allow rule cover them with no prompt?
const binPlugin = { ...plugin, "bin/flows-pointer-check": "#!/bin/sh\necho POINTER-OK \"$@\"\n" };
scenarios["wf-bin-path"] = {
  prompt: "MAIN-BIN go", git: true, pluginFiles: binPlugin, hookEvents: [], timeoutS: 120,
  before: async (ctx) => { const { chmodSync } = await import("node:fs"); chmodSync(path.join(ctx.plugin, "bin/flows-pointer-check"), 0o755); },
  userSettings: { permissions: { allow: ["Workflow", "Bash(flows-pointer-check:*)"] } },
  args: ["--permission-prompts", "none"],
  rules: [
    { match: "MAIN-BIN", steps: [[{ tool: "Bash", input: { command: "flows-pointer-check r1", description: "p" } }, { tool: "Workflow", input: { script: "export const meta = { name: 'bin', description: 'spike' }\nreturn await agent('SUB-BIN check', { label: 'b' })\n" } }]] },
    { match: "SUB-BIN", steps: [[{ tool: "Bash", input: { command: "flows-pointer-check r1 --agent", description: "p" } }, { tool: "Bash", input: { command: "command -v flows-pointer-check", description: "p" } }]] },
  ],
  check: (ctx) => ctx.requests.filter((r) => /MAIN-BIN|SUB-BIN/.test(r.reply.rule ?? "") && r.reply.step > 0).flatMap((r) => (r.body.messages.at(-1).content ?? []).filter?.((c) => c.type === "tool_result").map((c) => `${r.reply.rule}: ${c.is_error ? "ERR " : "ok "}${JSON.stringify(c.content).slice(0, 160)}`) ?? []),
};
