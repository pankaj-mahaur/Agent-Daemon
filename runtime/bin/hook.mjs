#!/usr/bin/env node
// The hook dispatcher (plan L2): one entry for every host and event, run in
// exec form so no shell sits in front of it:
//
//   node <root>/runtime/bin/hook.mjs <event> [--host claude|codex|ad] [--ad-only] [--plugin] [--memory-only]
//
// Events (hooks/routes.mjs maps host events to them): tool.before,
// tool.after, prompt.submit, session.start, session.end, stop, subagent.stop,
// skill.use, bash.guard, mcp.audit.
//
// The body is src/hooks/ad-dispatch.mjs (B1 stage 2): ad runs its own steps and
// forwards the memory steps in process to agent-daemon-memory's dispatchHook.
// --ad-only: ad's steps only (the package's launcher entries serve the memory ones).
// --plugin / --memory-only: ad's older plugin and launcher copies, the package's
// dispatcher alone.
//
// Hooks always exit 0 with valid JSON; a failure never blocks the session.

const args = process.argv.slice(2);
const event = args[0] ?? "";
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] ?? null : null;
};
const hostFlag = flag("--host");
// hooks/io.mjs adapts input and output to Codex-protocol hosts by this variable.
if (hostFlag) process.env.AD_HOOK_HOST = hostFlag;
// A hook never migrates the memory store; jobs it starts detached run without these.
process.env.AD_HOOK_NO_MIGRATE = "1";
process.env.AD_HOOK_EVENT = event.slice(0, 40);

// The whole payload up to tool.before's cap (each step cuts it to its own).
const MAX = 64 * 1024 * 1024;
const readAll = () =>
  new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let over = false;
    process.stdin.on("data", (b) => {
      if (over) return;
      size += b.length;
      if (size > MAX) over = true;
      else chunks.push(b);
    });
    process.stdin.on("end", () => resolve({ text: Buffer.concat(chunks).toString("utf8"), over }));
    process.stdin.on("error", () => resolve({ text: Buffer.concat(chunks).toString("utf8"), over: true }));
  });

// Exit 0 once stdout has drained (a pipe can lose a write cut off by exit).
// Never another code — a decision travels as JSON, and Codex reads exit 2 as a block while
// both hosts report other codes as a failed hook.
const done = () => process.stdout.write("", () => process.exit(0));

try {
  const { text, over } = await readAll();
  const { adDispatch } = await import("../src/hooks/ad-dispatch.mjs");
  await adDispatch(event, text, { host: hostFlag, plugin: args.includes("--plugin"), memoryOnly: args.includes("--memory-only"), adOnly: args.includes("--ad-only"), over });
} catch {
  process.stdout.write("{}");
}
done();
