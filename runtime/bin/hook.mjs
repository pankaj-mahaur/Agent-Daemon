#!/usr/bin/env node
// ad's hook entry point. The dispatcher lives in agent-daemon-memory; this file stays
// so the hook commands `ad init` wrote (node <runtime>/bin/hook.mjs <event>) keep working.
// AGENT_DAEMON_HOME tells the dispatcher where ad's tree is (it used to find it from its own path).
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

process.env.AGENT_DAEMON_HOME ||= path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const pkg = path.dirname(createRequire(import.meta.url).resolve("agent-daemon-memory/package.json"));
await import(pathToFileURL(path.join(pkg, "bin", "hook.mjs")).href);
