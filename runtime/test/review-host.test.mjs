// B1 stage 5d: ad review runs on the memory package's review.interactive; skill proposals
// come back to ad (skills/review-host.mjs) through onSkillProposal. These cover ad's half:
// what the handler shows and decides, and what its apply changes. The token-gated step in
// between (the package asking for the review token in the user's own terminal) has no
// stand-in outside the package, so apply is called here as the package would call it.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = await fs.mkdtemp(path.join(os.tmpdir(), "ad-review-host-"));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.env.AD_ROOT = path.join(HOME, ".agent-daemon");
for (const k of ["AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "AD_TOOL_SHELL", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "AD_ENGINE_HOME"]) delete process.env[k];

const { renderSkillProposal, skillSha } = await import("../src/skills/proposal.mjs");
const host = await import("../src/skills/review-host.mjs");
const { closeMemory, memory } = await import("../src/memory-api.mjs");
after(async () => {
  closeMemory();
  await fs.rm(HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const skill = (name, d) => `---\nname: ${name}\ndescription: ${d}\n---\n\n# ${name}\n\nSteps.\n`;
let n = 0;
async function setup() {
  const name = `host-skill-${++n}`;
  const installed = path.join(HOME, ".claude", "skills", name);
  await fs.mkdir(installed, { recursive: true });
  await fs.writeFile(path.join(installed, "SKILL.md"), skill(name, "Use when testing review-host (A)."));
  const cwd = path.join(HOME, "work", `p${n}`);
  const dir = path.join(cwd, ".agent-daemon", "proposed");
  await fs.mkdir(dir, { recursive: true });
  await fs.mkdir(path.join(cwd, ".git"), { recursive: true });
  // ad init's mark: this folder's .agent-daemon/ is the user's, so proposals live in it.
  memory().projects.markOwnFolder(cwd);
  const file = path.join(dir, `skill-${name}-1.md`);
  const content = renderSkillProposal({ skill: name, base: skillSha(skill(name, "Use when testing review-host (A).")), body: skill(name, "Use when testing review-host (B)."), origin: "gepa", run: "r1", host: "claude-code" });
  await fs.writeFile(file, content);
  return { name, cwd, file, content, installed };
}
const answers = (...a) => async () => a.shift() ?? "";

test("a skill proposal: shown, then skip leaves it queued; edit is refused", async () => {
  const s = await setup();
  const out = [];
  const said = await host.skillProposalHandler({ cwd: s.cwd, question: answers("e", "s"), out: (l) => out.push(l) })({ file: s.file, content: s.content });
  assert.equal(said, "skip");
  assert.match(out.join("\n"), /can't be edited here/);
  assert.ok(existsSync(s.file));
});

test("accept: ad's typed accept only where no package review asks; apply works on the moved file", async () => {
  const s = await setup();
  const out = [];
  // ad review --accept <file>: ad asks for the typed accept itself.
  const not = await host.skillProposalHandler({ cwd: s.cwd, question: answers("a", "nope"), out: (l) => out.push(l), typed: true })({ file: s.file, content: s.content });
  assert.deepEqual(not, { decision: "skip", note: "not confirmed" });
  // In review.interactive the package asks for it: the handler only decides.
  const said = await host.skillProposalHandler({ cwd: s.cwd, question: answers("a"), out: (l) => out.push(l) })({ file: s.file, content: s.content });
  assert.equal(said.decision, "accept");
  // The package moves the file to applied/ before apply.
  const applied = path.join(s.cwd, ".agent-daemon", "applied", path.basename(s.file));
  await fs.mkdir(path.dirname(applied), { recursive: true });
  await fs.rename(s.file, applied);
  await said.apply({ decision: "accept", token: null });
  assert.match(readFileSync(applied, "utf8"), /^resolved: accepted$/m);
  assert.match(readFileSync(path.join(s.installed, "SKILL.md"), "utf8"), /\(B\)/);
  assert.match(out.join("\n"), /accepted and published/);
});

test("reject: apply files the proposal in rejected/ (kept as evidence)", async () => {
  const s = await setup();
  const out = [];
  const said = await host.skillProposalHandler({ cwd: s.cwd, question: answers("r"), out: (l) => out.push(l) })({ file: s.file, content: s.content });
  assert.equal(said.decision, "reject");
  await fs.unlink(s.file); // the package deletes it from the queue before apply
  await said.apply({ decision: "reject", token: null });
  assert.ok(!existsSync(s.file));
  assert.ok(existsSync(path.join(s.cwd, ".agent-daemon", "rejected", path.basename(s.file))));
  assert.match(out.join("\n"), /rejected — kept in/);
});

test("listProposals and --reject by name: never from the agent's own shell", async () => {
  const s = await setup();
  const entries = await host.listProposals(s.cwd);
  assert.ok(entries.some((e) => e.file === s.file));
  const entry = await host.skillProposalNamed(s.cwd, path.basename(s.file));
  assert.equal(entry?.file, s.file);
  const out = [];
  assert.equal(await host.rejectSkillByFlag(entry, { out: (l) => out.push(l), env: { AD_TOOL_SHELL: "1" } }), 2);
  assert.ok(existsSync(s.file));
  assert.equal(await host.rejectSkillByFlag(entry, { out: (l) => out.push(l), env: {} }), 0);
  assert.ok(!existsSync(s.file));
});
