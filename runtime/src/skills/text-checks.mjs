// The pure text checks a skill change goes through before review: what the review screen
// shows as <U+XXXX>, invisible characters a change adds, and a repeated frontmatter key.
// Split from library.mjs so the memory server's flow_evolve (skills/copy.mjs) can use them
// without library.mjs's publish path (memory-install) in the plugin's server closure.

/**
 * Text for the review screen: control characters (an escape code could hide or redraw
 * what the user confirms) and invisible or direction-changing characters are shown as
 * <U+XXXX>, so the user sees them instead of their effect. Newlines and tabs stay.
 */
const SHOWN_AS_CODE = /(?![\n\t])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u{115F}\u{1160}\u{3164}\u{FFA0}\u{180E}]/gu;
export function visible(text) {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .replace(SHOWN_AS_CODE, (c) => `<U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}>`);
}

// Characters a terminal doesn't show but a model reads (tag characters, direction
// controls, fillers, private and unassigned code points). A change that adds one is
// refused: the user can't review what they can't see. The zero-width joiner and the
// emoji variation selector stay allowed (emoji use them).
const HIDDEN = /[\u{E0000}-\u{E007F}\u{202A}-\u{202E}\u{2066}-\u{2069}\u{200B}\u{200C}\u{200E}\u{200F}\u{061C}\u{2060}-\u{2064}\u{115F}\u{1160}\u{3164}\u{FFA0}\u{180E}\u{FE00}-\u{FE0E}\u{E0100}-\u{E01EF}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu;
export function addedHiddenChars(before, after) {
  const count = (t) => (String(t).replace(/^\u{FEFF}/u, "").match(HIDDEN) ?? []).reduce((m, c) => m.set(c, (m.get(c) ?? 0) + 1), new Map());
  const had = count(before);
  // More of a character than before counts too: a copy added next to one already there.
  return [...count(after)].filter(([c, n]) => n > (had.get(c) ?? 0)).map(([c]) => c);
}

/** The first top-level frontmatter key that appears twice, or null. */
export function repeatedFrontmatterKey(text) {
  const m = /^\u{FEFF}?---\r?\n([\s\S]*?)\r?\n---/u.exec(String(text));
  if (!m) return null;
  const seen = new Set();
  for (const l of m[1].split(/\r?\n/)) {
    const k = /^([^\s#-][^:]*):/.exec(l)?.[1].trim();
    if (!k) continue;
    if (seen.has(k)) return k;
    seen.add(k);
  }
  return null;
}
