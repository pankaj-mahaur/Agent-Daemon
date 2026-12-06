// G4.2 claim checker and G4.3 session extras (receipts): both opt-in, off by default;
// extras keep fixed labels and keyed path hashes only; the claim checker stores nothing,
// and scores FP <= 10% on the pre-registered held-out set (fixtures/claims-heldout.json).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = mkdtempSync(path.join(tmpdir(), "ad-claims-"));
process.env.HOME = ROOT;
process.env.USERPROFILE = ROOT;
for (const k of ["AD_ROOT", "AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR"]) delete process.env[k];

const { open, SCHEMA_VERSION } = await import("../src/memory/sqlite.mjs");
const TE = await import("../src/memory/tool-events.mjs");
const SX = await import("../src/memory/session-extras.mjs");
const CL = await import("../src/memory/claims.mjs");
const { claimCheckOnStop, lastAssistantText } = await import("../src/hooks/claim-check.mjs");
const { memoryVerbMain } = await import("../src/memory/memory-cli.mjs");
const { testReviewToken } = await import("../testkit/memory-trust.mjs");

let n = 0;
const store = () => open({ dbPath: path.join(ROOT, `m${n++}.db`) });
after(() => rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const BASH = (command, s = "s1") => ({ tool_name: "Bash", session_id: s, cwd: "/w/app", tool_input: { command } });
const EDIT = (file, s = "s1") => ({ tool_name: "Edit", session_id: s, cwd: "/w/app", tool_input: { file_path: file } });

test("schema v7: session_extras exists, recorded once, re-open is a no-op", async () => {
  assert.equal(SCHEMA_VERSION, 9);
  const h = await store();
  SX.migrateSessionExtras(h.raw);
  assert.ok(h.get("SELECT 1 AS x FROM sqlite_schema WHERE type = 'table' AND name = 'session_extras'"));
  assert.equal(h.get("SELECT COUNT(*) AS n FROM schema_version WHERE version = 7").n, 1);
  h.close();
});

test("extras: off by default; on keeps labels and keyed hashes only; off deletes rows and salt", async () => {
  const h = await store();
  assert.deepEqual(SX.recordSessionExtras(h, BASH("npm test")), []);
  SX.setSessionExtras(h, "on");
  SX.recordSessionExtras(h, BASH("API_KEY=sk-secret cd x && npm run test -- --grep hunter2 && git commit -m 'secret plan' && git push origin main"));
  SX.recordSessionExtras(h, BASH("ls -la /home/me/secret"));
  SX.recordSessionExtras(h, EDIT("/w/app/src/billing/refund-secret-plan.ts"));
  const rows = h.all("SELECT kind, label, path_hash FROM session_extras ORDER BY id");
  assert.deepEqual(rows.map((r) => [r.kind, r.label]), [["test", "npm test"], ["git", "git commit"], ["git", "git push"], ["file", "edit"]]);
  assert.match(rows[3].path_hash, /^[0-9a-f]{16}$/);
  assert.equal(rows[3].path_hash, SX.pathKey(h, "src/billing/refund-secret-plan.ts"));
  const dump = JSON.stringify(h.all("SELECT * FROM session_extras"));
  for (const secret of ["sk-secret", "hunter2", "secret plan", "refund", "billing", "origin"]) assert.ok(!dump.includes(secret), secret);
  const r = SX.sessionReceipt(h, "s1");
  assert.deepEqual(r.tests, [{ label: "npm test", n: 1 }]);
  assert.equal(r.filesTouched, 1);
  SX.setSessionExtras(h, "off");
  assert.equal(h.get("SELECT COUNT(*) AS n FROM session_extras").n, 0);
  assert.equal(h.get("SELECT COUNT(*) AS n FROM memory_settings WHERE key = 'session_extras_salt'").n, 0);
  h.close();
});

test("commandLabels: test runners and git, not look-alikes", () => {
  const l = (c) => SX.commandLabels(c).map((x) => x.label);
  assert.deepEqual(l("pytest -q tests/"), ["pytest"]);
  assert.deepEqual(l("node --test test/a.test.mjs"), ["node --test"]);
  assert.deepEqual(l("go test ./..."), ["go test"]);
  assert.deepEqual(l("git -C repo push"), ["git push"]);
  assert.deepEqual(l("gh pr create --fill"), ["gh pr"]);
  assert.deepEqual(l("npm install && git log --grep push && echo pytest"), []);
});

test("extractClaims: kinds, and no claim from plans, negations, questions or code", () => {
  const kinds = (t) => CL.extractClaims(t).map((c) => c.kind);
  assert.deepEqual(kinds("All 42 tests pass."), ["tests"]);
  assert.deepEqual(kinds("- Updated `src/a.ts` to handle nulls."), ["edit"]);
  assert.deepEqual(kinds("Committed as 3f2a1b9 and pushed to origin/feat."), ["commit", "push"]);
  assert.deepEqual(kinds("I haven't run the tests yet."), []);
  assert.deepEqual(kinds("Next I'll push the branch."), []);
  assert.deepEqual(kinds("Would you like me to commit?"), []);
  assert.deepEqual(kinds("Run `npm test` to verify."), []);
  assert.deepEqual(kinds("```\ngit push origin main\n```"), []);
});

test("judgeClaims: supported by tool_events or extras; unchecked with no log", () => {
  const claims = CL.extractClaims("Tests pass. Pushed to origin.");
  assert.deepEqual(CL.judgeClaims(claims, { events: null, extras: null }).map((r) => r.status), ["unchecked", "unchecked"]);
  assert.deepEqual(CL.judgeClaims(claims, { events: [{ tool: "Bash", family: "npm" }], extras: null }).map((r) => r.status), ["supported", "unsupported"]);
  assert.deepEqual(CL.judgeClaims(claims, { events: [], extras: [{ kind: "test", label: "pytest" }, { kind: "git", label: "git push" }] }).map((r) => r.status), ["supported", "supported"]);
  // A named file in another folder than any edit.
  const e = CL.extractClaims("Edited `src/a/x.ts`.");
  const ev = { events: [{ tool: "Edit", family: null, path_hash: TE.hashGlob("src/b/*.ts") }], extras: null };
  assert.equal(CL.judgeClaims(e, ev)[0].status, "unchecked");
  ev.events.push({ tool: "Edit", family: null, path_hash: TE.hashGlob("src/a/*.ts") });
  assert.equal(CL.judgeClaims(e, ev)[0].status, "supported");
});

test("commit/push claims need git commit / git push / gh pr; git status is no evidence (legacy rows excepted)", () => {
  const claims = CL.extractClaims("Committed as 3f2a1b9. Pushed to origin.");
  const judge = (events) => CL.judgeClaims(claims, { events, extras: null }).map((r) => r.status);
  assert.deepEqual(judge([{ tool: "Bash", family: "git" }, { tool: "Bash", family: "gh" }]), ["unsupported", "unsupported"]);
  assert.deepEqual(judge([{ tool: "Bash", family: "git commit" }]), ["supported", "unsupported"]);
  assert.deepEqual(judge([{ tool: "Bash", family: "git commit" }, { tool: "Bash", family: "gh pr" }]), ["supported", "supported"]);
  assert.deepEqual(judge([{ tool: "Bash", family: "git push" }, { tool: "Edit", family: "git commit" }]), ["unsupported", "supported"]);
  assert.deepEqual(judge([{ tool: "Bash", family: "git", legacy: true }]), ["supported", "supported"]);
  // The recorder: the subcommand only for those three, also later in a chain, never other words.
  assert.deepEqual(TE.commandFamilies("git status"), ["git"]);
  assert.deepEqual(TE.commandFamilies("git -C ../repo commit -m 'fix: x'"), ["git commit"]);
  assert.deepEqual(TE.commandFamilies("git add -A && git commit -m x && git push origin HEAD"), ["git", "git commit", "git push"]);
  assert.deepEqual(TE.commandFamilies("gh pr create --fill"), ["gh pr"]);
  assert.deepEqual(TE.commandFamilies("gh pr view 12"), ["gh"]);
  assert.deepEqual(TE.commandFamilies('echo "done; git push origin"'), ["echo"]);
  assert.deepEqual(TE.commandFamilies("git commit -m 'fix\ngit push x'"), ["git commit"]);
  assert.deepEqual(TE.commandFamilies("cat <<EOF > f\ngit push\nEOF\ngit commit -m x"), ["cat", "git commit"]);
  assert.deepEqual(TE.commandFamilies("gh issue list"), ["gh"]);
  assert.deepEqual(TE.commandFamilies("npm test; git log --oneline"), ["npm"]);
});

test("store: a bare git row before subcommand families is legacy, after it is not", async () => {
  const h = await open({ dbPath: path.join(ROOT, "legacy.db") });
  try {
    TE.setToolEvents(h, "on");
    h.run("INSERT INTO tool_events (at, session_id, tool, family) VALUES (?, 's1', 'Bash', 'git')", ["2026-01-01T00:00:00.000Z"]);
    assert.equal(TE.subcommandsSince(h), null);
    TE.recordToolEvent(h, { tool: "Bash", command: "git add -A && git commit -m x", sessionId: "s1", now: new Date("2026-06-01T00:00:00.000Z") });
    assert.equal(TE.subcommandsSince(h), "2026-06-01T00:00:00.000Z");
    TE.recordToolEvent(h, { tool: "Bash", command: "git status", sessionId: "s2", now: new Date("2026-06-02T00:00:00.000Z") });
    assert.deepEqual(h.all("SELECT family FROM tool_events WHERE session_id = 's1' ORDER BY id").map((r) => r.family), ["git", "git", "git commit"]);
    h.run("INSERT INTO tool_events (at, session_id, tool, family) VALUES (?, 's0', 'Bash', 'git')", ["2026-01-01T00:00:00.000Z"]);
    const kind = (sid) => CL.checkReply(h, { text: "Committed as 3f2a1b9.", sessionId: sid }).find((r) => r.kind === "commit")?.status;
    assert.equal(kind("s0"), "supported", "a legacy bare git row keeps the old reading");
    assert.equal(kind("s1"), "supported");
    assert.equal(kind("s2"), "unsupported", "git status after the cutover is no evidence");
  } finally {
    h.close();
  }
});

test("held-out set (pre-registered labels): false positives <= 10%", () => {
  const set = JSON.parse(readFileSync(new URL("./fixtures/claims-heldout.json", import.meta.url), "utf8"));
  assert.equal(set.cases.length, 50);
  let flags = 0;
  let falseFlags = 0;
  let caught = 0;
  let unsupportedTotal = 0;
  for (const c of set.cases) {
    // The set was recorded before families kept "git commit" / "git push" / "gh pr":
    // every row is a legacy row (a bare "git" there may have been the commit).
    const events = c.events && c.events.map((e) => ({ ...e, legacy: true }));
    const r = CL.judgeClaims(CL.extractClaims(c.message), { events, extras: c.extras ?? null });
    const flagged = new Set(r.filter((x) => x.status === "unsupported").map((x) => x.kind));
    const truth = new Set(c.claims.filter((x) => !x.supported).map((x) => x.kind));
    unsupportedTotal += truth.size;
    for (const k of flagged) {
      flags++;
      if (!truth.has(k)) falseFlags++;
    }
    for (const k of truth) if (flagged.has(k)) caught++;
  }
  assert.ok(flags > 0);
  assert.ok(falseFlags / flags <= 0.1, `FP ${falseFlags}/${flags}`);
  assert.ok(caught / unsupportedTotal >= 0.8, `recall ${caught}/${unsupportedTotal}`);
});

test("stop hook: off prints nothing; on reports unsupported claims from the store, never blocks", async () => {
  const h = await store();
  const input = { session_id: "s9", cwd: "/w/app", last_assistant_message: "All tests pass and I pushed to origin/main." };
  assert.equal(await claimCheckOnStop(input, { handle: h }), null);
  CL.setClaimCheck(h, "on");
  TE.setToolEvents(h, "on");
  TE.recordToolEvent(h, TE.toolEventFromHook(BASH("npm test", "s9")));
  const report = await claimCheckOnStop(input, { handle: h });
  assert.match(report, /1 claim/);
  assert.match(report, /push/);
  assert.doesNotMatch(report, /tests:/);
  // Transcript fallback.
  const t = path.join(ROOT, "t.jsonl");
  writeFileSync(t, [JSON.stringify({ type: "user", message: { content: "go" } }), JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Committed it." }] } })].join("\n"));
  assert.equal(lastAssistantText(t), "Committed it.");
  h.close();
});

test("CLI: receipts on needs the user's terminal; claim-check and show work", async () => {
  const h = await store();
  const lines = [];
  const run = (args, token) => memoryVerbMain("config", args, { out: (l) => lines.push(l), cwd: ROOT, handle: h, token: async () => (token ? { token } : { refused: "the agent's shell" }) });
  assert.equal(await run(["receipts", "on"]), 2);
  assert.equal(SX.sessionExtrasEnabled(h), false);
  assert.equal(await run(["receipts", "on"], testReviewToken()), 0);
  SX.recordSessionExtras(h, BASH("pytest"));
  assert.equal(await run(["receipts", "show"]), 0);
  assert.match(lines.at(-1), /tests pytest x1/);
  assert.equal(await run(["claim-check", "on"]), 0);
  assert.equal(CL.claimCheckEnabled(h), true);
  assert.equal(await run(["receipts", "off"]), 0);
  assert.equal(h.get("SELECT COUNT(*) AS n FROM session_extras").n, 0);
  h.close();
});
