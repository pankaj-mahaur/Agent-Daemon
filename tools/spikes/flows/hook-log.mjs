#!/usr/bin/env node
// Hook logger for the flows F0 spikes: appends {label, payload} to the file named in
// SPIKE_HOOK_LOG and, when SPIKE_HOOK_REPLY holds a JSON map {label: reply}, prints
// that reply (a PreToolUse decision, say). A reply may carry "onlyAgents": true to
// answer only calls that have an agent_id. Always exits 0.
import { appendFileSync, readFileSync } from "node:fs";

const label = process.argv[2] ?? "unknown";
let raw = "";
try { raw = readFileSync(0, "utf8"); } catch {}
let payload = null;
try { payload = JSON.parse(raw); } catch { payload = { unparsed: raw.slice(0, 2000) }; }
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^CLAUDE_(PROJECT_DIR|PLUGIN_ROOT|PLUGIN_DATA|CODE_ENTRYPOINT)$/.test(k)));
if (process.env.SPIKE_HOOK_LOG) appendFileSync(process.env.SPIKE_HOOK_LOG, JSON.stringify({ at: new Date().toISOString(), label, env, payload }) + "\n");
let replies = {};
try { replies = JSON.parse(process.env.SPIKE_HOOK_REPLY ?? "{}"); } catch {}
const r = replies[label];
if (r && !(r.onlyAgents && !payload?.agent_id)) {
  const { onlyAgents, ...out } = r;
  process.stdout.write(JSON.stringify(out));
}
process.exit(0);
