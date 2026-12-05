// G4.1b/G1.6: the accepted-copy store, the hook's side (fail-open, review gate), the CLI
// and the doctor's golden lines. Every path is under a temp root: never the real ~.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ad-policy-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const ROOT = path.join(TMP, "adroot");
const S = await import("../src/rules/policy-store.mjs");
const { projectPolicyBefore, mergePolicy, toolBefore } = await import("../src/hooks/tool-before.mjs");
const { policyMain } = await import("../src/memory/policy-cli.mjs");
const { policyRows } = await import("../src/memory-install/doctor-rules.mjs");

let n = 0;
function project(yaml) {
  const dir = path.join(TMP, `proj${++n}`);
  fs.mkdirSync(path.join(dir, ".agent-daemon"), { recursive: true });
  if (yaml !== null) fs.writeFileSync(path.join(dir, ".agent-daemon", "policy.yml"), yaml);
  return dir;
}
const YAML = 'version: 1\nprotected_paths:\n  - { path: "secrets/**", decision: deny }\ncommands:\n  - { program: npm, subcommands: [publish] }\n';
const hook = (dir, tool_input, tool_name = "Bash", extra = {}) => ({ hook_event_name: "PreToolUse", cwd: dir, tool_name, tool_input, permission_mode: "default", ...extra });
const opts = (o = {}) => ({ host: "claude", env: {}, root: ROOT, platform: process.platform, log: () => {}, ...o });

test("status: none → unaccepted → current → changed → removed", () => {
  const none = project(null);
  assert.equal(S.policyStatus(none, { root: ROOT }).state, "none");
  const dir = project(YAML);
  assert.equal(S.policyStatus(dir, { root: ROOT }).state, "unaccepted");
  S.acceptPolicy(dir, { root: ROOT });
  assert.equal(S.policyStatus(dir, { root: ROOT }).state, "current");
  fs.appendFileSync(path.join(dir, ".agent-daemon", "policy.yml"), "# edit\n");
  assert.equal(S.policyStatus(dir, { root: ROOT }).state, "changed");
  fs.rmSync(path.join(dir, ".agent-daemon", "policy.yml"));
  assert.equal(S.policyStatus(dir, { root: ROOT }).state, "removed");
  assert.equal(S.dropAccepted(dir, { root: ROOT }), true);
  assert.equal(S.dropAccepted(dir, { root: ROOT }), false);
});

test("accept refuses an invalid policy and a text that changed since review", () => {
  const bad = project("version: 1\nnope: 1\n");
  assert.throws(() => S.acceptPolicy(bad, { root: ROOT }), /errors/);
  assert.equal(S.policyStatus(bad, { root: ROOT }).state, "invalid");
  const dir = project(YAML);
  assert.throws(() => S.acceptPolicy(dir, { root: ROOT, expectSha: "0000" }), /changed since you reviewed/);
  const sha = S.readProposed(dir).sha256;
  // A short prefix would match by chance: at least 8 characters.
  assert.throws(() => S.acceptPolicy(dir, { root: ROOT, expectSha: sha.slice(0, 4) }), /changed since you reviewed/);
  assert.equal(S.acceptPolicy(dir, { root: ROOT, expectSha: sha.slice(0, 12) }).sha256, sha);
  assert.throws(() => S.acceptPolicy(project(null), { root: ROOT }), /no .agent-daemon/);
});

test("hook: nothing accepted → nothing said, policy.yml alone is not enforced", () => {
  const empty = path.join(TMP, "empty-root");
  const dir = project(YAML);
  assert.equal(projectPolicyBefore(hook(dir, { command: "npm publish" }), opts({ root: empty })), null);
  assert.equal(projectPolicyBefore(hook(dir, { command: "npm publish" }), opts()), null); // other projects have one; this one isn't accepted
});

test("hook: the accepted copy decides; an unaccepted edit changes nothing", () => {
  const dir = project(YAML);
  S.acceptPolicy(dir, { root: ROOT });
  const logged = [];
  const deny = projectPolicyBefore(hook(dir, { file_path: path.join(dir, "secrets", "k") }, "Write"), opts({ log: (e) => logged.push(e) }));
  assert.equal(deny.hookSpecificOutput.permissionDecision, "deny");
  assert.match(deny.systemMessage, /project policy protected_paths\[0\]: writes secrets\/k/);
  assert.deepEqual(logged.map((e) => [e.decision, e.policy]), [["stopped", ["policy:protected_paths[0]"]]]);
  const ask = projectPolicyBefore(hook(dir, { command: "npm publish" }), opts());
  assert.equal(ask.hookSpecificOutput.permissionDecision, "ask");
  // bypass mode can't show an ask: it becomes a deny (L7 D7)
  assert.equal(projectPolicyBefore(hook(dir, { command: "npm publish" }, "Bash", { permission_mode: "bypassPermissions" }), opts()).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(projectPolicyBefore(hook(dir, { command: "npm test" }), opts()), null);
  // The agent rewrites policy.yml to allow everything: the accepted copy still runs.
  fs.writeFileSync(path.join(dir, ".agent-daemon", "policy.yml"), "version: 1\n");
  assert.equal(projectPolicyBefore(hook(dir, { command: "npm publish" }), opts()).hookSpecificOutput.permissionDecision, "ask");
  // A subfolder of the project is the project too.
  fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
  assert.equal(projectPolicyBefore(hook(path.join(dir, "sub"), { command: "npm publish" }), opts()), null); // no git here: the folder itself is the key
  // From a workdir outside the project (Codex sends no project folder), an absolute path
  // into it still meets its policy.
  const elsewhere = fs.mkdtempSync(path.join(TMP, "elsewhere-"));
  const codexOpts = opts({ host: "codex" });
  assert.equal(projectPolicyBefore(hook(elsewhere, { command: `rm -rf ${path.join(dir, "secrets", "k")}` }, "shell"), codexOpts).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(projectPolicyBefore(hook(elsewhere, { file_path: path.join(dir, "secrets", "k") }, "Write"), opts()).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(projectPolicyBefore(hook(elsewhere, { command: "ls /" }, "shell"), codexOpts), null);
});

test("hook: fail-open — an unreadable accepted copy or a crash lets the call run with a notice", () => {
  const dir = project(YAML);
  S.acceptPolicy(dir, { root: ROOT });
  fs.writeFileSync(S.acceptedPathOf(dir, { root: ROOT, platform: process.platform }), "{not json");
  const out = projectPolicyBefore(hook(dir, { command: "npm publish" }), opts());
  assert.equal(out.hookSpecificOutput, undefined);
  assert.match(out.systemMessage, /malformed/);
  const fails = [];
  const crash = toolBefore(hook(dir, { command: "npm publish" }), opts({ store: { anyAccepted: () => { throw new Error("boom"); } }, onCheckFail: (w) => fails.push(w) }));
  assert.equal(crash.hookSpecificOutput, undefined);
  assert.match(crash.systemMessage, /couldn't check this call against the project policy/);
  assert.deepEqual(fails, ["project policy: boom"]);
});

test("mergePolicy keeps the stricter answer and both notices", () => {
  const d = (x, m) => ({ hookSpecificOutput: { permissionDecision: x }, systemMessage: m });
  assert.equal(mergePolicy(null, null), null);
  assert.deepEqual(mergePolicy(d("ask", "r"), null), d("ask", "r"));
  assert.deepEqual(mergePolicy(null, d("deny", "p")), d("deny", "p"));
  assert.deepEqual(mergePolicy(d("ask", "r"), d("deny", "p")), d("deny", "p · r"));
  assert.deepEqual(mergePolicy(d("deny", "r"), d("ask", "p")), d("deny", "r · p"));
  assert.deepEqual(mergePolicy({ systemMessage: "n" }, d("ask", "p")), d("ask", "p · n"));
});

test("cli: accept and drop are the user's; show, check, conflicts are reads", async () => {
  const dir = project(YAML);
  const lines = [];
  const run = (argv, o = {}) => policyMain(argv, { out: (l) => lines.push(l), env: {}, isTTY: () => true, root: ROOT, projectRoot: dir, ...o });
  assert.equal(await policyMain(["accept"], { out: (l) => lines.push(l), env: { AD_TOOL_SHELL: "1" }, isTTY: () => true, root: ROOT, projectRoot: dir }), 1);
  assert.match(lines.pop(), /changed by the user, in their own terminal/);
  assert.equal(await run(["check"]), 0);
  assert.match(lines.pop(), /is valid \(2 entries/);
  assert.equal(await run(["show"]), 0);
  assert.ok(lines.some((l) => l.includes("not enforced yet")));
  assert.equal(await run(["accept"]), 1);
  assert.match(lines.pop(), /accept needs --sha/);
  assert.equal(await run(["accept", "--sha", "abc"]), 1);
  assert.equal(await run(["accept", "--sha", S.readProposed(dir).sha256.slice(0, 12)]), 0);
  lines.length = 0;
  await run(["show"]);
  assert.match(lines[0], /enforced, and policy.yml matches/);
  assert.ok(lines.includes("  protected_paths[0]  deny writes to secrets/**"));
  lines.length = 0;
  assert.equal(await run(["conflicts"]), 0);
  assert.deepEqual(lines, ["agent-daemon-memory: no conflicting rules here.".replace("agent-daemon-memory", (await import("../src/product.mjs")).PRODUCT.displayName)]);
  assert.equal(await run(["drop"]), 0);
  assert.equal(await run(["bogus"]), 1);
});

test("doctor: golden policy and conflict lines", async () => {
  const root = path.join(TMP, "doctor-root");
  const dir = project('version: 1\nprotected_paths:\n  - { path: "infra/**", decision: deny }\n  - "infra/prod/**"\nallow:\n  - { path: "infra/dev/**" }\n');
  S.acceptPolicy(dir, { root });
  const snapshot = { global: { rules: [{ id: 1, decision: "deny", rule: { type: "command", program: "rm" } }, { id: 2, decision: "ask", rule: { type: "command", program: "rm", flags: ["-rf"] } }] }, projects: {} };
  assert.deepEqual(await policyRows({ root, snapshot, platform: process.platform }), [
    { code: "rules.policy", ok: true, note: "1 project policy enforced" },
    { code: "rules.conflicts", ok: false, note: "1 contradiction, 2 shadowed: `ad rules policy conflicts`" },
  ]);
  assert.deepEqual(await policyRows({ root: path.join(TMP, "nothing"), snapshot: null }), []);
  assert.deepEqual(await policyRows({ root: path.join(TMP, "nothing"), snapshot: { global: { rules: [] }, projects: { p: { rules: [] } } } }), [{ code: "rules.conflicts", ok: true, note: "no conflicting rules" }]);
});
