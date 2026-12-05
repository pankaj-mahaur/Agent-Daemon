// What the flows layer ships (F1-lite plus F1f's `fix` and `project`), by kind (plugin-skills-workflows 02 §0, §2, §4), and the host's bundled
// skill names no flows name may take (S-PLUGIN, 08 §6; O19 renamed `verify` to `prove`).
// Data only; the checks in validate.mjs and budgets.mjs read it.

/** The F1-lite presets, and the ones only F1-full ships (O3: an install with both is a full version). */
export const LITE_PRESETS = Object.freeze(["build", "iterate", "critique", "parallel"]);
export const FULL_PRESETS = Object.freeze(["fix", "project"]);
export const PRESETS = Object.freeze([...LITE_PRESETS, ...FULL_PRESETS]);
export const TYPED_BLOCKS = Object.freeze(["plan", "retro", "apply", "undo"]);
/** F5: typed blocks after F1 (`evolve`: an improved copy of a user's skill, review-gated). */
export const LATER_BLOCKS = Object.freeze(["evolve"]);
/** Self-triggering skills: the only ones in the host's listing (03 §4). */
export const MODEL_SKILLS = Object.freeze(["next", "prove"]);
export const ROLES = Object.freeze(["scout", "planner", "implementer", "implementer-skills", "tester", "reviewer", "validator", "evaluator", "integrator", "researcher"]);
export const WORKFLOWS = Object.freeze(["build-run", "iterate-run", "critique-run", "parallel-run", "fix-run", "project-run"]);

/** Roles that only read: no shell, no edits, no Skill tool. */
export const READ_ONLY_ROLES = Object.freeze(["scout", "planner", "reviewer", "validator", "evaluator", "researcher"]);
/**
 * Web tools: only the researcher gets them, and then no repo-reading tools (owner, 5 Dec 2026):
 * a fetched page could otherwise steer a role into reading the user's files and sending them out in a URL.
 */
export const WEB_TOOLS = Object.freeze(["WebSearch", "WebFetch"]);
export const WEB_ROLES = Object.freeze(["researcher"]);
/** The only role with the Skill tool (02 §1.6). */
export const SKILL_ROLE = "implementer-skills";
export const READ_TOOLS = Object.freeze(["Read", "Grep", "Glob"]);

/**
 * Skills Claude Code bundles (2.1.332, S-PLUGIN, plus the bundled skills this host lists):
 * a bare `/verify` goes to the bundled one, so no flows name may equal any of these.
 */
export const HOST_BUNDLED = Object.freeze([
  "verify", "run", "debug", "batch", "simplify", "code-review", "loop", "goal",
  "schedule", "init", "security-review", "review", "ship", "steward", "update-config",
  "keybindings-help", "claude-api", "workflow-authoring", "plugin-authoring", "fewer-permission-prompts",
]);
