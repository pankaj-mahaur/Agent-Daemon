#!/usr/bin/env node
// ad's memory MCP server: a thin shim over agent-daemon-memory's own server.
// ad keeps this path because `ad init`, `ad memory install` and the host configs
// they wrote (and the agent-daemon-memory-mcp bin) launch this file; the server,
// its tools, flags (--project, --host, --capture, --allow-cross-project, --db) and
// the newer-store journal fallback all live in the package (its "./mcp" entry).
//
// runServer serves over this process's own stdin/stdout and reads the flags this
// process was started with. appId "ad" makes the record tools' replies name
// `ad review` and protects ad's paths; ad's state folder is AD_ROOT / ~/.agent-daemon.
//
// Register (Claude Code):
//   claude mcp add agent-daemon-memory -- node <abs path to this file> --host claude-code

// stdout is the protocol channel: anything a module logs goes to stderr.
console.log = console.error;

import os from "node:os";
import { adRoot } from "../ad-root.mjs";

const { runServer } = await import("agent-daemon-memory/mcp");
await runServer({ appId: "ad", root: adRoot(), home: os.homedir(), env: process.env });
