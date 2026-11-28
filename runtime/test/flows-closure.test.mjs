// F1a closure (plugin-skills-workflows 05 §F1a, 03 §10): server/flows.mjs and everything it
// imports open no network, carry no brand-zone code, run no git write and never spawn git
// bare; git goes through safe-spawn with a read-only allow-list. Also: the tier table the
// server carries matches flows/tiers.json.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import TIERS from "../src/flows/tiers-data.mjs";
import { READ_ONLY_GIT } from "../src/flows/context.mjs";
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
  assert.deepEqual(CLOSURE, ["ad-root.mjs", "flows/context.mjs", "flows/server.mjs", "flows/tiers-data.mjs", "flows/tiers.mjs", "safe-spawn.mjs"]);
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
  assert.ok(subs.length >= 5, "found the git calls");
  for (const s of subs) assert.ok(READ_ONLY_GIT.includes(s), `git ${s} isn't read-only`);
  assert.match(ctx, /"--no-optional-locks", "-c", "core\.fsmonitor=false"/);
});

test("no flows module spawns git bare, opens the network or writes files from the server path", () => {
  for (const f of fs.readdirSync(FLOWS).filter((f) => f.endsWith(".mjs"))) {
    const code = stripComments(fs.readFileSync(path.join(FLOWS, f), "utf8"));
    assert.doesNotMatch(code, /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)\s*\(\s*["'`]git\b/, `${f}: bare spawn of git`);
    assert.doesNotMatch(code, /["']node:(?:http|https|http2|net|tls|dgram|dns)["']|\bfetch\s*\(/, `${f}: network`);
    if (CLOSURE.includes(`flows/${f}`)) assert.doesNotMatch(code, /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|mkdir|mkdirSync|rename|renameSync|unlink|unlinkSync|rmSync|rm|copyFile|copyFileSync|symlink|symlinkSync|truncate|createWriteStream)\s*\(/, `${f}: writes files`);
  }
});

test("tiers-data.mjs matches flows/tiers.json", () => {
  const json = JSON.parse(fs.readFileSync(path.join(SRC, "..", "..", "flows", "tiers.json"), "utf8"));
  delete json.$comment;
  assert.deepEqual(JSON.parse(JSON.stringify(TIERS)), json, "regenerate src/flows/tiers-data.mjs from flows/tiers.json");
});
