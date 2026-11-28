#!/usr/bin/env node
// The flows preview release's build (plugin-skills-workflows 05 §F1b; .github/workflows/
// release-flows-preview.yml). Builds the <flows> plugin's preview marketplace tree and its
// release files, and refuses while the launch isn't tagged: flows ships only after the launch
// (release-flows-check.mjs LAUNCH_VERSION; the F1r check fails any launch-line build with flows).
//   node runtime/scripts/release-flows-build.mjs --out <dir> [--allow-before-launch]
// <dir>/hosts/flows   the marketplace tree pushed to the preview marketplace repository
// <dir>/dist/         every file the GitHub pre-release uploads, all listed in SHA256SUMS:
//   agent-daemon-memory-flows-<v>.tgz        the marketplace tree
//   agent-daemon-memory-flows-<v>.cdx.json   its SBOM (CycloneDX 1.5): the plugin, every file
//                                            with its SHA-256, and no dependencies (Node built-ins only)
//   SHA256SUMS
// --allow-before-launch is for tests only: the workflow never passes it.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build, FLOWS_LISTED, FLOWS_PLUGIN, FLOWS_TARGET } from "./build-host-packages.mjs";
import { LAUNCH_VERSION } from "./release-flows-check.mjs";
import { PRODUCT } from "../src/product.mjs";

export const flowsArtifactNames = (v) => [`${PRODUCT.package}-flows-${v}.tgz`, `${PRODUCT.package}-flows-${v}.cdx.json`, "SHA256SUMS"];

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

/** CycloneDX 1.5 for the plugin tree: no dependencies, every file hashed. */
export function flowsSbom(treeDir, version, { now = new Date() } = {}) {
  const files = fs.readdirSync(treeDir, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(treeDir, f)).isFile()).sort();
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: `urn:uuid:${crypto.randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: now.toISOString(),
      component: { type: "application", "bom-ref": `${FLOWS_PLUGIN}@${version}`, name: FLOWS_LISTED, version, licenses: [{ license: { id: "MIT" } }] },
    },
    components: files.map((f) => ({ type: "file", name: f.replaceAll("\\", "/"), hashes: [{ alg: "SHA-256", content: sha256(fs.readFileSync(path.join(treeDir, f))) }] })),
    dependencies: [{ ref: `${FLOWS_PLUGIN}@${version}`, dependsOn: [] }],
  };
}

export function buildRelease({ out, allowBeforeLaunch = false, launchVersion = LAUNCH_VERSION }) {
  if (!launchVersion && !allowBeforeLaunch) throw new Error("flows ships only after the launch tag: set LAUNCH_VERSION in release-flows-check.mjs first");
  const hosts = path.join(out, "hosts");
  const dist = path.join(out, "dist");
  const { version } = build({ out: hosts, targets: [FLOWS_TARGET] });
  fs.mkdirSync(dist, { recursive: true });
  const [tgz, cdx] = flowsArtifactNames(version);
  const tar = spawnSync("tar", ["-czf", path.join(dist, tgz), "-C", hosts, "flows"], { stdio: ["ignore", "ignore", "pipe"] });
  if (tar.status !== 0) throw new Error(`tar failed: ${tar.stderr}`);
  fs.writeFileSync(path.join(dist, cdx), JSON.stringify(flowsSbom(path.join(hosts, "flows"), version), null, 2) + "\n");
  const sums = [tgz, cdx].map((f) => `${sha256(fs.readFileSync(path.join(dist, f)))}  ${f}`).join("\n") + "\n";
  fs.writeFileSync(path.join(dist, "SHA256SUMS"), sums);
  return { version, dist, tree: path.join(hosts, "flows") };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf("--out");
  try {
    if (i < 0 || !process.argv[i + 1]) throw new Error("--out <dir> is required");
    const r = buildRelease({ out: path.resolve(process.argv[i + 1]), allowBeforeLaunch: process.argv.includes("--allow-before-launch") });
    console.log(`flows preview ${r.version}: ${r.dist}`);
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `version=${r.version}\n`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
