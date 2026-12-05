// F1e packaging: `flows setup --host codex` and a profile change work from the built memory
// package, with no repo flows/ folder on the path (the sources ship as codex-sources-data.mjs,
// which the package closure follows). And the data module stays equal to the sources.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadSources } from "../src/flows/sources.mjs";
import { codexDataModule, loadCodexParts } from "../src/flows/render-codex.mjs";

const RUNTIME = path.resolve(import.meta.dirname, "..");
const DATA_FILE = path.join(RUNTIME, "src", "flows", "codex-sources-data.mjs");

test("codex-sources-data.mjs matches flows/ (AD_UPDATE_GOLDEN=1 rewrites it)", () => {
  const want = codexDataModule(loadSources(), loadCodexParts());
  if (process.env.AD_UPDATE_GOLDEN === "1") fs.writeFileSync(DATA_FILE, want);
  assert.equal(fs.readFileSync(DATA_FILE, "utf8").replace(/\r\n/g, "\n"), want, "regenerate src/flows/codex-sources-data.mjs (AD_UPDATE_GOLDEN=1)");
});

test("setup, a profile change and uninstall run from the built package without the repo's flows/", async () => {
  const { build } = await import("../scripts/build-memory-package.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flows-cx-pkg-"));
  const out = path.join(dir, "pkg");
  build({ out });
  // The package's own npm dependencies, as an install would have them; nothing else of the repo.
  fs.symlinkSync(path.join(RUNTIME, "node_modules"), path.join(out, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  const dist = path.join(out, "dist", "src", "flows");
  assert.ok(fs.existsSync(path.join(dist, "codex-sources-data.mjs")), "the data module ships");
  // No flows/ where sources.mjs would look (dist/src/flows/../../../flows), nor anywhere above.
  assert.equal(fs.existsSync(path.resolve(dist, "..", "..", "..", "flows")), false);

  const home = path.join(dir, "home");
  const codex = path.join(home, ".codex");
  const root = path.join(home, ".agent-daemon");
  fs.mkdirSync(codex, { recursive: true });
  fs.writeFileSync(path.join(codex, "config.toml"), 'model = "x"\n');
  const ctx = { home, env: { HOME: home, CODEX_HOME: codex }, root, version: "test", display: (p) => p };
  const host = await import(pathToFileURL(path.join(dist, "codex-host.mjs")).href);

  const s = await host.setupCodex(ctx);
  assert.equal(s.code, 0, s.lines.join("\n"));
  const build1 = fs.readFileSync(path.join(codex, "skills", "flow-build", "SKILL.md"), "utf8");
  assert.match(build1, /flows context --host codex/);
  assert.match(build1, /\| planner \| deep \| high \|/);
  assert.ok(fs.existsSync(path.join(codex, "agents", "flow-planner.toml")));

  fs.mkdirSync(path.join(root, "flows"), { recursive: true });
  fs.writeFileSync(path.join(root, "flows", "config.json"), JSON.stringify({ profile: { value: "budget", saved: "2026-12-05T00:00:00.000Z" } }));
  const s2 = await host.setupCodex(ctx);
  assert.match(s2.lines.join("\n"), /profile budget/);
  assert.match(fs.readFileSync(path.join(codex, "skills", "flow-build", "SKILL.md"), "utf8"), /\| planner \| balanced \| medium \|/);

  const u = await host.uninstallCodex(ctx);
  assert.equal(u.code, 0, u.lines.join("\n"));
  assert.deepEqual(fs.readdirSync(codex), ["config.toml"]);
});
