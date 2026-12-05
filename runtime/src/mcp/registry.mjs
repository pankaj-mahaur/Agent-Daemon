// The tool-pack registry of the MCP server core (Phase D, H1). Pure: no I/O, no
// module state. A pack is { name, tools, call(name, args) }: the tools it lists (MCP
// tool definitions) and the one function that answers them. Packs are registered,
// never hard-wired, so a server lists exactly what its entry point registered.

const PACK_NAME = /^[a-z][a-z0-9-]*$/;

function checkPack(pack) {
  if (!pack || typeof pack !== "object") throw new TypeError("a pack is an object");
  if (typeof pack.name !== "string" || !PACK_NAME.test(pack.name)) throw new TypeError(`pack name must match ${PACK_NAME}: ${pack.name}`);
  if (!Array.isArray(pack.tools)) throw new TypeError(`pack ${pack.name}: tools must be an array`);
  if (typeof pack.call !== "function") throw new TypeError(`pack ${pack.name}: call must be a function`);
  if (pack.resources !== undefined) {
    if (!Array.isArray(pack.resources) || typeof pack.read !== "function") throw new TypeError(`pack ${pack.name}: resources need an array and a read(uri) function`);
    for (const r of pack.resources) if (!r || typeof r.uri !== "string" || typeof r.name !== "string") throw new TypeError(`pack ${pack.name}: every resource needs a uri and a name`);
  }
  const names = new Set();
  for (const t of pack.tools) {
    if (!t || typeof t.name !== "string" || !t.name) throw new TypeError(`pack ${pack.name}: every tool needs a name`);
    if (names.has(t.name)) throw new Error(`pack ${pack.name}: tool ${t.name} listed twice`);
    names.add(t.name);
  }
}

/**
 * A new, empty registry.
 * @returns {{register(pack): void, packs(): string[], listTools(): object[], has(name: string): boolean, callTool(name: string, args?: object, extras?: object): Promise<string|object>, listResources(): object[], readResource(uri: string): Promise<string>}}
 */
export function createRegistry() {
  const packs = []; // registration order is listing order
  const owner = new Map(); // tool name -> pack
  const resOwner = new Map(); // resource uri -> pack
  return {
    register(pack) {
      checkPack(pack);
      if (packs.some((p) => p.name === pack.name)) throw new Error(`pack ${pack.name} is already registered`);
      for (const t of pack.tools) {
        if (owner.has(t.name)) throw new Error(`tool ${t.name} (pack ${pack.name}) is already served by pack ${owner.get(t.name).name}`);
      }
      for (const r of pack.resources ?? []) {
        if (resOwner.has(r.uri)) throw new Error(`resource ${r.uri} (pack ${pack.name}) is already served by pack ${resOwner.get(r.uri).name}`);
      }
      // The definitions are frozen copies: a pack mutating its array later changes nothing.
      const entry = { name: pack.name, tools: Object.freeze([...pack.tools]), call: pack.call, resources: Object.freeze([...(pack.resources ?? [])]), read: pack.read };
      packs.push(entry);
      for (const t of entry.tools) owner.set(t.name, entry);
      for (const r of entry.resources) resOwner.set(r.uri, entry);
    },
    packs: () => packs.map((p) => p.name),
    listTools: () => packs.flatMap((p) => p.tools),
    has: (name) => owner.has(name),
    /** extras (H4): {progress, elicit, host} from the protocol layer; packs may ignore it. */
    async callTool(name, args = {}, extras) {
      const p = owner.get(name);
      if (!p) throw new Error(`unknown tool: ${name}`);
      return p.call(name, args, extras);
    },
    listResources: () => packs.flatMap((p) => p.resources),
    async readResource(uri) {
      const p = resOwner.get(uri);
      if (!p) throw new Error(`unknown resource: ${uri}`);
      return p.read(uri);
    },
  };
}
