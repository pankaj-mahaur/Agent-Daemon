// An in-process MCP client for tests (Phase D, H1): it talks to a createServer()
// instance directly, with the same JSON-RPC messages the stdio transport carries
// (each message goes through a JSON round trip, as on the wire), and no subprocess.

export const CLIENT_PROTOCOL = "2025-11-25";

/**
 * opts (H4): clientInfo and capabilities to send in initialize; onRequest(msg) answers a
 * server-to-client request (e.g. elicitation/create) with a result object; every
 * server-to-client message is kept in client.received.
 */
export function createInProcessClient(server, { clientInfo = { name: "in-process-test", version: "0" }, capabilities = {}, onRequest } = {}) {
  let nextId = 1;
  const wire = (v) => (v === undefined || v === null ? v : JSON.parse(JSON.stringify(v)));
  const received = [];
  server.setSend?.((raw) => {
    const msg = wire(raw);
    received.push(msg);
    if (msg.id !== undefined && msg.method) {
      // Answer on a later tick, as a real host would.
      setImmediate(async () => {
        const result = onRequest ? await onRequest(msg) : undefined;
        const reply = result === undefined ? { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } } : { jsonrpc: "2.0", id: msg.id, result };
        await server.handle(wire(reply));
      });
    }
  });
  const client = {
    received,
    /** One raw message; the server's reply (null for a notification or a cancelled request). */
    send: async (msg) => wire(await server.handle(wire(msg))),
    async rpc(method, params) {
      const reply = await client.send({ jsonrpc: "2.0", id: nextId++, method, ...(params === undefined ? {} : { params }) });
      if (reply?.error) throw Object.assign(new Error(reply.error.message), { code: reply.error.code, data: reply.error.data });
      return reply?.result;
    },
    notify: (method, params) => client.send({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }),
    async initialize(protocolVersion = CLIENT_PROTOCOL) {
      const result = await client.rpc("initialize", { protocolVersion, capabilities, clientInfo });
      await client.notify("notifications/initialized");
      return result;
    },
    listTools: async () => (await client.rpc("tools/list", {})).tools,
    callTool: (name, args = {}, meta) => client.rpc("tools/call", { name, arguments: args, ...(meta ? { _meta: meta } : {}) }),
  };
  return client;
}
