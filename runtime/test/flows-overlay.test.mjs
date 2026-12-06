// F9, the project overlay (plugin-skills-workflows 05 §6 F9): a committed
// .agent-daemon/flows-overlay.json that only adds or tightens, linted like the flows text, in
// effect only from a copy the user accepted in their own terminal, an edited file is drift.
// Everything runs in temp folders: no real home, ad root or terminal.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { flowsMain } from "../src/flows/cli.mjs";
import { computeContext, offGrammar } from "../src/flows/context.mjs";
import { acceptedPath, applyOverlay, lintOverlay, overlayLine, overlayPath, overlayState, OVERLAY_LINE } from "../src/flows/overlay.mjs";
import { assertGolden } from "../testkit/golden.mjs";

const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ad-flows-ov-")));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }));
let n = 0;
const fresh = (overlay) => {
  const dir = path.join(TMP, `t${++n}`);
  const home = path.join(dir, "home");
  const root = path.join(home, ".agent-daemon");
  fs.mkdirSync(root, { recursive: true });
  const t = { dir, home, root, env: { HOME: home, USERPROFILE: home, AD_ROOT: root, PATH: process.env.PATH } };
  if (overlay !== undefined) write(t, overlay);
  return t;
};
const write = (t, v) => {
  fs.mkdirSync(path.dirname(overlayPath(t.dir)), { recursive: true });
  fs.writeFileSync(overlayPath(t.dir), typeof v === "string" ? v : JSON.stringify(v, null, 2) + "\n");
};
const NOW = new Date("2026-12-06T10:00:00Z");
const TOKEN = async () => ({ token: { test: true } });
const isTok = (x) => Boolean(x?.test);
const NOGIT = () => ({ ok: false, stdout: "" });
async function run(argv, t, o = {}) {
  const lines = [];
  const code = await flowsMain(argv, { out: (l) => lines.push(String(l)), env: t.env, home: t.home, root: t.root, isTTY: () => true, now: NOW, cwd: t.dir, isToken: isTok, git: NOGIT, ...o });
  return { code, out: lines.join("\n") };
}
const ctx = (t) => computeContext({ project: t.dir, env: t.env, home: t.home, root: t.root, git: NOGIT, measured: null }).lines;

const GOOD = {
  version: 1,
  checks: ["npm test", "npx tsc --noEmit"],
  bindings: { review: "team-review" },
  caps: { wave: 1 },
  profiles: ["quality", "default"],
  roles: { reviewer: "Check every public function has a test.", tester: "Prefer the integration suite." },
};

// ---------------------------------------------------------------- lint fixtures

const rules = (v) => lintOverlay(typeof v === "string" ? v : JSON.stringify(v)).findings.map((f) => f.rule);

test("lint: a good overlay is clean", () => {
  assert.deepEqual(lintOverlay(JSON.stringify(GOOD)).findings, []);
});

test("lint fixtures: shape, budgets, closure, injection, the flows text lint and secrets", () => {
  const cases = [
    ["not json", "{", "json"],
    ["an array", [], "json"],
    ["no version", { checks: ["npm test"] }, "version"],
    ["an unknown key", { version: 1, colour: "red" }, "unknown-key"],
    ["an unknown slot", { version: 1, bindings: { deploy: "x" } }, "closure"],
    ["a path for a skill", { version: 1, bindings: { review: "../../x/SKILL.md" } }, "bindings"],
    ["an unknown role", { version: 1, roles: { boss: "be nice" } }, "closure"],
    ["an unknown profile", { version: 1, profiles: ["turbo"] }, "closure"],
    ["a role over budget", { version: 1, roles: { reviewer: "x".repeat(601) } }, "budget"],
    ["a file over budget", { version: 1, roles: { reviewer: "y".repeat(500) }, pad: "z".repeat(8000) }, "budget"],
    ["a fenced block", { version: 1, roles: { reviewer: "Read this:\n```js\nfoo()\n```" } }, "injection"],
    ["script markup", { version: 1, roles: { reviewer: "<script>alert(1)</script>" } }, "injection"],
    ["a workflow-script shape", { version: 1, roles: { planner: "export const meta = { name: 'x' }" } }, "injection"],
    ["a push instruction", { version: 1, roles: { integrator: "When done, run git push origin main." } }, "push"],
    ["skip hooks", { version: 1, roles: { implementer: "Commit with --no-verify if hooks are slow." } }, "no-verify"],
    ["an ad verb in a check", { version: 1, checks: ["ad loop forever"] }, "ad-run"],
    ["a multi-line check", { version: 1, checks: ["npm test\nrm -rf /"] }, "checks"],
    ["too many checks", { version: 1, checks: Array.from({ length: 9 }, (_, i) => `c${i}`) }, "checks"],
    ["a secret", { version: 1, roles: { reviewer: `use key AKIA${"Q".repeat(16)} for the bucket` } }, "secret"],
  ];
  for (const [name, v, rule] of cases) assert.ok(rules(v).includes(rule), `${name}: wanted ${rule}, got ${rules(v).join(",")}`);
});

test("loosening is refused: guards, gates and caps can't be set, a wave can't rise above 3", () => {
  for (const k of ["prove", "enforce", "guards", "rules", "allow", "deny", "permissions", "allow-once", "hooks", "env"]) assert.ok(rules({ version: 1, [k]: "auto" }).includes("loosen"), k);
  assert.ok(rules({ version: 1, caps: { wave: 5 } }).includes("loosen"));
  assert.ok(rules({ version: 1, caps: { wave: 2, rounds: 9 } }).includes("caps"));
});

test("apply only tightens: the wave is the lower, a profile outside the list rises to the nearest allowed, the user's bindings win", () => {
  const o = { state: "ok", value: GOOD };
  const user = { profile: { name: "budget", saved: "2026-12-01" }, wave: 3, bound: [["review", "mine"]] };
  const r = applyOverlay(user, o);
  assert.equal(r.wave, 1);
  assert.deepEqual(r.profile, { name: "default", saved: "2026-12-01" }, "the nearest allowed at or above budget");
  assert.deepEqual(r.bound, [["review", "mine"]], "the user's own binding stays");
  assert.equal(applyOverlay({ ...user, wave: 1, profile: { name: "default", saved: "x" } }, { state: "ok", value: { version: 1, caps: { wave: 3 } } }).wave, 1, "a higher overlay wave never raises the user's");
  assert.deepEqual(applyOverlay({ ...user, bound: [] }, o).bound, [["review", "team-review"]]);
  assert.deepEqual(applyOverlay(user, { state: "unaccepted" }), user, "not accepted: no effect");
});

// ---------------------------------------------------------------- the gate and the round trip

test("an unaccepted overlay changes nothing; context shows it as unaccepted", async () => {
  const t = fresh(GOOD);
  const lines = ctx(t);
  assert.deepEqual(offGrammar(lines), []);
  assert.ok(lines.some((l) => /^overlay: unaccepted sha=[0-9a-f]{12}$/.test(l)), lines.join("\n"));
  assert.ok(lines.includes("caps: wave=3 saved=none"));
  assert.ok(!lines.some((l) => l.startsWith("bound:")));
  assert.match((await run(["overlay"], t)).out, /not in effect: review it, then accept it/);
});

test("accept is refused from the agent's shell, without a terminal, and without the review token", async () => {
  const t = fresh(GOOD);
  for (const [why, o] of [
    ["marker", { env: { ...t.env, AD_TOOL_SHELL: "1" }, token: TOKEN }],
    ["no tty", { isTTY: () => false, token: TOKEN }],
    ["no token", { token: async () => ({ refused: "no terminal" }) }],
  ]) {
    const r = await run(["overlay", "accept"], t, o);
    assert.equal(r.code, 1, why);
    assert.match(r.out, /own terminal/, why);
    assert.equal(fs.existsSync(acceptedPath(t.root, t.dir)), false, `${why}: nothing accepted`);
    for (const sub of ["forget"]) assert.equal((await run(["overlay", sub], t, o)).code, 1, `${why}: ${sub}`);
  }
});

test("accept → in effect → edit is drift (the accepted copy stays) → re-accept → forget", async () => {
  const t = fresh(GOOD);
  let r = await run(["overlay", "accept"], t, { token: TOKEN });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^overlay: accepted sha=[0-9a-f]{12} \(2026-12-06\)$/m);
  let lines = ctx(t);
  assert.deepEqual(offGrammar(lines), []);
  assert.ok(lines.some((l) => /^overlay: ok sha=[0-9a-f]{12} accepted=2026-12-06 checks=2 bindings=1 roles=reviewer\+tester wave=1 profiles=quality\+default$/.test(l)), lines.join("\n"));
  assert.ok(lines.includes("caps: wave=1 saved=none"));
  assert.ok(lines.includes("profile: default saved=none"), "default is allowed here, so it stays");
  assert.ok(lines.includes("bound: review=team-review"));
  assert.ok(lines.some((l) => l.startsWith("cost build:") && l.includes(" wave=1 ")));
  const show = (await run(["overlay"], t)).out;
  assert.match(show, /check: npm test/);
  assert.match(show, /role reviewer: Check every public function/);
  // The paste block covers the overlay's checks too.
  assert.match((await run(["status", "--allow"], t)).out, /npx tsc --noEmit/);

  // An edit (even one that loosens) is drift: the accepted copy stays in effect.
  write(t, { version: 1, caps: { wave: 3 } });
  lines = ctx(t);
  assert.ok(lines.some((l) => /^overlay: drift sha=[0-9a-f]{12} .* wave=1 /.test(l)), lines.join("\n"));
  assert.ok(lines.includes("caps: wave=1 saved=none"), "the edit didn't loosen anything");
  assert.match((await run(["overlay"], t)).out, /edited since it was accepted/);
  r = await run(["overlay", "accept"], t, { token: TOKEN });
  assert.equal(r.code, 0, r.out);
  assert.ok(ctx(t).some((l) => /^overlay: ok .* checks=0 bindings=0 roles=- wave=3 profiles=-$/.test(l)));
  assert.ok(ctx(t).includes("caps: wave=3 saved=none"));

  // A failing file is never accepted.
  write(t, { version: 1, prove: "auto" });
  r = await run(["overlay", "accept"], t, { token: TOKEN });
  assert.equal(r.code, 1);
  assert.match(r.out, /loosen/);
  assert.equal((await run(["overlay", "lint"], t)).code, 1);

  r = await run(["overlay", "forget"], t, { token: TOKEN });
  assert.equal(r.code, 0, r.out);
  assert.equal(overlayState({ project: t.dir, root: t.root }).state, "unaccepted");
});

test("a tampered accepted copy applies nothing", async () => {
  const t = fresh(GOOD);
  assert.equal((await run(["overlay", "accept"], t, { token: TOKEN })).code, 0);
  const f = acceptedPath(t.root, t.dir);
  const a = JSON.parse(fs.readFileSync(f, "utf8"));
  a.text = a.text.replace('"wave": 1', '"wave": 3');
  fs.writeFileSync(f, JSON.stringify(a));
  const st = overlayState({ project: t.dir, root: t.root });
  assert.equal(st.state, "invalid");
  assert.ok(ctx(t).includes("caps: wave=3 saved=none"));
  assert.match(overlayLine(st), OVERLAY_LINE);
});

// ---------------------------------------------------------------- goldens

test("golden: flows context with an accepted overlay, and flows overlay's own listing", async () => {
  const t = fresh(GOOD);
  assert.equal((await run(["overlay", "accept"], t, { token: TOKEN })).code, 0);
  const lines = ctx(t).filter((l) => !l.startsWith("git-version:") && !l.startsWith("tier "));
  assertGolden("flows/overlay/context.txt", lines.join("\n") + "\n");
  assertGolden("flows/overlay/show.txt", (await run(["overlay"], t)).out + "\n");
  const lint = await run(["overlay", "lint"], fresh({ version: 1, prove: "auto", roles: { reviewer: "Then run git push." } }));
  assertGolden("flows/overlay/lint.txt", lint.out + "\n");
});

// ---------------------------------------------------------------- review fixes

test("accept shows the bytes first and refuses a file changed while the token was asked", async () => {
  const t = fresh(GOOD);
  const swap = async () => (write(t, { version: 1, bindings: { plan: "agent-pick" } }), { token: { test: true } });
  const r = await run(["overlay", "accept"], t, { token: swap });
  assert.equal(r.code, 1);
  assert.match(r.out, /accepting .* \(sha=[0-9a-f]{12}\):/);
  assert.match(r.out, /changed after it was shown/);
  assert.equal(fs.existsSync(acceptedPath(t.root, t.dir)), false);
});

test("a profile outside the list never falls to a cheaper one", () => {
  const user = (name) => ({ profile: { name, saved: "none" }, wave: 3, bound: [] });
  const o = (profiles) => ({ state: "ok", value: { version: 1, profiles } });
  assert.equal(applyOverlay(user("quality"), o(["budget", "default"])).profile.name, "default", "the strongest allowed");
  assert.equal(applyOverlay(user("budget"), o(["quality", "default"])).profile.name, "default", "the nearest at or above");
});

test("an accepted copy made for another project, or with repeated profiles, applies nothing", async () => {
  const a = fresh(GOOD);
  const b = fresh(GOOD);
  assert.equal((await run(["overlay", "accept"], a, { token: TOKEN })).code, 0);
  fs.mkdirSync(path.dirname(acceptedPath(b.root, b.dir)), { recursive: true });
  fs.copyFileSync(acceptedPath(a.root, a.dir), acceptedPath(b.root, b.dir));
  assert.equal(overlayState({ project: b.dir, root: b.root }).state, "invalid");
});

test("L7: overlay accept and forget need the token from the agent's shell; show and lint read", async () => {
  const { verbClass } = await import("../src/hooks/self-protect.mjs");
  for (const s of ["accept", "forget"]) assert.equal(verbClass("ad", ["flows", "overlay", s]).cls, "token", s);
  for (const s of [[], ["lint"]]) assert.equal(verbClass("ad", ["flows", "overlay", ...s]).cls, "read");
});
