// F1a: the tier rule as a pure function (plugin-skills-workflows 02 §1.1, 03 §3, FD45).
// The host sends a per-call `opus` from a Sonnet session as Opus (S-TIER), so these
// properties are the only ceiling the workflow path has.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { checkTable, effectiveFamily, EXTRA_FAMILIES, familyOf, resolveCall, tierTable } from "../src/flows/tiers.mjs";

const TABLE = checkTable(JSON.parse(fs.readFileSync(new URL("../../flows/tiers.json", import.meta.url), "utf8")));
const FAMILIES = [...TABLE.families, ...EXTRA_FAMILIES];
const KNOWN = TABLE.families;
const rank = (f) => KNOWN.indexOf(f);
const effortRank = (e, sessionEffort = 1.5) => (e === null ? sessionEffort : TABLE.efforts.indexOf(e));
const sessionOf = (family, role) => (family === "opusplan" ? (role === "planner" ? "opus" : "sonnet") : family);

test("no role runs above the session's model outside `quality`", () => {
  for (const profile of ["default", "budget", "inherit"]) {
    for (const family of KNOWN.concat("opusplan")) {
      for (const role of TABLE.roles) {
        const call = resolveCall(TABLE, { family, profile, role });
        const used = effectiveFamily(family, role, call);
        assert.ok(rank(used) <= rank(sessionOf(family, role)), `${profile}/${family}/${role} runs on ${used}`);
      }
    }
  }
});

test("a Sonnet session never passes opus (or sonnet) per call by default", () => {
  for (const role of TABLE.roles) {
    const { model } = resolveCall(TABLE, { family: "sonnet", profile: "default", role });
    assert.ok(model === null || model === "haiku", `default/sonnet/${role} passed ${model}`);
  }
});

test("`quality` is never below `default`, in model or effort, and its deep roles are never below the session", () => {
  for (const family of FAMILIES) {
    for (const role of TABLE.roles) {
      const d = resolveCall(TABLE, { family, profile: "default", role });
      const q = resolveCall(TABLE, { family, profile: "quality", role });
      assert.ok(effortRank(q.effort) >= effortRank(d.effort), `${family}/${role} effort ${q.effort} < ${d.effort}`);
      if (family === "unknown") {
        assert.ok(q.model === null || q.model === "haiku", `unknown/${role} got ${q.model}`);
        if (d.model === null) assert.equal(q.model, null, `unknown/${role}: quality went below the session`);
        continue;
      }
      const dq = effectiveFamily(family, role, d);
      const qq = effectiveFamily(family, role, q);
      assert.ok(rank(qq) >= rank(dq), `${family}/${role}: quality ${qq} < default ${dq}`);
      const tier = TABLE.profiles.quality[role === "implementer-skills" ? "implementer" : role];
      if (tier === "deep" || tier === "max") assert.ok(rank(qq) >= rank(sessionOf(family, role)), `${family}/${role} below the session`);
    }
  }
});

test("the table's rows (02 §1.1)", () => {
  const r = (family, role, profile = "default") => resolveCall(TABLE, { family, profile, role });
  assert.deepEqual(r("haiku", "tester"), { model: null, effort: "low" });
  assert.deepEqual(r("sonnet", "tester"), { model: "haiku", effort: "low" });
  assert.deepEqual(r("opus", "implementer"), { model: null, effort: "medium" });
  assert.deepEqual(r("fable", "reviewer"), { model: null, effort: "high" });
  assert.deepEqual(r("sonnet", "planner", "quality"), { model: "opus", effort: "xhigh" });
  assert.deepEqual(r("haiku", "reviewer", "quality"), { model: "opus", effort: "high" });
  assert.deepEqual(r("opus", "planner", "quality"), { model: null, effort: "xhigh" }, "equal to the session: pass no model");
  assert.deepEqual(r("fable", "implementer", "quality"), { model: null, effort: "high" }, "above Opus: the session's own");
  assert.deepEqual(r("opusplan", "planner"), { model: "opus", effort: "high" }, "opusplan plans on Opus");
  assert.deepEqual(r("opusplan", "implementer"), { model: null, effort: "medium" });
  assert.deepEqual(r("unknown", "scout"), { model: "haiku", effort: "low" });
  assert.deepEqual(r("unknown", "planner", "quality"), { model: null, effort: "xhigh" }, "unknown: only effort changes");
  assert.deepEqual(r("sonnet", "reviewer", "inherit"), { model: null, effort: null });
  assert.deepEqual(r("sonnet", "implementer-skills"), r("sonnet", "implementer"));
  assert.deepEqual(r("sonnet", "implementer", "budget"), { model: null, effort: "medium" }, "budget never puts the implementer on fast");
});

test("a step may lower its role's tier, never raise it", () => {
  assert.deepEqual(resolveCall(TABLE, { family: "sonnet", profile: "default", role: "reviewer", tier: "fast" }), { model: "haiku", effort: "low" });
  assert.throws(() => resolveCall(TABLE, { family: "sonnet", profile: "default", role: "tester", tier: "deep" }), /never raise/);
  assert.throws(() => resolveCall(TABLE, { family: "sonnet", profile: "default", role: "tester", tier: "max" }), /never raise/);
});

test("unknown profile, role or family", () => {
  assert.throws(() => resolveCall(TABLE, { family: "sonnet", profile: "turbo", role: "tester" }), /unknown profile/);
  assert.throws(() => resolveCall(TABLE, { family: "sonnet", profile: "default", role: "boss" }), /unknown role/);
  assert.deepEqual(resolveCall(TABLE, { family: "gpt", profile: "quality", role: "planner" }), { model: null, effort: "xhigh" });
});

test("familyOf: [1m], opusplan, full ids, Bedrock and Vertex", () => {
  const cases = {
    "sonnet": "sonnet", "opus[1m]": "opus", "claude-opus-5-5": "opus", "claude-sonnet-5-5[1m]": "sonnet",
    "claude-haiku-5-5": "haiku", "claude-fable-5-2": "fable", "opusplan": "opusplan", "OPUS": "opus",
    "us.anthropic.claude-sonnet-5-5-v1:0": "unknown", "anthropic.claude-opus-5-5": "unknown",
    "claude-sonnet-5-5@20261101": "unknown", "arn:aws:bedrock:x": "unknown", "": "unknown", "gpt-5": "unknown",
    "claude-opusx": "unknown",
  };
  for (const [id, want] of Object.entries(cases)) assert.equal(familyOf(id), want, id);
  assert.equal(familyOf(null), "unknown");
});

test("tierTable covers every family and role", () => {
  const t = tierTable(TABLE, "default");
  assert.deepEqual(Object.keys(t), FAMILIES);
  for (const f of FAMILIES) assert.deepEqual(Object.keys(t[f]), TABLE.roles);
});

test("checkTable refuses a broken table", () => {
  const bad = structuredClone(TABLE);
  delete bad.profiles.quality.planner;
  assert.throws(() => checkTable(bad), /quality: role planner/);
  const order = structuredClone(TABLE);
  order.families = ["sonnet", "haiku", "opus", "fable"];
  assert.throws(() => checkTable(order), /families/);
});
