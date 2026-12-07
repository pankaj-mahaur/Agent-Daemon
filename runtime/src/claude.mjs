// Headless `claude` CLI wrapper.
// Used by the digest pipeline (extract / GEPA reflect / generate) to call
// the user's existing Claude Code installation as a non-interactive worker.
//
// We use individual hardening flags instead of --bare so that OAuth/keychain
// auth works (subscription users get GEPA without a separate API key).
// --bare is avoided because it ignores OAuth and requires ANTHROPIC_API_KEY.
// The hardening flags prevent hook recursion, auto-memory, and plugin loading.

import fs from "node:fs/promises";
import { CLAUDE_TOO_OLD, claudeLacksPromptFile, resolveClaude, spawnResolved, withPromptFile } from "agent-daemon-memory/src/safe-spawn.mjs";

/**
 * @typedef {Object} HeadlessOptions
 * @property {string} [systemPromptFile]    - path to a file whose contents are appended to the system prompt
 * @property {string} [systemPromptText]    - inline system-prompt-append text
 * @property {string} userMessage           - the user message body (passed via stdin)
 * @property {string} [model]               - 'opus' | 'sonnet' | 'haiku' | full model id
 * @property {Object} [jsonSchema]          - structured-output schema
 * @property {string[]} [tools]             - allowed tools (default: none — we just want text extraction)
 * @property {number} [maxBudgetUsd=0.50]   - cost cap; spawn fails if exceeded
 * @property {number} [timeoutMs=120000]    - hard timeout
 * @property {boolean} [verbose=false]
 * @property {string} [fallbackModel]       - model to fall back to on overload
 *
 * @typedef {Object} HeadlessResult
 * @property {boolean} ok
 * @property {string} [result]              - assistant response text (when ok)
 * @property {Object} [parsedJson]          - parsed JSON if jsonSchema was provided
 * @property {number} [costUsd]
 * @property {number} [durationMs]
 * @property {string} [sessionId]
 * @property {string} [error]               - error message when not ok
 * @property {string} [stderr]
 */

/**
 * Spawn a non-interactive `claude` CLI process and wait for its JSON result.
 *
 * @param {HeadlessOptions} opts
 * @returns {Promise<HeadlessResult>}
 */
export async function callHeadlessClaude(opts) {
  if (!opts.userMessage) {
    return { ok: false, error: "userMessage is required" };
  }

  // Auth: ANTHROPIC_API_KEY takes precedence if set. Otherwise we rely on
  // the user's existing OAuth/keychain login (`claude auth login`). Subscription
  // users get GEPA for free without a separate API key.
  //
  // We no longer use --bare (which forces ANTHROPIC_API_KEY-only auth).
  // Instead, individual hardening flags prevent hook recursion and plugin loading.

  // `--mcp-config` requires a valid {mcpServers:{...}} shape — empty "{}" is
  // rejected by current claude CLI as "expected record, received undefined".
  // Combined with `--strict-mcp-config` this loads zero MCP servers.
  //
  // `--setting-sources ""` (empty string) is intentional — disables loading
  // user/project/local settings.json so the headless spawn doesn't pick up
  // hooks that would recurse into the daemon's own SessionStart/SessionEnd
  // handlers. Empty arg DOES survive when `shell: false` (see spawn below).
  const args = [
    "--print",
    "--output-format", "json",
    "--disable-slash-commands",
    "--setting-sources", "",
    "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
    "--tools", "",
    "--no-session-persistence",
    "--max-budget-usd", String(opts.maxBudgetUsd ?? 0.50),
    "--input-format", "text"
  ];

  // Tool restriction — default is no tools (already set in base args).
  // Override if caller explicitly provides tools.
  if (opts.tools && opts.tools.length > 0) {
    const toolsIdx = args.indexOf("--tools");
    if (toolsIdx !== -1) args[toolsIdx + 1] = opts.tools.join(",");
  }

  if (opts.model) {
    args.push("--model", opts.model);
  }
  if (opts.fallbackModel) {
    args.push("--fallback-model", opts.fallbackModel);
  }
  let systemPromptText = opts.systemPromptText;
  if (opts.systemPromptFile && !systemPromptText) {
    try {
      systemPromptText = await fs.readFile(opts.systemPromptFile, "utf8");
    } catch (err) {
      return { ok: false, error: `cannot read systemPromptFile ${opts.systemPromptFile}: ${err.message}` };
    }
  }
  if (opts.jsonSchema) {
    args.push("--json-schema", JSON.stringify(opts.jsonSchema));
  }

  // missing: true lets the auto LLM backend fall back to ad's engine.
  const { resolved, error } = resolveClaude();
  if (error) return { ok: false, error, missing: true };

  // The system prompt goes through a temp file, never argv.
  if (systemPromptText) {
    return await withPromptFile(systemPromptText, (file) => runClaude(resolved, [...args, "--append-system-prompt-file", file], opts));
  }
  return await runClaude(resolved, args, opts);
}

function runClaude(resolved, args, opts) {
  if (opts.verbose) {
    process.stderr.write(`[claude] spawn: claude ${args.map(a => a.length > 80 ? `<${a.length}b>` : JSON.stringify(a)).join(" ")}\n`);
  }

  return new Promise((resolve) => {
    // No shell: a shell's quoting eats empty-string args ("" for
    // --setting-sources and --tools), and it would parse the prompt text.
    // resolveClaude gives an absolute claude.exe, or our node plus the
    // script an npm claude.cmd starts.
    let child;
    try {
      child = spawnResolved(resolved, args, {
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({ ok: false, error: `spawn failed: ${err.message}` });
      return;
    }

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      resolve({ ok: false, error: `timeout after ${opts.timeoutMs ?? 120000}ms`, stderr });
    }, opts.timeoutMs ?? 120000);

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: `spawn failed: ${err.message}`, stderr });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        resolve({ ok: false, error: claudeLacksPromptFile(stderr) ? CLAUDE_TOO_OLD : `claude exited ${code}`, stderr });
        return;
      }

      let envelope;
      try {
        envelope = JSON.parse(stdout);
      } catch (err) {
        resolve({ ok: false, error: `non-JSON output: ${err.message}`, stderr, result: stdout });
        return;
      }

      // Claude Code's --output-format json envelope:
      //   { "result": "...", "total_cost_usd": 0.012, "duration_ms": 3421, "session_id": "...", ... }
      const result = envelope.result;
      const out = {
        ok: true,
        result,
        costUsd: envelope.total_cost_usd,
        durationMs: envelope.duration_ms,
        sessionId: envelope.session_id
      };

      if (opts.jsonSchema && typeof result === "string") {
        try {
          out.parsedJson = JSON.parse(result);
        } catch (err) {
          out.error = `result was not valid JSON despite jsonSchema: ${err.message}`;
        }
      }

      resolve(out);
    });

    // Write the user message via stdin. A child that exits before reading it
    // (EPIPE) is reported by "close".
    child.stdin.on("error", () => {});
    child.stdin.write(opts.userMessage);
    child.stdin.end();
  });
}
