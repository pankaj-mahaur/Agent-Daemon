// F1b: release-flows-preview.yml and its build (plugin-skills-workflows 05 §F1b): dispatch only,
// a dry run by default, its own deploy key and environment, a pre-release that never takes
// "Latest", SHA256SUMS and an SBOM, no npm publish, nothing of the memory release; the build
// refuses before the launch is tagged.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { buildRelease, flowsArtifactNames } from "../scripts/release-flows-build.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// CRLF checkouts (core.autocrlf=true, Windows CI) read as LF here.
const readText = (...p) => fs.readFileSync(path.join(REPO, ...p), "utf8").replace(/\r\n/g, "\n");
const WF = readText(".github", "workflows", "release-flows-preview.yml");
const MEMORY_WF = readText(".github", "workflows", "release-memory.yml");

test("the workflow is dispatch-only, a dry run by default, with its own key, environment and a pre-release", () => {
  const on = WF.slice(WF.indexOf("\non:"), WF.indexOf("\npermissions:"));
  assert.match(on, /workflow_dispatch:/);
  assert.doesNotMatch(on, /\b(push|pull_request|schedule|release|workflow_run|repository_dispatch):/);
  assert.match(on, /dry_run:[\s\S]*default: true/);
  assert.match(WF, /secrets\.FLOWS_PREVIEW_DEPLOY_KEY/);
  assert.match(WF, /vars\.FLOWS_PREVIEW_REPO/);
  assert.match(WF, /environment: release-flows-preview/);
  assert.doesNotMatch(WF, /secrets\.(PRODUCT|MARKETPLACE|GEMINI)_DEPLOY_KEY|NPM_TOKEN|npm publish/);
  assert.match(WF, /gh release create "flows-preview-v\$V"[^\n]*--prerelease --latest=false/);
  assert.match(WF, /sha256sum --check --strict SHA256SUMS/);
  assert.match(WF, /release-flows-build\.mjs --out/);
  assert.doesNotMatch(WF, /--allow-before-launch/);
  assert.match(WF, /claude plugin validate/);
  assert.match(WF, /^permissions:\n  contents: read/m);
});

test("the memory release never builds the flows target", () => {
  assert.doesNotMatch(MEMORY_WF, /--target flows|release-flows-build|FLOWS_PREVIEW/);
});

test("the build refuses before the launch tag; with the test switch it makes the tree, SBOM and SHA256SUMS", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "flows-release-"));
  try {
    assert.throws(() => buildRelease({ out, launchVersion: null }), /only after the launch tag/);
    const r = buildRelease({ out, allowBeforeLaunch: true, launchVersion: null });
    const names = flowsArtifactNames(r.version);
    assert.deepEqual(fs.readdirSync(r.dist).sort(), [...names].sort());
    const sums = fs.readFileSync(path.join(r.dist, "SHA256SUMS"), "utf8").trim().split("\n");
    for (const line of sums) {
      const [h, f] = line.split(/\s+/);
      assert.equal(h, crypto.createHash("sha256").update(fs.readFileSync(path.join(r.dist, f))).digest("hex"), f);
    }
    const sbom = JSON.parse(fs.readFileSync(path.join(r.dist, names[1]), "utf8"));
    assert.equal(sbom.bomFormat, "CycloneDX");
    assert.equal(sbom.metadata.component.version, r.version);
    assert.ok(sbom.components.some((c) => c.name === "plugins/flow/server/flows.mjs"));
    assert.deepEqual(sbom.dependencies[0].dependsOn, []);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
