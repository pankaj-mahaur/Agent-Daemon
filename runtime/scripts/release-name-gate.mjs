#!/usr/bin/env node
// The release's name gate (MCP launch plan L3, Decision 24). The owner made
// agent-daemon-memory the final name on 28 Nov 2026 (C-L3-NAME closed), so a real
// release under it is the normal path and needs no flag. What stays guarded: every
// name the release ships (package, bin, plugin, MCP server key) is that one name,
// and none is a retired one (RETIRED_NAMES), so a half-done rename can't ship.
// Dry runs too: a dry run is the release minus the publish.
//   node runtime/scripts/release-name-gate.mjs

import path from "node:path";
import { fileURLToPath } from "node:url";
import { FINAL_NAME, PRODUCT, RETIRED_NAMES } from "../src/product.mjs";

export { FINAL_NAME, RETIRED_NAMES };

/** → { ok, message } */
export function nameGate({ product = PRODUCT } = {}) {
  const names = { package: product.package, bin: product.bin, plugin: product.plugin, mcpServerKey: product.mcpServerKey };
  const retired = Object.entries(names).filter(([, n]) => RETIRED_NAMES.includes(n));
  if (retired.length) return { ok: false, message: `retired name in product.mjs: ${retired.map(([k, n]) => `${k} ${n}`).join(", ")}; the release name is ${FINAL_NAME}` };
  const off = Object.entries(names).filter(([, n]) => n !== FINAL_NAME);
  if (off.length) return { ok: false, message: `product.mjs names that aren't ${FINAL_NAME}: ${off.map(([k, n]) => `${k} ${n}`).join(", ")}` };
  return { ok: true, message: `release name: ${FINAL_NAME}` };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = nameGate();
  (r.ok ? console.log : console.error)(r.ok ? r.message : `::error::${r.message}`);
  process.exit(r.ok ? 0 : 1);
}
