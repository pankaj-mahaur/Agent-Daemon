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
  const names = new Set();
  for (const t of pack.tools) {
    if (!t || typeof t.name !== "string" || !t.name) throw new TypeError(`pack ${pack.name}: every tool needs a name`);
    if (names.has(t.name)) throw new Error(`pack ${pack.name}: tool ${t.name} listed twice`);
    names.add(t.name);
  }
}

/**
 * A new, empty registry.
 * @returns {{register(pack): void, packs(): string[], listTools(): object[], has(name: string): boolean, callTool(name: string, args?: object): Promise<string>}}
 */
export function createRegistry() {
  const packs = []; // registration order is listing order
  const owner = new Map(); // tool name -> pack
  return {
    register(pack) {
      checkPack(pack);
      if (packs.some((p) => p.name === pack.name)) throw new Error(`pack ${pack.name} is already registered`);
      for (const t of pack.tools) {
        if (owner.has(t.name)) throw new Error(`tool ${t.name} (pack ${pack.name}) is already served by pack ${owner.get(t.name).name}`);
      }
      // The definitions are frozen copies: a pack mutating its array later changes nothing.
      const entry = { name: pack.name, tools: Object.freeze([...pack.tools]), call: pack.call };
      packs.push(entry);
      for (const t of entry.tools) owner.set(t.name, entry);
    },
    packs: () => packs.map((p) => p.name),
    listTools: () => packs.flatMap((p) => p.tools),
    has: (name) => owner.has(name),
    async callTool(name, args = {}) {
      const p = owner.get(name);
      if (!p) throw new Error(`unknown tool: ${name}`);
      return p.call(name, args);
    },
  };
}
