// Fail-open (28 Nov 2026): ad's rules check never raises its Claude Code tool.before entry
// to onFailure "block" any more. A 3.2.0 install left it raised (onFailure "block",
// timeout 10) with the values before the raise in the ledger item's `orig`: setup, repair
// and the rule switch put those back exactly, with no token, and uninstall still restores
// the file byte for byte. Temp homes and roots only.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { makeContext, uninstall } = await import("agent-daemon-memory/src/memory-install/install.mjs");
const S = await import("agent-daemon-memory/src/memory-install/setup.mjs");
const W = await import("agent-daemon-memory/src/memory-install/rule-switch.mjs");
const { readLedger2, openLedger2ForWrite, writeLedger2 } = await import("agent-daemon-memory/src/memory-install/ledger2.mjs");
const { writeGuards } = await import("agent-daemon-memory/src/hooks/guards.mjs");
const { PRODUCT } = await import("agent-daemon-memory/src/product.mjs");
const { rulesChecks } = await import("agent-daemon-memory/src/memory-install/doctor-rules.mjs");
const { testReviewToken } = await import("../testkit/memory-trust.mjs");
const TOKEN = testReviewToken();

const made = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const PLUGIN_KEY = `${PRODUCT.plugin}@${PRODUCT.marketplace}`;
const RULE = { id: 1, kind: "command", decision: "deny", reason: "x", scope: "project", project: "p1", rule: { type: "literal", text: "rm -rf build" } };
const ENV_READ = { id: 2, kind: "command", decision: "ask", reason: "starter safety policy", scope: "all", project: "policy", rule: { type: "policy", family: "env-read" } };
const count = (global, projects) => global.length + Object.values(projects).reduce((n, p) => n + p.rules.length, 0);
const snapshot = (root, { global = [], projects = {} } = {}) => writeGuards({ projects, global: { rules: global }, ruleCount: count(global, projects) }, { root });
const p1 = (rules) => ({ p1: { roots: ["/work/shop-app"], paused: false, rules } });

/** A fake home with ad set up in Claude Code (the plugin on, so tool.before is written). */
async function home({ settings = {} } = {}) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "ad-failopen-home-"));
  made.push(h);
  fs.mkdirSync(path.join(h, ".claude"), { recursive: true });
  const file = path.join(h, ".claude", "settings.json");
  fs.writeFileSync(file, JSON.stringify({ ...settings, enabledPlugins: { [PLUGIN_KEY]: true } }, null, 2) + "\n");
  const userText = fs.readFileSync(file, "utf8");
  const env = { HOME: h, USERPROFILE: h, CLAUDE_CONFIG_DIR: path.join(h, ".claude"), AD_ROOT: path.join(h, ".agent-daemon"), PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
  const lines = [];
  const ctx = makeContext({ env, home: h, root: env.AD_ROOT, viaLauncher: false, resolve: () => null, out: (l) => lines.push(String(l)), isTTY: () => true, claudeVersion: async () => "2.1.319", lockWaitMs: 50 });
  assert.equal(await S.setup({ ctx, hosts: ["claude-code"] }), 0, lines.join("\n"));
  const text = () => fs.readFileSync(file, "utf8");
  const entry = () => {
    for (const g of JSON.parse(text()).hooks?.PreToolUse ?? []) for (const x of g.hooks ?? []) if (x.args?.includes("tool.before")) return { group: g, handler: x };
    return null;
  };
  return { h, env, ctx, root: env.AD_ROOT, file, text, entry, lines, userText };
}

const itemOf = (root) => readLedger2(root).items.find((i) => i.host === "claude-code" && i.locator?.event === "tool.before");

/**
 * What 3.2.0's rule switch left behind: the entry raised in the settings file (onFailure
 * "block", timeout 10, Read added when asked) through the same JSONC writer, and the values
 * before the raise as `orig` in the ledger item, written first as 3.2.0 did.
 */
async function legacyRaise(t, { read = false, timeout = 10 } = {}) {
  const p = S.parseSettings(t.text());
  const item = itemOf(t.root);
  const [f] = S.locateHook(p.root, item.locator);
  const h = f.handler;
  const at = ["hooks", item.locator.hostEvent, f.gi];
  const opened = openLedger2ForWrite(t.root);
  const it = opened.ledger.items.find((i) => i.id === item.id);
  it.orig = { onFailure: h.onFailure ?? null, timeout: h.timeout ?? null, matcher: f.matcher ?? null, had: { onFailure: "onFailure" in h, timeout: "timeout" in h, matcher: f.matcher !== null }, ...(read ? { readAdded: true } : {}) };
  await writeLedger2(t.root, opened.ledger);
  const ops = [
    { path: [...at, "hooks", f.hi, "onFailure"], value: "block" },
    { path: [...at, "hooks", f.hi, "timeout"], value: timeout },
    ...(read ? [{ path: [...at, "matcher"], value: `${f.matcher}|Read` }] : []),
  ];
  fs.writeFileSync(t.file, p.bom + S.applyOps(p.body, ops).text);
}

test("upgrade: setup puts a 3.2.0-raised entry back exactly, with rules in force and no token", async () => {
  const t = await home();
  const pristine = t.text();
  snapshot(t.root, { projects: p1([RULE]) });
  await legacyRaise(t);
  assert.equal(t.entry().handler.onFailure, "block", "fixture: raised as 3.2.0 left it");
  assert.equal(await S.setup({ ctx: t.ctx, hosts: ["claude-code"] }), 0, t.lines.join("\n"));
  assert.equal(t.text(), pristine, "the values before the raise, byte for byte");
  assert.equal(itemOf(t.root).orig, undefined, "nothing left to put back");
  assert.doesNotMatch(t.text(), /"block"/);
});

test("upgrade: the rule switch restores it with no token and no rules, and says it changed", async () => {
  const t = await home();
  const pristine = t.text();
  await legacyRaise(t);
  const r = await W.applyRuleSwitch({ ctx: t.ctx });
  assert.equal(r.changed, true, JSON.stringify(r));
  assert.equal(r.pendingLower, false);
  assert.equal(t.text(), pristine);
  assert.equal(itemOf(t.root).orig, undefined);
  assert.equal((await W.applyRuleSwitch({ ctx: t.ctx })).changed, false, "again: nothing to do");
});

test("upgrade with an .env rule in force: onFailure and timeout go back, Read stays (and only the token takes it out)", async () => {
  const t = await home();
  const pristine = t.text();
  snapshot(t.root, { global: [ENV_READ] });
  await legacyRaise(t, { read: true });
  const m = t.entry().group.matcher;
  await W.applyRuleSwitch({ ctx: t.ctx });
  const e = t.entry();
  assert.equal(e.group.matcher, m, "Read still checked");
  assert.equal(e.handler.onFailure, "continue");
  assert.equal(e.handler.timeout, 5);
  const orig = itemOf(t.root).orig;
  assert.equal(orig.readAdded, true);
  assert.ok(!("onFailure" in orig) && !("timeout" in orig), JSON.stringify(orig));
  snapshot(t.root, {});
  const tokenless = await W.applyRuleSwitch({ ctx: t.ctx });
  assert.equal(tokenless.pendingLower, true);
  assert.equal(t.entry().group.matcher, m, "no token: Read stays");
  await W.applyRuleSwitch({ ctx: t.ctx, token: TOKEN });
  assert.equal(t.text(), pristine, "byte for byte once Read is out too");
  assert.equal(itemOf(t.root).orig, undefined);
});

test("upgrade: a timeout the user changed while raised keeps their value; onFailure still goes back", async () => {
  const t = await home();
  await legacyRaise(t, { timeout: 30 });
  await W.applyRuleSwitch({ ctx: t.ctx });
  assert.equal(t.entry().handler.onFailure, "continue");
  assert.equal(t.entry().handler.timeout, 30);
  assert.equal(itemOf(t.root).orig, undefined);
});

test("no path raises the entry: the first rule, an .env rule and a setup while rules exist leave onFailure continue and timeout 5", async () => {
  const t = await home();
  snapshot(t.root, { projects: p1([RULE]), global: [ENV_READ] });
  await W.switchAfterRules({ root: t.root, token: TOKEN });
  await W.applyRuleSwitch({ ctx: t.ctx });
  assert.equal(await S.setup({ ctx: t.ctx, hosts: ["claude-code"] }), 0, t.lines.join("\n"));
  const e = t.entry();
  assert.equal(e.handler.onFailure, "continue");
  assert.equal(e.handler.timeout, 5);
  assert.match(e.group.matcher, /\|Read$/, "the .env rule still adds Read");
  assert.doesNotMatch(t.text(), /"block"/);
});

test("uninstall from a 3.2.0-raised state (no setup since) leaves the user's file byte for byte", async () => {
  const t = await home();
  await legacyRaise(t);
  assert.equal(await uninstall({ ctx: t.ctx }), 0, t.lines.join("\n"));
  assert.equal(t.text(), t.userText);
});

test("doctor: a 3.2.0-raised entry is a failing rules.switch row that names repair; once restored the row passes and says fail-open", async () => {
  const t = await home();
  snapshot(t.root, { projects: p1([RULE]) });
  await legacyRaise(t);
  const row = async () => (await rulesChecks(t.ctx, { openStore: async () => null })).find((r) => r.code === "rules.switch");
  const before = await row();
  assert.equal(before.ok, false, JSON.stringify(before));
  assert.match(before.note, /repair/);
  await S.setup({ ctx: t.ctx, hosts: ["claude-code"] });
  const now = await row();
  assert.equal(now.ok, true, JSON.stringify(now));
  assert.match(now.note, /fails open/);
});
