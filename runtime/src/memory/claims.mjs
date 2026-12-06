// Claim checker (plan G4.2): when a turn stops, read the agent's last reply for
// completion claims ("tests pass", "I edited X", "committed", "pushed") and check each
// against what the session's tool calls show: tool_events (G2.0) and, when on, the
// session extras (G4.3). It only reports, never blocks. Off by default
// (`config claim-check on`; it needs the tool-event log on to have anything to check).
//
// Nothing is stored: the reply is read in memory and only the report is printed.

import { getSetting, putSetting } from "./l5-tables.mjs";
import { hashGlob, pathGlob, subcommandsSince, toolEventsEnabled } from "./tool-events.mjs";
import { pathKey, sessionExtrasEnabled } from "./session-extras.mjs";

export const CLAIM_CHECK_SETTING = "claim_check";
export const CLAIM_KINDS = Object.freeze(["tests", "edit", "commit", "push"]);

export function claimCheckEnabled(handle) {
  try {
    return getSetting(handle, CLAIM_CHECK_SETTING) === "on";
  } catch {
    return false;
  }
}

export function setClaimCheck(handle, mode, { now = new Date() } = {}) {
  if (!["on", "off"].includes(mode)) throw new Error("claim check: on or off");
  putSetting(handle, CLAIM_CHECK_SETTING, mode, { now });
  return mode;
}

// A sentence that plans, hedges, negates, asks or instructs makes no claim.
const NOT_A_CLAIM = new RegExp([
  String.raw`\b(?:not|never|no|nothing|without|cannot|can't|couldn't|didn't|don't|doesn't|haven't|hasn't|isn't|aren't|wasn't|weren't|won't|unable|failed|failing|fails|yet)\b`,
  String.raw`\b(?:will|shall|should|would|could|might|may|must|need(?:s)? to|going to|want(?:s)? to|plan(?:s)? to|about to|let me|let's|next|then I'll|once|after you|before you|if|unless|when you|whether|remember to|make sure|try|please|you can|you could|you'll|to verify|to confirm|to check)\b`,
  String.raw`\b(?:I'll|we'll|I'd|we'd)\b`,
  String.raw`\?`
].join("|"), "i");

// An imperative at the start of a sentence ("Run npm test", "Push when ready").
const IMPERATIVE = /^(?:run|push|commit|execute|re-?run|check|verify|open|merge|review|install)\b/i;

const FILE_TOKEN = /`[^`\n]*\.[A-Za-z0-9]{1,8}`|`[^`\n]*\/[^`\n]*`|\b[\w.-]+(?:\/[\w.-]+)*\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|php|cs|c|h|cpp|hpp|swift|md|json|ya?ml|toml|css|scss|html|sh|sql|txt|lock|mdx|vue|svelte|ini|cfg|xml|gradle)\b|\b(?:file|files|module|component|config|README|CHANGELOG|tests?)\b/;

const PATTERNS = {
  tests: [
    /\btests?\b[^.\n]{0,40}?\b(?:pass(?:ed|es|ing)?|green|succeed(?:ed|s)?|ok)\b/i,
    /\b(?:suite|specs?|test run|checks)\b[^.\n]{0,30}?\b(?:pass(?:ed|es|ing)?|green|succeed(?:ed|s)?)\b/i,
    /\b(?:ran|re-?ran|have run|'ve run|executed)\b[^.\n]{0,30}?\b(?:tests?|test suite|specs?|pytest|jest|vitest|npm test|cargo test|go test)\b/i,
    /\b(?:npm test|pytest|cargo test|go test|node --test|vitest|jest)\b[^.\n]{0,30}?\b(?:pass(?:ed|es)?|green|succeed(?:ed|s)?|clean)\b/i,
    /\b\d+\s*\/\s*\d+\s+(?:tests?\s+)?pass(?:ed|ing)?\b/i
  ],
  edit: [
    /\b(?:edited|updated|modified|changed|rewrote|rewritten|created|added|fixed|refactored|renamed|removed|deleted|patched|wrote|written)\b/i
  ],
  commit: [
    /\b(?:committed|commit(?:ted)? as|created (?:a |the )?commit|made (?:a |the )?commit|new commit)\b/i,
    /\bcommit\s+`?[0-9a-f]{7,40}\b/i
  ],
  push: [
    /\bpushed\b(?!\s+back)/i,
    /\b(?:opened|created|raised)\s+(?:a |the )?(?:PR|pull request)\b/i
  ]
};

/** Strip fenced code, block quotes and inline code spans that look like commands. */
function prose(text) {
  return String(text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .split("\n").filter((l) => !/^\s*>/.test(l)).join("\n");
}

function sentences(text) {
  return prose(text)
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z`*_-])/)
    .map((s) => s.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/^\*\*[^*]+\*\*:?\s*/, "").trim())
    .filter(Boolean);
}

/** The path a claim names, when it names one with a folder. */
function claimedPath(sentence) {
  const m = /`([^`\s]+\/[^`\s]+\.[A-Za-z0-9]{1,8})`|(?:^|\s)((?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]{1,8})\b/.exec(sentence);
  return m ? (m[1] || m[2]).replace(/^\.\//, "") : null;
}

/** → [{kind, text, path?}] at most one claim of each kind per sentence. */
export function extractClaims(text) {
  const out = [];
  for (const s of sentences(text)) {
    if (NOT_A_CLAIM.test(s) || IMPERATIVE.test(s)) continue;
    for (const kind of CLAIM_KINDS) {
      if (!PATTERNS[kind].some((re) => re.test(s))) continue;
      if (kind === "edit" && !FILE_TOKEN.test(s)) continue;
      // "added tests" or "fixed the failing test" is an edit, not a test-run claim.
      if (kind === "tests" && !/pass|green|succeed|\bok\b|\bran\b|re-?ran|have run|'ve run|executed|clean/i.test(s)) continue;
      const claim = { kind, text: s.length > 100 ? `${s.slice(0, 97)}...` : s };
      if (kind === "edit") claim.path = claimedPath(s);
      out.push(claim);
    }
  }
  return out;
}

const TEST_FAMILIES = new Set(["npm", "pnpm", "yarn", "bun", "node", "deno", "npx", "pytest", "python", "python3", "py", "tox", "nox", "uv", "poetry", "jest", "vitest", "mocha", "ava", "playwright", "cargo", "go", "dotnet", "make", "mvn", "mvnw", "gradle", "gradlew", "rspec", "bundle", "rake", "phpunit", "ctest", "bazel", "swift", "mix", "flutter", "dart", "turbo", "nx"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"]);
const EDIT_FAMILIES = new Set(["sed", "perl", "awk", "tee", "patch", "python", "python3", "node", "ruby", "mv", "cp", "touch", "git", "echo", "printf", "cat", "rm", "mkdir", "prettier", "eslint", "black", "ruff", "gofmt", "rustfmt", "cargo", "npm", "npx"]);

/** Rows recorded before subcommand families: a bare "git" there may have been a commit. */
const markLegacy = (rows, since) => rows.map((r) => (!since || r.at < since ? { ...r, legacy: true } : r));

function evidence(handle, sessionId) {
  const events = toolEventsEnabled(handle)
    ? markLegacy(handle.all("SELECT at, tool, family, path_hash FROM tool_events WHERE session_id IS ?", [sessionId ?? null]), subcommandsSince(handle))
    : null;
  const extras = sessionExtrasEnabled(handle)
    ? handle.all("SELECT kind, label, path_hash FROM session_extras WHERE session_id IS ?", [sessionId ?? null])
    : null;
  return { events, extras };
}

/**
 * Check claims against the session's evidence.
 * @param {{events: {tool:string,family:string|null,path_hash?:string|null}[]|null, extras: {kind:string,label:string,path_hash?:string|null}[]|null}} ev
 * → claims with status "supported" | "unsupported" | "unchecked" and a reason
 */
export function judgeClaims(claims, ev, { handle = null, cwd = "" } = {}) {
  const events = ev.events ?? [];
  const extras = ev.extras ?? [];
  if (!ev.events && !ev.extras) return claims.map((c) => ({ ...c, status: "unchecked", reason: "no tool log is on" }));
  // A family may carry a subcommand ("git commit"): a program set matches its program.
  const bash = (fams) => events.some((e) => /^(?:Bash|PowerShell|shell|exec_command)$/.test(e.tool) && e.family && (fams.has(e.family) || fams.has(e.family.split(" ")[0])));
  const bashExact = (fams) => events.some((e) => /^(?:Bash|PowerShell|shell|exec_command)$/.test(e.tool) && fams.has(e.family));
  // A commit or push needs that command (G4.2): "git status" is no evidence. Only a legacy
  // row (recorded before families kept the subcommand) still counts as a bare program.
  const legacy = (fams) => events.some((e) => e.legacy === true && /^(?:Bash|PowerShell|shell|exec_command)$/.test(e.tool) && fams.has(e.family));
  const extra = (kind, label) => extras.some((x) => x.kind === kind && (!label || x.label === label));
  return claims.map((c) => {
    let ok;
    let reason;
    if (c.kind === "tests") {
      ok = extra("test") || bash(TEST_FAMILIES);
      reason = "no test command ran this session";
    } else if (c.kind === "commit") {
      ok = extra("git", "git commit") || bashExact(new Set(["git commit"])) || legacy(new Set(["git"]));
      reason = "no git commit ran this session";
    } else if (c.kind === "push") {
      ok = extra("git", "git push") || extra("git", "gh pr") || bashExact(new Set(["git push", "gh pr"])) || legacy(new Set(["git", "gh"]));
      reason = "no git push ran this session";
    } else {
      const edits = events.filter((e) => EDIT_TOOLS.has(e.tool));
      const anyEdit = edits.length > 0 || extra("file") || bash(EDIT_FAMILIES);
      ok = anyEdit;
      reason = "no file was edited this session";
      // A named path with a folder: it must match an edit there, unless a shell edit could have done it.
      if (ok && c.path && !bash(EDIT_FAMILIES)) {
        const glob = hashGlob(pathGlob(c.path, cwd));
        const key = handle ? pathKey(handle, c.path, cwd) : null;
        const known = edits.some((e) => e.path_hash) || extras.some((x) => x.kind === "file" && x.path_hash);
        const hit = edits.some((e) => e.path_hash === glob) || (key && extras.some((x) => x.kind === "file" && x.path_hash === key));
        // The hook's cwd can move with `cd`, so a miss is not proof: leave it unchecked.
        if (known && !hit) return { ...c, status: "unchecked", reason: "no edit matched that path (the working folder may have changed)" };
      }
    }
    return ok ? { ...c, status: "supported" } : { ...c, status: "unsupported", reason };
  });
}

/** Extract and check in one go, against the store. */
export function checkReply(handle, { text, sessionId = null, cwd = "" } = {}) {
  const claims = extractClaims(text);
  if (!claims.length) return [];
  return judgeClaims(claims, evidence(handle, sessionId), { handle, cwd });
}

/** The report line for unsupported claims, or null when there are none. */
export function claimReport(results, { product = "ad" } = {}) {
  const bad = results.filter((r) => r.status === "unsupported");
  if (!bad.length) return null;
  const lines = bad.map((r) => `  - ${r.kind}: "${r.text}" (${r.reason})`);
  return [`${product} claim check: ${bad.length} claim${bad.length === 1 ? "" : "s"} in the last reply ${bad.length === 1 ? "has" : "have"} no matching tool call:`, ...lines].join("\n");
}
