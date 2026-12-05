#!/usr/bin/env node
// Claude Code `Elicitation` hook for the spike: logs its payload and, with
// argv[2] === "accept", answers the form programmatically; argv[3] is the log file.
import fs from "node:fs";
let raw = "";
process.stdin.on("data", (d) => (raw += d)).on("end", () => {
  if (process.argv[3]) fs.appendFileSync(process.argv[3], raw.trim() + "\n");
  if (process.argv[2] === "accept") process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "Elicitation", action: "accept", content: { save: true } } }));
});
