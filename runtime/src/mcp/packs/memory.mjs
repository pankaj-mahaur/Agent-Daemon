// The memory tool pack (Phase D, H1): the memory tools the capture mode lists, answered
// by the entry point's dispatcher. Pure: importing it does nothing.

import { toolsFor } from "../tools.mjs";

export const MEMORY_PACK = "memory";

// H4a: one read-only resource, the same scope and counts memory_stats answers. An
// extra for hosts that read resources; the tool stays the path everywhere.
export const STATS_RESOURCE = Object.freeze({ uri: "agent-daemon://memory/stats", name: "memory-stats", title: "Memory scope and counts", mimeType: "text/plain" });

/** @param {{capture?: string, call: (name: string, args: object, extras?: object) => Promise<string|object>}} opts */
export function memoryPack({ capture = "auto", call }) {
  return {
    name: MEMORY_PACK,
    tools: toolsFor(capture),
    call,
    resources: [STATS_RESOURCE],
    read: async () => {
      const out = await call("memory_stats", {});
      return typeof out === "object" && out ? out.text : out;
    },
  };
}
