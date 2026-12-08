#!/usr/bin/env node
// ad's memory MCP server: a thin shim over agent-daemon-memory's own server.
// ad keeps this path because `ad init`, `ad memory install` and the host configs
// they wrote (and the agent-daemon-memory-mcp bin) launch this file; the server,
// its tools, flags (--project, --host, --capture, --allow-cross-project, --db) and
// the newer-store journal fallback all live in the package (its "./mcp" entry).
//
// The package's server reads process.argv, stdin and stdout itself, so this file
// runs it in this process (SERVER_PATH) rather than through startServer(), which
// spawns a child and returns a client handle. ad's state folder reaches it through
// AD_ROOT / ~/.agent-daemon, the same as before.
//
// Register (Claude Code):
//   claude mcp add agent-daemon-memory -- node <abs path to this file> --host claude-code

// stdout is the protocol channel: anything a module logs goes to stderr.
console.log = console.error;

import { pathToFileURL } from "node:url";

const { SERVER_PATH } = await import("agent-daemon-memory/mcp");
await import(pathToFileURL(SERVER_PATH).href);
