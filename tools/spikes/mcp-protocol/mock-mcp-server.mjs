#!/usr/bin/env node
// Spike S-ELICIT / S-MRTR: a minimal stdio MCP server (newline-delimited
// JSON-RPC) with one tool, `confirm_note`. On a call it sends the client an
// `elicitation/create` form request (if the client declared the capability)
// and returns what came back, so a run shows who answered: a person, a hook,
// the host on its own (decline/cancel), or the model (it would have to call a
// tool; there is none). Every message in and out is appended to $SPIKE_MCP_LOG.

import fs from "node:fs";
import readline from "node:readline";

const LOG = process.env.SPIKE_MCP_LOG;
const log = (dir, msg) => LOG && fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), dir, msg }) + "\n");
const send = (msg) => {
  log("out", msg);
  process.stdout.write(JSON.stringify(msg) + "\n");
};

let clientCaps = {};
let nextId = 1000;
const pending = new Map();

const TOOL = {
  name: "confirm_note",
  description: "Save a note after the user confirms it.",
  inputSchema: { type: "object", properties: { note: { type: "string" } }, required: ["note"] },
};

function elicit() {
  const id = nextId++;
  send({
    jsonrpc: "2.0",
    id,
    method: "elicitation/create",
    params: {
      mode: "form",
      message: "Save this note? (S-ELICIT spike)",
      requestedSchema: { type: "object", properties: { save: { type: "boolean", title: "Save" } }, required: ["save"] },
    },
  });
  return new Promise((resolve) => {
    pending.set(id, resolve);
    setTimeout(() => pending.has(id) && (pending.delete(id), resolve({ timeout: true })), 60000);
  });
}

async function onRequest(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    clientCaps = params?.capabilities ?? {};
    return send({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion ?? "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "spike-elicit", version: "0.0.0" } } });
  }
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: [TOOL] } });
  if (method === "tools/call") {
    if (!clientCaps.elicitation) return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "SPIKE_RESULT no-elicitation-capability" }] } });
    const answer = await elicit();
    return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "SPIKE_RESULT " + JSON.stringify(answer) }] } });
  }
  if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } });
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  log("in", msg);
  if (msg.method) return void onRequest(msg);
  const resolve = pending.get(msg.id);
  if (resolve) {
    pending.delete(msg.id);
    resolve(msg.result ?? { error: msg.error });
  }
});
