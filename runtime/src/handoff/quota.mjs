// Quota recognisers (G3.1): did a session stop because the account ran out?
// Text in, {kind, resetsAt, text} or null out. Pure.
//
// Only what the HOST said goes in (an assistant/system/error message at the end of
// a session), never the user's prompts: a user writing "usage limit" must not
// trigger a handoff. Wording changes between host versions, so each pattern is
// loose and the raw text is kept. Sources: docs/memory/cross-agent-handoff.md §Recognisers.

const PATTERNS = [
  // Claude Code, older CLI: "Claude AI usage limit reached|1767225600" (epoch seconds). Unverified on a primary page.
  { kind: "usage-limit", host: "claude-code", re: /Claude AI usage limit reached\|(\d{9,11})/i, epoch: 1 },
  // Claude help-centre wording: "5-hour limit reached - resets 3pm", "You've reached your weekly limit. It resets Mon at 9:00 AM."
  { kind: "usage-limit", host: "claude-code", re: /\b(?:5-hour|session|weekly|opus(?: weekly)?)\s+limit\s+reached\b[^\n]*?\bresets?\s+(?:at\s+)?([^\n.·∙)]{1,40})/i, when: 1 },
  { kind: "usage-limit", host: "claude-code", re: /\byou've reached your (?:5-hour|weekly|session|usage) limit\b(?:[^\n]*?\bresets?\s+(?:at\s+)?([^\n.·∙)]{1,40}))?/i, when: 1 },
  { kind: "usage-limit", host: "claude-code", re: /\byou've hit your limit\b(?:[^\n]*?\bresets?\s+(?:at\s+)?([^\n.·∙)]{1,40}))?/i, when: 1 },
  // Codex: "You've hit your usage limit. … try again in 2 days 20 hours 44 minutes." / "… try again at 3:05 PM."
  { kind: "usage-limit", host: "codex", re: /\byou've hit your usage limit\b(?:[^\n]*?\btry again (?:in|at)\s+([^\n.]{1,60}))?/i, when: 1 },
  // Either host: rate limiting (short, retryable) and context exhaustion.
  { kind: "rate-limit", host: null, re: /\b(?:rate[_ ]limit(?:ed| reached| exceeded|_error)|429 Too Many Requests|exceeded retry limit, last status: 429)\b/i },
  { kind: "context-limit", host: null, re: /\b(?:prompt is too long|context[_ ](?:window|length)[_ ]exceeded|context_length_exceeded|ran out of room in the model's context window)\b/i },
];

const ISO_OR_NULL = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

/** "2 days 20 hours 44 minutes" → ms; null when it isn't a duration. */
export function durationMs(s) {
  const units = { day: 86_400_000, hour: 3_600_000, minute: 60_000, min: 60_000, second: 1000, sec: 1000 };
  let total = 0;
  let hit = false;
  for (const m of String(s).matchAll(/(\d+)\s*(day|hour|minute|min|second|sec)s?\b/gi)) {
    total += Number(m[1]) * units[m[2].toLowerCase()];
    hit = true;
  }
  return hit ? total : null;
}

/**
 * The reset time, as ISO when it can be placed (an epoch or a duration), else the
 * host's own words ("3pm", "Mon at 9:00 AM"): a clock time without a zone is not guessed.
 */
function resetOf(p, m, now) {
  if (p.epoch) return ISO_OR_NULL(Number(m[p.epoch]) * 1000);
  const words = m[p.when]?.trim();
  if (!words) return null;
  const d = durationMs(words);
  return d != null ? ISO_OR_NULL(now + d) : words;
}

/**
 * @param {string} text what the host showed
 * @returns {{kind:"usage-limit"|"rate-limit"|"context-limit", host:string|null, resetsAt:string|null, text:string}|null}
 */
export function recogniseStop(text, { now = Date.now() } = {}) {
  const t = String(text ?? "");
  if (!t) return null;
  for (const p of PATTERNS) {
    const m = t.match(p.re);
    if (m) return { kind: p.kind, host: p.host, resetsAt: resetOf(p, m, now), text: t.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40).trim() };
  }
  return null;
}

/** The first stop among the host's last few messages (newest first). */
export function recogniseTail(hostTexts, { now = Date.now(), last = 3 } = {}) {
  const tail = (hostTexts ?? []).slice(-last).reverse();
  for (const t of tail) {
    const s = recogniseStop(t, { now });
    if (s) return s;
  }
  return null;
}
