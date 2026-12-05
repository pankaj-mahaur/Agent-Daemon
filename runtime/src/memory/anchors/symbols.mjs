// Parser-free symbol index for code-anchored memory (FINAL-PLAN G2.2, spike S-ANCHOR):
// a declaration regex per language family and the symbol's extent (brace balance, or
// indentation for Python). A symbol's identity is its whitespace-normalised body with
// its own name masked, hashed: a pure rename keeps the hash, any edit changes it.

import crypto from "node:crypto";

const JS_RE =
  /^[ \t]*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\s*\*?\s*([A-Za-z_$][\w$]*)|class\s+([A-Za-z_$][\w$]*)|interface\s+([A-Za-z_$][\w$]*)|enum\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>))/;
const GO_RE = /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*[([]|^type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/;
const RUST_RE = /^[ \t]*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn\s+([A-Za-z_]\w*)|struct\s+([A-Za-z_]\w*)|enum\s+([A-Za-z_]\w*)|trait\s+([A-Za-z_]\w*))/;
const PY_RE = /^([ \t]*)(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/;

const FAMILY = new Map([
  ...["js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx"].map((e) => [e, "js"]),
  ["go", "go"],
  ["rs", "rust"],
  ["py", "py"],
]);

/** The language family of a path ("js" | "go" | "rust" | "py"), or null: not indexed. */
export function familyOf(file) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(file ?? ""));
  return m ? FAMILY.get(m[1].toLowerCase()) ?? null : null;
}

/** 16 hex of sha256 over the whitespace-normalised text. */
export const hashBody = (s) => crypto.createHash("sha256").update(String(s).replace(/\s+/g, " ").trim()).digest("hex").slice(0, 16);

const firstGroup = (m, from = 1) => {
  for (let i = from; i < m.length; i++) if (m[i]) return m[i];
  return null;
};

function braceEnd(lines, i) {
  let depth = 0;
  let seen = false;
  for (let j = i; j < lines.length; j++) {
    for (const ch of lines[j]) {
      if (ch === "{") {
        depth++;
        seen = true;
      } else if (ch === "}") depth--;
    }
    if (seen && depth <= 0) return j;
    if (!seen && j > i + 2) return i; // a one-line arrow or a declaration with no body
  }
  return lines.length - 1;
}

function indentEnd(lines, i, indent) {
  let end = i;
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j];
    if (!l.trim()) continue;
    const lead = /^[ \t]*/.exec(l)[0].length;
    if (lead <= indent) break;
    end = j;
  }
  return end;
}

/**
 * Every top-level-ish declaration of a file, in order. Names may repeat (two `render`s).
 * @returns {{name: string, lineStart: number, lineEnd: number, bodyHash: string}[]}
 */
export function indexSymbols(text, file) {
  const family = familyOf(file);
  if (!family || typeof text !== "string") return [];
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let name = null;
    let end = i;
    if (family === "py") {
      const m = PY_RE.exec(lines[i]);
      if (!m) continue;
      name = m[2];
      end = indentEnd(lines, i, m[1].length);
    } else {
      const m = (family === "js" ? JS_RE : family === "go" ? GO_RE : RUST_RE).exec(lines[i]);
      if (!m) continue;
      name = firstGroup(m);
      if (!name) continue;
      end = braceEnd(lines, i);
    }
    const body = lines.slice(i, end + 1).join("\n").split(name).join("_");
    out.push({ name, lineStart: i + 1, lineEnd: end + 1, bodyHash: hashBody(body) });
    // Python methods sit inside a class: keep scanning inside it. Brace languages skip
    // the body (nested helpers are not anchors), as the spike did.
    if (family !== "py") i = end;
  }
  return out;
}

/** name → symbols with that name, for lookups. */
export function byName(symbols) {
  const m = new Map();
  for (const s of symbols) {
    const list = m.get(s.name);
    if (list) list.push(s);
    else m.set(s.name, [s]);
  }
  return m;
}
