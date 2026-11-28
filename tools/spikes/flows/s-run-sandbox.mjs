// S-RUN, sandboxed: runs s-run.sh through Claude Code's own Bash tool with the
// sandbox on (bubblewrap on Linux, Seatbelt on macOS), main thread and workflow agent.
// The fixture repos are the user's own setup (git init, git config), so `before` prepares
// them outside the sandbox (`s-run.sh --prepare`); the sandboxed Bash tool then runs only
// the flows mechanics (`--run`), which never write .git/config or .git/hooks (F1b).
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "s-run.sh");
const tail = (ctx) => ctx.requests.filter((r) => r.reply.rule && r.reply.step > 0).flatMap((r) => (r.body.messages.at(-1).content ?? []).filter?.((c) => c.type === "tool_result").map((c) => {
  const t = typeof c.content === "string" ? c.content : JSON.stringify(c.content);
  const lines = t.replace(/\\n/g, "\n").split("\n");
  return `${r.reply.rule}: ${c.is_error ? "ERR " : ""}${lines.filter((l) => /FAIL|S-RUN:|git .* on|denied|Operation not permitted|sandbox|PROBE/i.test(l)).join(" | ").slice(0, 600)}`;
}) ?? []);
const cmd = (ctx, sub) => ({ tool: "Bash", input: { command: `bash "${SCRIPT}" --run "${ctx.project}/${sub}"`, description: "s-run", timeout: 600000 } });
const prepare = (sub) => async (ctx) => {
  execFileSync("bash", [SCRIPT, "--prepare", `${ctx.project}/${sub}`], { stdio: "ignore" });
};
const sandbox = { sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false } };

export const scenarios = {
  "run-sandboxed-main": { before: prepare("srun-main"), prompt: "MAIN-SR go", hookEvents: [], timeoutS: 600, userSettings: sandbox, rules: (ctx) => [{ match: "MAIN-SR", steps: [[cmd(ctx, "srun-main")], [{ tool: "Bash", input: { command: `touch "${ctx.home}/sandbox-probe" && echo PROBE-WROTE || echo PROBE-BLOCKED`, description: "probe" } }]] }], check: (ctx) => [`sandbox_enabled=${ctx.events.find((e) => e.subtype === "init")?.sandbox_enabled}`, ...tail(ctx)] },
  "run-sandboxed-workflow": { before: prepare("srun-wf"), prompt: "MAIN-SW go", hookEvents: [], timeoutS: 600, userSettings: { ...sandbox, permissions: { allow: ["Workflow"] } },
    rules: (ctx) => [
      { match: "MAIN-SW", steps: [[{ tool: "Workflow", input: { script: "export const meta = { name: 'sr', description: 'spike' }\nreturn await agent('SUB-SR run it', { label: 'sr' })\n" } }]] },
      { match: "SUB-SR", steps: [[cmd(ctx, "srun-wf")]] },
    ], check: tail },
};
