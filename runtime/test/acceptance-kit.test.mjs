// FINAL-PLAN §7 W3/W4/W14: the acceptance-kit script (sandbox, check keys, recording results).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { KITS, parseCheck, addChecks, sandboxProblem, makeSandbox, main } = await import("../scripts/acceptance-kit.mjs");
const made = [];
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ad-kit-test-"));
  made.push(d);
  return d;
};

test("kits: the claude-code kit has the bypass and don't-ask stop checks; windows and beta-host kits exist", () => {
  assert.ok(KITS["claude-code"]["rule-stop-bypass"] && KITS["claude-code"]["rule-stop-dontask"]);
  for (const k of ["typed-conhost", "typed-wt", "learnings-edit", "checklist-keys-conhost", "no-git-bash"]) assert.ok(KITS.windows[k], k);
  assert.ok(KITS["beta-host"]["package-route"]);
});

test("parseCheck: key=result[:note], known keys and results only", () => {
  assert.deepEqual(parseCheck("rule-stop-bypass=pass:denied, nothing ran"), { key: "rule-stop-bypass", result: "pass", note: "denied, nothing ran" });
  assert.deepEqual(parseCheck("typed-wt=skip"), { key: "typed-wt", result: "skip", note: null });
  assert.match(parseCheck("nope=pass").error, /unknown check/);
  assert.match(parseCheck("typed-wt=maybe").error, /result must be/);
  assert.match(parseCheck("typed-wt").error, /expected/);
});

test("addChecks: keeps the record, merges liveChecks, strips the home path from notes", () => {
  const rec = { schema: "x", result: "pass", liveChecks: { "typed-wt": { result: "fail", date: "d0" } } };
  const out = addChecks(rec, [parseCheck("typed-wt=pass:/h/me/x ok"), parseCheck("recall=pass")], { date: "d1", home: "/h/me" });
  assert.equal(out.result, "pass");
  assert.deepEqual(out.liveChecks["typed-wt"], { result: "pass", note: "~/x ok", date: "d1" });
  assert.deepEqual(out.liveChecks.recall, { result: "pass", date: "d1" });
  assert.equal(rec.liveChecks["typed-wt"].result, "fail", "the input is not changed");
});

test("sandbox: refuses a folder inside the home; writes HOME, project and env files", () => {
  assert.match(sandboxProblem("/h/me/kit", "/h/me"), /inside your home/);
  assert.equal(sandboxProblem("/var/tmp/kit", "/h/me"), null);
  const d = tmp();
  const s = makeSandbox(d, { repo: "/repo", git: false });
  assert.ok(fs.existsSync(s.project));
  const sh = fs.readFileSync(s.envSh, "utf8");
  assert.match(sh, new RegExp(`export HOME='${s.home.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}'`));
  assert.match(sh, /unset CLAUDE_CONFIG_DIR AD_ROOT/);
  assert.match(fs.readFileSync(s.envPs1, "utf8"), /\$env:HOME = '/);
});

test("record verb: writes liveChecks into the accept JSON; bad input exits 2 and leaves it", () => {
  const f = path.join(tmp(), "a.json");
  fs.writeFileSync(f, JSON.stringify({ schema: "x" }));
  const lines = [];
  assert.equal(main(["record", f, "rule-stop-dontask=pass"], { out: (l) => lines.push(l) }), 0);
  assert.equal(JSON.parse(fs.readFileSync(f, "utf8")).liveChecks["rule-stop-dontask"].result, "pass");
  const before = fs.readFileSync(f, "utf8");
  assert.equal(main(["record", f, "bogus=pass"], { out: () => {} }), 2);
  assert.equal(fs.readFileSync(f, "utf8"), before);
  assert.equal(main(["checks", "windows"], { out: () => {} }), 0);
  assert.equal(main(["checks", "nope"], { out: () => {} }), 2);
});
