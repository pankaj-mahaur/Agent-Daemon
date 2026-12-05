// F1g: the four flows packs (engineering, security, release, frontend; plugin-skills-workflows
// 05 §F1g, FD10). Sources under flows/packs/, built by buildFlowsPacks() into one preview
// marketplace of four plugins. Goldens pin every rendered byte (AD_UPDATE_GOLDEN=1 rewrites them);
// provenance, licence, budget, safety-lint and personal-content checks each fail on a named mutation;
// a real `--target flows-packs` build fails the launch-line release check.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { assertGolden } from "../testkit/golden.mjs";
import { build, FLOWS_PACKS_MARKETPLACE, FLOWS_PACKS_TARGET, TARGETS } from "../scripts/build-host-packages.mjs";
import { checkRelease } from "../scripts/release-flows-check.mjs";
import { BRAND } from "../scripts/check-brand.mjs";
import { PACK_BUDGETS, PACK_NAMES, PACK_PREFIX, checkPack, loadPack, localPersonalTerms, loadPacks, packNotice, personalHits, renderPack } from "../src/flows/packs.mjs";
import { parseFrontmatter } from "../src/flows/sources.mjs";

const PACKS = loadPacks();
const TREES = Object.fromEntries(PACKS.map((p) => [p.name, renderPack(p)]));
const others = (p) => PACKS.filter((o) => o !== p);
const clone = (p) => structuredClone(p);

const EXPECT = {
  engineering: { presets: ["audit-sweep", "refactor", "tidy"], skills: ["final-review", "git-accident-recovery", "git-etiquette", "safe-scripted-edits", "windows-safe-commands", "worktree-lifecycle"], workflows: [] },
  security: { presets: ["server-change"], skills: ["security-advisory-triage", "server-ops-safety", "web-app-security-patterns"], workflows: [] },
  release: { presets: ["ship-it"], skills: ["session-docs-sync"], workflows: ["docs-update"] },
  frontend: { presets: ["figma-page", "ui-build"], skills: ["preview-share"], workflows: [] },
};

test("the four packs carry the planned content (ship is ship-it: the host bundles /ship)", () => {
  assert.deepEqual(PACKS.map((p) => p.name), [...PACK_NAMES]);
  for (const p of PACKS) {
    const ids = (kind) => p.items.filter((i) => i.kind === kind).map((i) => i.id).sort();
    assert.deepEqual({ presets: ids("preset"), skills: ids("skill"), workflows: ids("workflow") }, EXPECT[p.name], p.name);
    assert.equal(p.plugin, `${PACK_PREFIX}${p.name}`);
  }
});

test("goldens: every rendered pack file", () => {
  for (const p of PACKS) {
    for (const [file, text] of Object.entries(TREES[p.name])) assertGolden(`flows/packs/${p.name}/${file}`, text);
    assertGolden(`flows/packs/${p.name}/INDEX`, Object.keys(TREES[p.name]).join("\n"));
    assertGolden(`flows/packs/${p.name}/NOTICE`, packNotice(p, { listed: "agent-daemon-memory flows", version: "0.0.0", repository: "https://example.invalid/repo", copyright: "Copyright (c) test" }));
  }
});

test("every pack passes every check: provenance, licence, names, budgets, safety lint, personal wording", () => {
  for (const p of PACKS) assert.deepEqual(checkPack(p, TREES[p.name], { others: others(p) }), [], p.name);
});

test("presets and workflows are typed (0 in the listing); skills are listed within the per-pack budget", () => {
  for (const p of PACKS) {
    let chars = 0;
    for (const it of p.items) {
      const { front } = parseFrontmatter(TREES[p.name][`skills/${it.id}/SKILL.md`]);
      if (it.kind === "skill") {
        assert.equal(front["disable-model-invocation"], undefined, `${p.name}/${it.id} is listed`);
        chars += front.description.length;
        assert.ok(front.description.length <= PACK_BUDGETS.skillDescChars, `${p.name}/${it.id}`);
      } else {
        assert.equal(front["disable-model-invocation"], true, `${p.name}/${it.id} is typed`);
        assert.ok(front.description.length <= PACK_BUDGETS.typedDescChars, `${p.name}/${it.id}`);
      }
    }
    assert.ok(chars <= PACK_BUDGETS.modelSkillsChars, `${p.name}: ${chars} listed characters`);
  }
});

test("brand lint: no pack text names the vendor engine", () => {
  for (const p of PACKS) for (const [file, text] of Object.entries(TREES[p.name])) assert.doesNotMatch(text, BRAND, `${p.name}/${file}`);
});

test("nothing in a pack pushes, skips hooks or runs the product's own CLI", () => {
  for (const p of PACKS) {
    for (const [file, text] of Object.entries(TREES[p.name])) {
      assert.doesNotMatch(text, /--no-verify/, `${p.name}/${file}`);
      for (const m of text.matchAll(/^\s*(?:`{3,})(\w*)\s*\n([\s\S]*?)^\s*`{3,}/gm)) {
        if (/\bgit\s+(?:-C\s+\S+\s+)?push\b/.test(m[2])) assert.equal(m[1], "print", `${p.name}/${file}: a push outside a print block`);
      }
    }
  }
});

// --- the named mutations ----------------------------------------------------------------------

const mutate = (name, fn) => {
  const p = clone(PACKS.find((x) => x.name === name));
  fn(p);
  return checkPack(p, renderPack(p), { others: others(PACKS.find((x) => x.name === name)) });
};
const rules = (findings) => new Set(findings.map((f) => f.rule));

test("mutation: a missing provenance record, an unknown licence and a blank origin are caught", () => {
  assert.ok(rules(mutate("security", (p) => (p.provenance = p.provenance.slice(1)))).has("provenance"));
  assert.ok(rules(mutate("security", (p) => (p.provenance = p.provenance.slice(1)))).has("provenance"));
  assert.ok(rules(mutate("release", (p) => (p.provenance[0].license = "GPL-3.0"))).has("licence"));
  assert.ok(rules(mutate("release", (p) => (p.provenance[0].from = ""))).has("provenance"));
  assert.ok(rules(mutate("frontend", (p) => { p.provenance[0].origin = "third-party"; delete p.provenance[0].note; })).has("provenance"), "third-party needs a note");
  assert.ok(rules(mutate("frontend", (p) => p.provenance.push({ id: "ghost", kind: "skill", from: "somewhere real", origin: "own", license: "MIT" }))).has("provenance"));
});

test("mutation: a name the host bundles, a duplicate across packs and a bad frontmatter key are caught", () => {
  assert.ok(rules(mutate("release", (p) => { p.items[0].id = "ship"; p.items[0].front.name = "ship"; })).has("name"));
  assert.ok(rules(mutate("security", (p) => { p.items[0].id = "refactor"; p.items[0].front.name = "refactor"; })).has("name"), "same name in another pack");
  assert.ok(rules(mutate("security", (p) => (p.items[0].front.model = "opus"))).has("frontmatter"));
  assert.ok(rules(mutate("security", (p) => (p.plugin = "flow"))).has("plugin-name"));
});

test("mutation: budgets, a push in prose and personal wording are caught", () => {
  assert.ok(rules(mutate("engineering", (p) => (p.items.find((i) => i.kind === "skill").front.description = "x".repeat(PACK_BUDGETS.skillDescChars + 1)))).has("skill-desc-chars"));
  assert.ok(rules(mutate("engineering", (p) => { const sk = clone(p.items.find((i) => i.kind === "skill")); sk.id = sk.front.name = "extra-skill"; sk.front.description = "y".repeat(PACK_BUDGETS.skillDescChars); p.items.push(sk); p.provenance.push({ id: "extra-skill", kind: "skill", from: "a test fixture", origin: "own", license: "MIT" }); })).has("model-skills-chars"));
  assert.ok(rules(mutate("engineering", (p) => (p.items[0].body += "x".repeat(PACK_BUDGETS.fileChars)))).has("file-chars"));
  assert.ok(rules(mutate("release", (p) => (p.items[0].body += "\nThen run `git push origin main`.\n"))).has("push"));
  assert.ok(rules(mutate("release", (p) => (p.items[0].body += "\ngit commit --no-verify\n"))).has("no-verify"));
  assert.ok(rules(mutate("frontend", (p) => (p.items[0].body += "\nHe approves each step.\n"))).has("third-person"));
});

test("personal sweep: structural patterns, and private names from a local list", () => {
  const hit = (text, terms = []) => personalHits("f", text, terms).map((h) => h.rule);
  assert.deepEqual(hit("Open /mnt/d/Program Files/x"), ["machine-path"]);
  assert.deepEqual(hit("see /home/someone/notes"), ["machine-path"]);
  assert.deepEqual(hit("C:\\Users\\someone\\x"), ["machine-path"]);
  assert.deepEqual(hit("ye kaam kardo"), ["hinglish"]);
  assert.deepEqual(hit("नमस्ते"), ["devanagari"]);
  assert.deepEqual(hit("mail someone@corp.io"), ["email-or-handle"]);
  assert.deepEqual(hit("She said so"), ["third-person"]);
  assert.deepEqual(hit("the owner says"), ["third-person"]);
  assert.deepEqual(hit("ssh root@203.0.113.9 is an example"), []);
  assert.deepEqual(hit("connect to 10.0.3.7"), ["ip-or-login"]);
  assert.deepEqual(hit("read ~/.claude/CLAUDE.md"), ["home-claude"]);
  assert.deepEqual(hit("theek hai"), ["hinglish"]);
  assert.throws(() => localPersonalTerms(path.join(os.tmpdir(), "no-such-terms-file")), /ENOENT/);
  assert.deepEqual(localPersonalTerms(""), []);
  assert.deepEqual(hit("ask Acme about it", ["Acme"]), ["term:Acme"]);
  assert.deepEqual(hit("the user commits; you print the push command; a path like C:\\work is generic"), []);
});

test("mutation: personal wording in pack.json metadata is caught", () => {
  assert.ok(rules(mutate("frontend", (p) => (p.provenance[0].note = "dropped his client names"))).has("third-person"));
  assert.ok(rules(mutate("frontend", (p) => (p.description += " see /home/someone/x"))).has("machine-path"));
});

test("every item's provenance is MIT or Apache-2.0 own work or a noted third-party source", () => {
  for (const p of PACKS) for (const r of p.provenance) {
    assert.ok(["MIT", "Apache-2.0"].includes(r.license), `${p.name}/${r.id}`);
    assert.ok(r.origin === "own" || r.note, `${p.name}/${r.id}`);
  }
});

// --- the build --------------------------------------------------------------------------------

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "flows-packs-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
const out = path.join(tmp, "out");
const { version } = build({ out, targets: [FLOWS_PACKS_TARGET] });
const ROOT = path.join(out, FLOWS_PACKS_TARGET);

test("the packs target is on request only, builds alone, and leaves the other targets alone", () => {
  assert.ok(!TARGETS.includes(FLOWS_PACKS_TARGET));
  assert.throws(() => build({ out: path.join(tmp, "o2"), targets: ["claude-code", FLOWS_PACKS_TARGET] }), /builds alone/);
  assert.deepEqual(fs.readdirSync(out).filter((f) => f !== ".agent-daemon-host-build"), [FLOWS_PACKS_TARGET]);
});

test("one marketplace, four plugins, each with manifest, README, LICENSE, NOTICE and its skills", () => {
  const mk = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude-plugin", "marketplace.json"), "utf8"));
  assert.equal(mk.name, FLOWS_PACKS_MARKETPLACE);
  assert.deepEqual(mk.plugins.map((p) => p.name), PACKS.map((p) => p.plugin));
  for (const p of PACKS) {
    const dir = path.join(ROOT, "plugins", p.plugin);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, ".claude-plugin", "plugin.json"), "utf8"));
    assert.equal(manifest.name, p.plugin);
    assert.equal(manifest.license, "MIT");
    assert.equal(manifest.version, version);
    for (const f of ["README.md", "LICENSE", "NOTICE", ".claude-plugin/icon.png"]) assert.ok(fs.existsSync(path.join(dir, f)), `${p.plugin}/${f}`);
    assert.deepEqual(fs.readdirSync(path.join(dir, "skills")).sort(), p.items.map((i) => i.id).sort());
    for (const [file, text] of Object.entries(TREES[p.name])) assert.equal(fs.readFileSync(path.join(dir, file), "utf8"), text);
    const notice = fs.readFileSync(path.join(dir, "NOTICE"), "utf8");
    for (const r of p.provenance) assert.ok(notice.includes(`${r.kind} ${r.id}:`) && notice.includes(r.license), `${p.plugin} NOTICE lists ${r.id}`);
    assert.ok(fs.readdirSync(dir).every((f) => ["README.md", "LICENSE", "NOTICE", "skills", ".claude-plugin"].includes(f)), `${p.plugin}: no code, hooks or servers`);
  }
});

test("the built packs fail a launch-line release check (beta, RC and launch builds)", () => {
  fs.mkdirSync(path.join(out, "npm"), { recursive: true });
  for (const v of ["3.2.1", "3.3.0-beta.1", "3.4.0-rc.1"]) {
    const r = checkRelease({ out, version: v });
    assert.equal(r.ok, false, v);
    for (const p of PACKS) assert.ok(r.hits.some((h) => h.why === "a flows pack plugin (F1g)" && h.where.includes(p.plugin)), `${v}: ${p.plugin}`);
  }
});

test("claude plugin validate passes on each built pack (skipped when the CLI is missing or offline)", (t) => {
  const probe = spawnSync("claude", ["plugin", "validate", path.join(ROOT, "plugins", PACKS[0].plugin)], { encoding: "utf8", env: { ...process.env, HOME: tmp, USERPROFILE: tmp }, timeout: 60000 });
  if (probe.error || probe.status === null) return t.skip("claude CLI not runnable here");
  for (const p of PACKS) {
    const r = spawnSync("claude", ["plugin", "validate", path.join(ROOT, "plugins", p.plugin)], { encoding: "utf8", env: { ...process.env, HOME: tmp, USERPROFILE: tmp }, timeout: 60000 });
    assert.equal(r.status, 0, `${p.plugin}: ${r.stdout}${r.stderr}`);
  }
});
