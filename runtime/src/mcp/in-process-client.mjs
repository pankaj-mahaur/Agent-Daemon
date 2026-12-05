// An in-process MCP client for tests (Phase D, H1): it talks to a createServer()
// instance directly, with the same JSON-RPC messages the stdio transport carries
// (each message goes through a JSON round trip, as on the wire), and no subprocess.

export const CLIENT_PROTOCOL = "2025-11-25";

export function createInProcessClient(server) {
  let nextId = 1;
  const wire = (v) => (v === undefined || v === null ? v : JSON.parse(JSON.stringify(v)));
  const client = {
    /** One raw message; the server's reply (null for a notification or a cancelled request). */
    send: async (msg) => wire(await server.handle(wire(msg))),
    async request(method, params) {
      const reply = await client.send({ jsonrpc: "2.0", id: nextId++, method, ...(params === undefined ? {} : { params }) });
      if (reply?.error) throw Object.assign(new Error(reply.error.message), { code: reply.error.code, data: reply.error.data });
      return reply?.result;
    },
    notify: (method, params) => client.send({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }),
    async initialize(protocolVersion = CLIENT_PROTOCOL) {
      const result = await client.request("initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "in-process-test", version: "0" } });
      await client.notify("notifications/initialized");
      return result;
    },
    listTools: async () => (await client.request("tools/list", {})).tools,
    callTool: (name, args = {}) => client.request("tools/call", { name, arguments: args }),
  };
  return client;
}
