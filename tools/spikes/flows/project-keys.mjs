#!/usr/bin/env node
// Prints the memory product's hook project keys for each cwd given. Run it only with
// HOME and AD_ROOT pointing at a sandbox (the spike scenarios do): it opens the store.
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

if (!process.env.AD_ROOT || !process.env.AD_ROOT.startsWith(process.env.SPIKE_ROOT ?? "/var/tmp/ad-flows-spikes")) {
  console.error("refusing: AD_ROOT must be under the spike root");
  process.exit(2);
}
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const { hookProjectKeys } = await import(pathToFileURL(path.join(REPO, "runtime/src/memory/scope.mjs")).href);
for (const cwd of process.argv.slice(2)) console.log(JSON.stringify({ cwd, keys: await hookProjectKeys(cwd).catch((e) => `error ${e.message}`) }));
