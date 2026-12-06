// F1a/F1b closure (plugin-skills-workflows 05 §F1a, §F1b, 03 §2.1, §10): server/flows.mjs and
// everything it imports open no network, carry no brand-zone code and never spawn git bare; git
// goes through git.mjs (safe-spawn, hardened flags) with a read-only allow-list, except
// apply.mjs (bin/flows-apply, O18), the one module whose git calls may write. Files are written
// only by guard.mjs (its logs), state.mjs (run state) and apply.mjs (the user's files on Apply).
// Also: the tier table the server carries matches flows/tiers.json.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import TIERS from "../src/flows/tiers-data.mjs";
import { READ_ONLY_GIT } from "../src/flows/context.mjs";
import { GIT_READ_ONLY, GIT_APPLY_WRITES } from "../src/flows/git.mjs";
import { BRAND } from "../scripts/check-brand.mjs";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const FLOWS = path.join(SRC, "flows");
const ENTRY = path.join(FLOWS, "server.mjs");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");

/** The static and dynamic relative-import closure of a module. */
function closure(entry) {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = stripComments(fs.readFileSync(file, "utf8"));
    for (const m of code.matchAll(/(?:\bimport\s+(?:[\w*{}\s,]+\s+from\s+)?|\bimport\s*\(\s*|\bexport\s+[\w*{}\s,]+\s+from\s+)["']([^"']+)["']/g)) {
      const spec = m[1];
      if (spec.startsWith(".")) visit(path.resolve(path.dirname(file), spec));
      else assert.match(spec, /^node:/, `${path.relative(SRC, file)} imports a package: ${spec}`);
    }
  };
  visit(entry);
  return [...seen].map((f) => path.relative(SRC, f).replaceAll("\\", "/")).sort();
}

const CLOSURE = closure(ENTRY);

test("the server's closure is exactly these files", () => {
  assert.deepEqual(CLOSURE, ["ad-root.mjs", "flows/apply.mjs", "flows/bash-screen.mjs", "flows/context.mjs", "flows/git.mjs", "flows/guard.mjs", "flows/measured.mjs", "flows/overlay-state.mjs", "flows/paste-block.mjs", "flows/server.mjs", "flows/state.mjs", "flows/templates.mjs", "flows/tiers-data.mjs", "flows/tiers.mjs", "flows/transcripts.mjs", "flows/verify.mjs", "safe-spawn.mjs"]);
});

test("closure: no network, no brand-zone code", () => {
  for (const rel of CLOSURE) {
    const raw = fs.readFileSync(path.join(SRC, rel), "utf8");
    const code = stripComments(raw);
    assert.doesNotMatch(code, /["']node:(?:http|https|http2|net|tls|dgram|dns)["']/, `${rel}: a network module`);
    assert.doesNotMatch(code, /\bfetch\s*\(|\bWebSocket\b|\bXMLHttpRequest\b|\bEventSource\b/, `${rel}: a network call`);
    assert.doesNotMatch(code, /engine\//, `${rel}: imports from the engine`);
    assert.doesNotMatch(raw, BRAND, `${rel}: the brand word`);
  }
});

test("closure: git only through safe-spawn, read-only subcommands only, never a bare spawn of git", () => {
  for (const rel of CLOSURE) {
    const code = stripComments(fs.readFileSync(path.join(SRC, rel), "utf8"));
    if (rel !== "safe-spawn.mjs") {
      assert.doesNotMatch(code, /["']node:child_process["']/, `${rel}: spawns on its own`);
      assert.doesNotMatch(code, /(?<![.\w])(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\s*\(/, `${rel}: a raw spawn`);
    }
  }
  const ctx = stripComments(fs.readFileSync(path.join(FLOWS, "context.mjs"), "utf8"));
  const subs = [...ctx.matchAll(/\bgit\(\s*\[\s*"([\w-]+)"/g)].map((m) => m[1]);
  assert.ok(subs.length >= 4, "found the git calls");
  for (const s of subs) assert.ok(READ_ONLY_GIT.includes(s), `git ${s} isn't read-only`);
  const g = stripComments(fs.readFileSync(path.join(FLOWS, "git.mjs"), "utf8"));
  assert.match(g, /"--no-optional-locks", "-c", "core\.fsmonitor=false"/);
  assert.match(ctx, /gitRunner as sharedRunner/, "context runs git through git.mjs");
});

test("closure: git writes only in apply.mjs; every other module's git calls are read-only", () => {
  for (const rel of CLOSURE.filter((r) => r.startsWith("flows/"))) {
    const code = stripComments(fs.readFileSync(path.join(SRC, rel), "utf8"));
    const subs = [...code.matchAll(/\b(?:git|must\(\s*git\s*,)\s*\(?\s*\[\s*"([\w-]+)"/g)].map((m) => m[1]);
    const ok = rel === "flows/apply.mjs" ? [...GIT_READ_ONLY, ...GIT_APPLY_WRITES] : GIT_READ_ONLY;
    for (const sub of subs) assert.ok(ok.includes(sub), `${rel}: git ${sub}`);
    if (rel !== "flows/apply.mjs") assert.doesNotMatch(code, /GIT_APPLY_WRITES\s*\]/, `${rel}: asks for git writes`);
  }
});

/** The modules that may write files, and why (03 §2.1): logs, run state, Apply. */
const WRITERS = ["guard.mjs", "state.mjs", "apply.mjs"];

test("no flows module spawns git bare, opens the network or writes files from the server path", () => {
  for (const f of fs.readdirSync(FLOWS).filter((f) => f.endsWith(".mjs"))) {
    const code = stripComments(fs.readFileSync(path.join(FLOWS, f), "utf8"));
    assert.doesNotMatch(code, /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)\s*\(\s*["'`]git\b/, `${f}: bare spawn of git`);
    assert.doesNotMatch(code, /["']node:(?:http|https|http2|net|tls|dgram|dns)["']|\bfetch\s*\(/, `${f}: network`);
    if (CLOSURE.includes(`flows/${f}`) && !WRITERS.includes(f)) assert.doesNotMatch(code, /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|mkdir|mkdirSync|rename|renameSync|unlink|unlinkSync|rmSync|rm|copyFile|copyFileSync|symlink|symlinkSync|truncate|createWriteStream)\s*\(/, `${f}: writes files`);
  }
});

test("tiers-data.mjs matches flows/tiers.json", () => {
  const json = JSON.parse(fs.readFileSync(path.join(SRC, "..", "..", "flows", "tiers.json"), "utf8"));
  delete json.$comment;
  assert.deepEqual(JSON.parse(JSON.stringify(TIERS)), json, "regenerate src/flows/tiers-data.mjs from flows/tiers.json");
});
