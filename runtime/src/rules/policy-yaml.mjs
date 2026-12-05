// A strict YAML subset for the project policy file (G4.1b). No dependency: block maps,
// block lists (items may be maps), flow lists [a, b] and flow maps {a: b}, quoted and
// plain scalars, true/false/null, integers, `#` comments. Anything else (tabs for
// indentation, anchors, tags, block scalars, several documents) is an error, never a
// guess: a policy that reads differently from what the user wrote must not load.

export class PolicyYamlError extends Error {
  constructor(message, line) {
    super(line ? `line ${line}: ${message}` : message);
    this.line = line;
  }
}

/** Strip a comment that starts outside quotes. */
function stripComment(s) {
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === "\\" && q === '"') i++;
      else if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
  }
  return s;
}

function scalar(raw, line) {
  const s = raw.trim();
  if (s === "") return null;
  if (s.startsWith('"')) {
    if (!s.endsWith('"') || s.length < 2) throw new PolicyYamlError("unclosed double quote", line);
    try {
      return JSON.parse(s);
    } catch {
      throw new PolicyYamlError(`bad double-quoted string ${s}`, line);
    }
  }
  if (s.startsWith("'")) {
    if (!s.endsWith("'") || s.length < 2) throw new PolicyYamlError("unclosed single quote", line);
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (/^[&*!|>%@`]/.test(s)) throw new PolicyYamlError(`unsupported YAML syntax: ${s}`, line);
  if (s.startsWith("[") || s.startsWith("{")) return flow(s, line);
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null" || s === "~") return null;
  if (/^-?\d+$/.test(s)) return Number(s);
  return s;
}

/** Split a flow collection's body on top-level commas. */
function splitFlow(body, line) {
  const parts = [];
  let depth = 0;
  let q = null;
  let cur = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (q) {
      if (c === "\\" && q === '"') {
        cur += c + (body[++i] ?? "");
        continue;
      }
      if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  if (q || depth) throw new PolicyYamlError("unbalanced flow collection", line);
  if (cur.trim()) parts.push(cur);
  else if (parts.length) throw new PolicyYamlError("trailing comma in a flow collection", line);
  return parts;
}

function flow(s, line) {
  const open = s[0];
  const close = open === "[" ? "]" : "}";
  if (!s.endsWith(close)) throw new PolicyYamlError(`unclosed ${open}`, line);
  const parts = splitFlow(s.slice(1, -1), line);
  if (open === "[") return parts.map((p) => scalar(p, line));
  const obj = {};
  for (const p of parts) {
    const kv = keyValue(p.trim(), line);
    if (!kv) throw new PolicyYamlError(`expected key: value in ${s}`, line);
    if (Object.hasOwn(obj, kv.key)) throw new PolicyYamlError(`duplicate key ${kv.key}`, line);
    obj[kv.key] = scalar(kv.rest, line);
  }
  return obj;
}

/** "key: rest" (key plain or quoted) → {key, rest}; null when the text isn't one. */
function keyValue(text, line) {
  let m = /^"((?:[^"\\]|\\.)*)"\s*:(?:\s+|$)(.*)$/.exec(text);
  if (m) return { key: JSON.parse(`"${m[1]}"`), rest: m[2] };
  m = /^'((?:[^']|'')*)'\s*:(?:\s+|$)(.*)$/.exec(text);
  if (m) return { key: m[1].replace(/''/g, "'"), rest: m[2] };
  m = /^([A-Za-z0-9_][A-Za-z0-9_.\-]*)\s*:(?:\s+|$)(.*)$/.exec(text);
  if (m) return { key: m[1], rest: m[2] };
  return null;
}

/**
 * Parse the subset. → the value (an empty file is null).
 * @throws {PolicyYamlError}
 */
export function parsePolicyYaml(text) {
  const src = String(text ?? "").replace(/^﻿/, "");
  const lines = [];
  src.split(/\r?\n/).forEach((raw, i) => {
    const n = i + 1;
    if (/^\s*\t/.test(raw)) throw new PolicyYamlError("tab used for indentation", n);
    const body = stripComment(raw).replace(/\s+$/, "");
    if (!body.trim()) return;
    if (/^(---|\.\.\.)$/.test(body.trim())) {
      if (lines.length) throw new PolicyYamlError("only one YAML document is supported", n);
      return;
    }
    lines.push({ indent: body.length - body.trimStart().length, text: body.trim(), n });
  });
  if (!lines.length) return null;
  let i = 0;

  function block(indent) {
    const first = lines[i];
    if (first.text.startsWith("- ") || first.text === "-") return list(indent);
    return map(indent);
  }

  function list(indent) {
    const out = [];
    while (i < lines.length && lines[i].indent === indent && (lines[i].text.startsWith("- ") || lines[i].text === "-")) {
      const ln = lines[i];
      const rest = ln.text === "-" ? "" : ln.text.slice(2).trim();
      const itemIndent = indent + 2 + (ln.text.slice(2).length - ln.text.slice(2).trimStart().length);
      if (!rest) {
        i++;
        if (i < lines.length && lines[i].indent > indent) out.push(block(lines[i].indent));
        else out.push(null);
        continue;
      }
      const kv = rest.startsWith("[") || rest.startsWith("{") || rest.startsWith('"') || rest.startsWith("'") ? (/^["'][^"']*["']\s*:/.test(rest) ? keyValue(rest, ln.n) : null) : keyValue(rest, ln.n);
      if (kv) {
        // "- key: value" opens a map whose other keys sit at the item's indent.
        lines[i] = { indent: itemIndent, text: rest, n: ln.n };
        out.push(map(itemIndent));
      } else {
        out.push(scalar(rest, ln.n));
        i++;
      }
    }
    if (i < lines.length && lines[i].indent > indent) throw new PolicyYamlError("unexpected indentation", lines[i].n);
    return out;
  }

  function map(indent) {
    const out = {};
    while (i < lines.length && lines[i].indent === indent) {
      const ln = lines[i];
      if (ln.text.startsWith("- ")) throw new PolicyYamlError("a list item where a key was expected", ln.n);
      const kv = keyValue(ln.text, ln.n);
      if (!kv) throw new PolicyYamlError(`expected key: value, got ${JSON.stringify(ln.text)}`, ln.n);
      if (Object.hasOwn(out, kv.key)) throw new PolicyYamlError(`duplicate key ${kv.key}`, ln.n);
      if (kv.key === "__proto__" || kv.key === "constructor" || kv.key === "prototype") throw new PolicyYamlError(`reserved key ${kv.key}`, ln.n);
      i++;
      if (kv.rest.trim() === "") {
        // A nested block: deeper, or a list at the same indent (YAML allows "key:\n- a").
        if (i < lines.length && (lines[i].indent > indent || (lines[i].indent === indent && lines[i].text.startsWith("- ")))) out[kv.key] = block(lines[i].indent);
        else out[kv.key] = null;
      } else out[kv.key] = scalar(kv.rest, ln.n);
    }
    if (i < lines.length && lines[i].indent > indent) throw new PolicyYamlError("unexpected indentation", lines[i].n);
    return out;
  }

  const value = block(lines[0].indent);
  if (i < lines.length) throw new PolicyYamlError("unexpected text after the document", lines[i].n);
  return value;
}
