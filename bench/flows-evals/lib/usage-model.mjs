// Token model shared by the mock host (synthetic usage events) and the budget estimator.
// Sizes come from S-MOCK (08 §2): request body characters of the first request of a main
// thread (~49 K), a typed read-only role (~5.5 K) and a default workflow agent (~27 K); the
// flows scripts pass `agentType`, so a role agent is the common case. Characters / 3.5 ≈ tokens.
// These are estimates for planning a live pass; the first live pass measures the real ones.

export const CHARS_PER_TOKEN = 3.5;
export const PREFIX_TOKENS = Object.freeze({
  main: Math.round(49000 / CHARS_PER_TOKEN),
  role: Math.round(5500 / CHARS_PER_TOKEN),
  workflowAgent: Math.round(27000 / CHARS_PER_TOKEN),
});

/** Usage of one conversation of `turns` model requests: the prefix is written once, then read. */
export function conversationUsage(kind, turns, { outPerTurn = 350, freshPerTurn = 450 } = {}) {
  const prefix = PREFIX_TOKENS[kind] ?? PREFIX_TOKENS.role;
  const t = Math.max(1, turns);
  // each turn re-reads the prefix plus what the conversation has grown by (tool results)
  const growth = Array.from({ length: t }, (_, i) => i * 600).reduce((a, b) => a + b, 0);
  return { input: t * freshPerTurn, output: t * outPerTurn, cacheCreate: prefix, cacheRead: (t - 1) * prefix + growth };
}

/** Rough turns per agent role (a role agent runs a handful of Bash calls and a report). */
export const ROLE_TURNS = Object.freeze({ scout: 5, planner: 6, implementer: 9, "implementer-skills": 10, tester: 8, reviewer: 7, validator: 5, evaluator: 3, integrator: 6 });
