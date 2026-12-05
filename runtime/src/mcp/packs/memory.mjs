// The memory tool pack (Phase D, H1): the memory tools the capture mode lists, answered
// by the entry point's dispatcher. Pure: importing it does nothing.

import { toolsFor } from "../tools.mjs";

export const MEMORY_PACK = "memory";

/** @param {{capture?: string, call: (name: string, args: object) => Promise<string>}} opts */
export function memoryPack({ capture = "auto", call }) {
  return { name: MEMORY_PACK, tools: toolsFor(capture), call };
}
