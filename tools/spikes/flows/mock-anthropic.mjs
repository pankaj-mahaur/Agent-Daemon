// A step-scripted stand-in for the Anthropic Messages API, for the flows F0 spikes.
// It drives the real `claude` binary (main thread, subagents, workflow agents) with a
// fake key and no network, and records every request in full.
//
// A conversation is picked by the first rule whose `match` is a substring of the
// text of its FIRST user message (the prompt for the main thread, the brief for a
// subagent). Its reply is `steps[n]`, where n = assistant messages already in the
// request, so the script is stateless and survives retries. A step is a list of
// blocks: {text} or {tool, input}. Past the last step, or with no matching rule
// (title, summary and other side requests), the reply is text "done" / "ok".
// A rule may also need `sys` in the system prompt, and `seq` replaces `steps`.
//
//   startMock({ rules, logFile }) → { url, requests, setRules(rules), close() }

import { createServer } from "node:http";
import { appendFileSync } from "node:fs";

const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const blocksOf = (c) => (typeof c === "string" ? [{ type: "text", text: c }] : Array.isArray(c) ? c : []);
const textOf = (blocks) => blocks.map((b) => (b.type === "text" ? b.text : "")).join("\n");

export function firstUserText(body) {
  const m = (body?.messages ?? []).find((x) => x.role === "user");
  return m ? textOf(blocksOf(m.content)) : "";
}

let idn = 0;
const sysOf = (body) => (typeof body?.system === "string" ? body.system : (body?.system ?? []).map((b) => b.text ?? "").join("\n"));

function reply(body, rules) {
  const first = firstUserText(body);
  const sys = sysOf(body);
  const rule = rules.find((r) => first.includes(r.match) && (!r.sys || sys.includes(r.sys)));
  // {seq: [step, ...]}: a stateful rule, one step per hit in order (for requests
  // whose message count says nothing, such as a hook evaluator's).
  if (rule?.seq) {
    rule.hits = (rule.hits ?? 0) + 1;
    const s = rule.seq[Math.min(rule.hits, rule.seq.length) - 1];
    return { rule: rule.match, step: rule.hits - 1, blocks: s.map((b) => ({ type: "text", text: b.text })), stop: "end_turn" };
  }
  const n = (body?.messages ?? []).filter((m) => m.role === "assistant").length;
  const tools = new Set((body?.tools ?? []).map((t) => t.name));
  let step = rule ? rule.steps[n] : null;
  if (typeof step === "function") step = step(body);
  if (!step) return { rule: rule?.match ?? null, step: n, blocks: [{ type: "text", text: rule ? "done" : "ok" }], stop: "end_turn" };
  const blocks = step.map((b) =>
    b.tool ? { type: "tool_use", id: `toolu_spike${++idn}`, name: b.tool, input: b.input ?? {} } : { type: "text", text: b.text },
  );
  const missing = blocks.filter((b) => b.type === "tool_use" && !tools.has(b.name)).map((b) => b.name);
  return { rule: rule.match, step: n, blocks, missing, stop: blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn" };
}

function sse(res, model, blocks, stop) {
  const w = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
  w("message_start", { message: { id: `msg_spike${++idn}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage } });
  blocks.forEach((b, index) => {
    if (b.type === "text") {
      w("content_block_start", { index, content_block: { type: "text", text: "" } });
      w("content_block_delta", { index, delta: { type: "text_delta", text: b.text } });
    } else {
      w("content_block_start", { index, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
      w("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
    }
    w("content_block_stop", { index });
  });
  w("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
  w("message_stop", {});
  res.end();
}

export async function startMock({ rules = [], logFile } = {}) {
  let current = rules;
  const requests = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
      if (req.method !== "POST" || !/\/v1\/messages(\?|$)/.test(req.url)) {
        const json = /count_tokens/.test(req.url) ? { input_tokens: 100 } : {};
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify(json));
      }
      const r = reply(body, current);
      const rec = { at: new Date().toISOString(), url: req.url, beta: req.headers["anthropic-beta"] ?? null, body, reply: { rule: r.rule, step: r.step, blocks: r.blocks, missing: r.missing } };
      requests.push(rec);
      if (logFile) appendFileSync(logFile, JSON.stringify(rec) + "\n");
      const model = body?.model ?? "unknown";
      if (body?.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        return sse(res, model, r.blocks, r.stop);
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: `msg_spike${++idn}`, type: "message", role: "assistant", model, content: r.blocks, stop_reason: r.stop, stop_sequence: null, usage }));
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    setRules: (r) => (current = r),
    close: () => new Promise((ok) => server.close(ok)),
  };
}
