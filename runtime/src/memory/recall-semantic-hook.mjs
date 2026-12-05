// The prompt hook's door to semantic recall (decision D5): hybrid rows when the user
// turned it on and it is set up, else null (the hook ranks lexically). Never throws,
// never touches the network.

import { getSetting } from "./l5-tables.mjs";
import { semanticEnabled, semanticPick } from "./recall-semantic.mjs";

export async function semanticRows(handle, rows, prompt, { own = null, max, root = null, pick = semanticPick } = {}) {
  try {
    if (!rows.length || !semanticEnabled(handle, getSetting)) return null;
    const stateRoot = root ?? (await import("../ad-root.mjs")).adRoot();
    return await pick(stateRoot, rows, prompt, { own, max });
  } catch {
    return null;
  }
}
