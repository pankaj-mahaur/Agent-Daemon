// The code a learning names (G2.2): file paths with a code extension, and the symbol
// names next to them (`name`, name(), path#name). Text only; the capture step checks
// each against the repository at HEAD and drops what isn't there.

const EXT = "(?:mjs|cjs|js|jsx|ts|mts|cts|tsx|py|go|rs|java|kt|rb|php|cs|c|h|cc|cpp|hpp|swift|sh)";
const PATH_RE = new RegExp(`(?:^|[\\s\`'"(\\[,])((?:\\./)?(?:[\\w@.-]+/)*[\\w@-][\\w@.-]*\\.${EXT})(?::\\d+(?:-\\d+)?)?(?:#([A-Za-z_$][\\w$]*))?(?=$|[\\s\`'")\\],.;:!?])`, "g");
const TICKED_RE = /`([A-Za-z_$][\w$]*)(?:\(\))?`/g;
const CALL_RE = /(?:^|[^\w$.])([A-Za-z_$][\w$]*)\(\)/g;
const MAX_PATHS = 8;
const MAX_SYMBOLS = 16;

/**
 * → {paths: string[], symbols: string[]} (paths relative, "./" dropped; no "..", no absolute).
 */
export function codeRefs(text) {
  const s = String(text ?? "");
  const paths = [];
  const symbols = new Set();
  for (const m of s.matchAll(PATH_RE)) {
    const p = m[1].replace(/^\.\//, "");
    if (p.split("/").includes("..")) continue;
    if (!paths.includes(p) && paths.length < MAX_PATHS) paths.push(p);
    if (m[2]) symbols.add(m[2]);
  }
  if (!paths.length) return { paths, symbols: [] };
  for (const m of s.matchAll(TICKED_RE)) symbols.add(m[1]);
  for (const m of s.matchAll(CALL_RE)) symbols.add(m[1]);
  return { paths, symbols: [...symbols].slice(0, MAX_SYMBOLS) };
}
