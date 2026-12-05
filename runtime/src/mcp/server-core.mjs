// The MCP server core (Phase D, H1): createServer() has no side effects. Importing or
// creating it does no I/O and touches no global state; the transport (stdio in
// memory-server.mjs, the in-process client in tests) feeds it one message at a time.

import { createSession, handle } from "./protocol.mjs";
import { createRegistry } from "./registry.mjs";

/**
 * @param {{serverInfo: {name: string, version: string}, instructions?: string, packs?: object[], send?: (msg: object) => void}} opts
 * @returns {{registry: ReturnType<typeof createRegistry>, use(pack: object): object, handle(msg: object): Promise<object|null>}}
 */
export function createServer({ serverInfo, instructions, packs = [], send, structuredHosts } = {}) {
  if (!serverInfo || typeof serverInfo.name !== "string") throw new TypeError("createServer needs serverInfo.name");
  const registry = createRegistry();
  for (const p of packs) registry.register(p);
  const session = createSession();
  // send (H4): how server-to-client messages (progress, elicitation/create) leave; without
  // it, progress is dropped and elicitation falls back (elicit() answers null).
  const ctx = { serverInfo, instructions, listTools: registry.listTools, callTool: registry.callTool, listResources: registry.listResources, readResource: registry.readResource, send, structuredHosts };
  const server = {
    registry,
    use(pack) {
      registry.register(pack);
      return server;
    },
    handle: (msg) => handle(session, msg, ctx),
    /** Set or replace the outbound writer (the in-process client sets its own). */
    setSend(fn) {
      ctx.send = fn;
    },
  };
  return server;
}
