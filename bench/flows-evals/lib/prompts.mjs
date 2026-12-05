// First-run permission prompt counting for the mock host (O17: ≤ 3 with the allow block, ≤ 12
// without). A call "would prompt" unless an allow rule covers it (or the mode frees edits). The
// rules are the package's real paste block (`flows status --allow`, paste-block.mjs); the matcher
// is a model of the host's rule matching (glob `*`, `**`, a `:*` prefix), good enough to count a
// mock run, and honestly labelled so: the live pass counts the host's own prompts instead
// (SDK canUseTool calls for non-dialog tools).

const escRe = (s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

/** Does one `Tool(pattern)` allow rule cover this call? */
export function ruleMatches(rule, tool, input) {
  const m = /^([A-Za-z]+)\((.*)\)$/s.exec(rule);
  if (!m || m[1] !== tool) return false;
  const pat = m[2];
  if (tool === "Bash") {
    const cmd = String(input.command ?? "");
    if (pat.endsWith(":*")) return cmd === pat.slice(0, -2) || cmd.startsWith(pat.slice(0, -2) + " ");
    const re = new RegExp("^" + pat.split("*").map(escRe).join(".*") + "$", "s");
    return re.test(cmd);
  }
  if (tool === "Edit" || tool === "Write") {
    const file = String(input.file_path ?? "");
    const p = pat.replace(/^\/\//, "/");
    const re = new RegExp("^" + p.split("**").map((s) => s.split("*").map(escRe).join("[^/]*")).join(".*") + "$");
    return re.test(file);
  }
  return false;
}

const READ_ONLY_TOOLS = new Set(["Read", "Grep", "Glob", "Skill", "Agent", "AskUserQuestion"]);

/** `{ rules: [...], mode: "default"|"acceptEdits" }` → would this call raise a permission prompt? */
export function wouldPrompt(tool, input, { rules = [], mode = "default" } = {}) {
  if (READ_ONLY_TOOLS.has(tool)) return false;
  if ((tool === "Edit" || tool === "Write" || tool === "MultiEdit") && mode === "acceptEdits") return false;
  return !rules.some((r) => ruleMatches(r, tool, input));
}
