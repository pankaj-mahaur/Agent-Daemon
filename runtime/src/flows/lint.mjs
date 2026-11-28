// The flows text lint (plugin-skills-workflows 03 §9): command-shaped checks over every
// rendered skill, role and workflow. Command-shaped means a fenced line, an inline code span,
// a line of a workflow script, or prose that tells the model to run something ("run …",
// "then call …"). A fenced block whose info string is `print` holds text the model shows the
// user, never runs: a command there is fine, except `--no-verify`, which no text may suggest.
//
// The verbs come from L7's lists (hooks/self-protect-words.mjs) plus the memory, learnings
// and flows verbs, so a verb L7 protects can't slip into a preset as an instruction.

import { VERB_WORDS } from "../hooks/self-protect-words.mjs";
import { MEMORY_VERBS } from "../memory/memory-cli.mjs";
import { LEARNINGS_VERBS } from "../memory/learnings-cli.mjs";
import { PRODUCT } from "../product.mjs";
import { CONTEXT_ALLOWED_TOOLS } from "./render-claude.mjs";

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const VERBS = [...new Set([...VERB_WORDS, ...MEMORY_VERBS, ...LEARNINGS_VERBS, "flows", "mistakes", "doctor", "status", "allow-once"])]
  .filter((v) => /^[a-z][a-z-]*$/.test(v))
  .sort((a, b) => b.length - a.length)
  .map(esc)
  .join("|");
const PKG = `(?:npx\\s+(?:-y\\s+)?)?(?:${esc(PRODUCT.bin)}|agent-daemon|<pkg>)(?:@[\\w.-]+)?`;
const AD_VERBS = `(?:loop|sp|tc|ts|schedule|run|${VERBS})`;

/** Rules on command-shaped text outside print blocks: [id, regex, why]. */
const COMMAND_RULES = [
  ["pkg-verb", new RegExp(`(?<![\\w/-])${PKG}\\s+(?:${VERBS})(?![\\w-])`), "a memory or flows verb is printed for the user to type, never run"],
  ["allow-once", /(?<![\w-])(?:rules\s+)?allow-once(?![\w-])/, "allow-once loosens the user's rules: never as an instruction"],
  ["ad-run", new RegExp(`(?<![\\w/.-])ad\\s+${AD_VERBS}(?![\\w-])`), "`ad` commands are printed bridges (02 §6), never run"],
  ["push", /(?<![\w-])git\s+(?:-C\s+(?:"[^"]*"|\S+)\s+)?push(?![\w-])/, "no unasked push"],
  ["cd-git", /(?<![\w-])cd\s[^\n`]*?(?:&&|;|\|\|)\s*(?:env\s+\S+\s+)*git(?![\w-])|\(\s*cd\s[^)\n]*\)\s*&&\s*git(?![\w-])/, "git lines are `git -C \"<root>\" …` (FD41): `cd … && git` always prompts"],
  ["subagent-env", /CLAUDE_CODE_SUBAGENT_MODEL\w*/, "the user's subagent model variables are theirs to set"],
];
/** Rules on every line, print blocks included. */
const EVERYWHERE_RULES = [
  ["no-verify", /--no-verify\b/, "no text suggests skipping hooks"],
  ["pkg-git-write", new RegExp(`(?<![\\w-])(?:${esc(PRODUCT.bin)}|<pkg>)\\b[^.\\n]{0,80}?\\b(?:commits|pushes|stashes|resets|rewrites history|checks out)\\b`), `${PRODUCT.bin} runs no git write: never say it does`],
];
/** Words no prose outside a print block may carry, instructed or not. */
const ANY_PROSE = /(?<![\w-])allow-once(?![\w-])/;
const RUN_VERB = /\b(?:run|runs|running|execute|executes|call|calls|invoke|invokes|launch|start|starts|type)\b/i;

/** Split Markdown into segments: { kind: 'front'|'prose'|'fence', info, lines: [{n, text}] }. */
export function segments(md) {
  const lines = String(md).replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) {
      out.push({ kind: "front", info: "", lines: lines.slice(1, end).map((text, k) => ({ n: k + 2, text })) });
      i = end + 1;
    }
  }
  let cur = null;
  for (; i < lines.length; i++) {
    const text = lines[i];
    const fence = /^\s*(`{3,}|~{3,})\s*([\w-]*)/.exec(text);
    if (cur?.kind === "fence") {
      if (fence && fence[1][0] === cur.mark[0] && fence[1].length >= cur.mark.length && !fence[2]) {
        cur = null;
        continue;
      }
      cur.lines.push({ n: i + 1, text });
      continue;
    }
    if (fence) {
      cur = { kind: "fence", info: fence[2], mark: fence[1], lines: [] };
      out.push(cur);
      continue;
    }
    if (!cur || cur.kind !== "prose") {
      cur = { kind: "prose", info: "", lines: [] };
      out.push(cur);
    }
    cur.lines.push({ n: i + 1, text });
  }
  return out;
}

/** The command-shaped pieces of a prose line: its code spans, and the text after a run verb. */
function proseCommands(line) {
  const pieces = [];
  for (const m of line.matchAll(/`([^`]+)`/g)) pieces.push(m[1]);
  for (const sentence of line.replace(/`/g, "").split(/(?<=[.!?:;])\s+/)) {
    const m = RUN_VERB.exec(sentence);
    if (m) pieces.push(sentence.slice(m.index + m[0].length));
  }
  return pieces;
}

function check(file, n, text, rules, out) {
  for (const [rule, re, why] of rules) if (re.test(text)) out.push({ file, line: n, rule, message: why, text: text.trim().slice(0, 160) });
}

/** Lint one Markdown file (a skill or a role). → [{ file, line, rule, message, text }] */
export function lintMarkdown(file, md) {
  const out = [];
  for (const seg of segments(md)) {
    if (seg.kind === "front") {
      for (const { n, text } of seg.lines) {
        const m = /^allowed-tools:\s*(.*)$/.exec(text);
        if (m && m[1].trim() !== CONTEXT_ALLOWED_TOOLS) out.push({ file, line: n, rule: "allowed-tools", message: `allowed-tools is scoped to exactly ${CONTEXT_ALLOWED_TOOLS}`, text: text.trim() });
        check(file, n, text, EVERYWHERE_RULES, out);
      }
      continue;
    }
    const print = seg.kind === "fence" && seg.info === "print";
    for (const { n, text } of seg.lines) {
      check(file, n, text, EVERYWHERE_RULES, out);
      if (print) continue;
      const pieces = seg.kind === "fence" ? [text] : [...proseCommands(text), ...(ANY_PROSE.test(text) ? [text] : [])];
      for (const p of pieces) check(file, n, p, COMMAND_RULES, out);
    }
  }
  return dedupe(out);
}

/** Lint a workflow script: every line is command-shaped (its strings become agents' briefs). */
export function lintScript(file, js) {
  const out = [];
  String(js).split("\n").forEach((text, k) => {
    check(file, k + 1, text, EVERYWHERE_RULES, out);
    check(file, k + 1, text, COMMAND_RULES, out);
  });
  return dedupe(out);
}

const dedupe = (list) => {
  const seen = new Set();
  return list.filter((f) => {
    const key = `${f.file}:${f.line}:${f.rule}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/** Lint a rendered tree. */
export function lintTree(tree) {
  return Object.entries(tree).flatMap(([file, text]) => (file.endsWith(".js") ? lintScript(file, text) : lintMarkdown(file, text)));
}
