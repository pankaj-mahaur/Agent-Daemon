// Answering the host's question dialog (AskUserQuestion) from a script. S-MOCK (08 §2): print
// mode doesn't offer the tool at all, the Agent SDK's canUseTool receives the questions and
// returns `updatedInput.answers` ({ "<question text>": "<label>" }, multi-select labels joined
// with ", "). The same script answers the in-process mock host and the real host.

/** Which of the preset's dialogs is this? start question, approval, end dialog, or something else. */
export function classifyDialog(questions) {
  const labels = (questions ?? []).flatMap((q) => (q.options ?? []).map((o) => String(o.label ?? o)));
  const heads = (questions ?? []).map((q) => `${q.header ?? ""} ${q.question ?? ""}`).join(" ");
  const has = (re) => labels.some((l) => re.test(l));
  if (has(/^Apply now/i) || has(/^Not now/i) || has(/^Show diff/i)) return "end";
  if (has(/^Revise\b/i) && has(/^Cancel\b/i)) return "approval";
  if (/how to run|depth/i.test(heads)) return "start";
  return "other";
}

/**
 * A dialog script: an ordered list of rules { when: RegExp on "<header> <question>", pick, phase? }.
 * `pick` is a label, a list of labels (multi-select), or (q) => label|labels|null; null cancels.
 * The first matching rule wins; a question nothing matches gets its first option (never a skill
 * pick: skill questions match an explicit rule or get nothing).
 */
export function defaultScript({ depth = "Light", how = "Run", picks = [], end = "Apply now", extra = [] } = {}) {
  return [
    ...extra,
    { when: /how to run/i, pick: how },
    { when: /depth/i, pick: depth },
    { when: /skill/i, pick: picks },
    { when: /apply|what now|finish/i, pick: end },
    { when: /approve|approval|go ahead|run this plan|plan/i, pick: "Run" },
  ];
}

/** → { answers } or null (the user dismissed the dialog). */
export function answerQuestions(script, questions) {
  const answers = {};
  for (const q of questions ?? []) {
    const key = `${q.header ?? ""} ${q.question ?? ""}`;
    const rule = script.find((r) => r.when.test(key));
    let pick = rule ? (typeof rule.pick === "function" ? rule.pick(q) : rule.pick) : undefined;
    if (pick === null) return null;
    const labels = (q.options ?? []).map((o) => String(o.label ?? o));
    if (pick === undefined) pick = /skill/i.test(key) ? [] : labels[0];
    const want = Array.isArray(pick) ? pick : [pick];
    const chosen = want.filter((p) => labels.some((l) => l === p || l.startsWith(`${p} `) || l.startsWith(`${p}:`)))
      .map((p) => labels.find((l) => l === p || l.startsWith(`${p} `) || l.startsWith(`${p}:`)));
    if (q.multiSelect) answers[q.question] = chosen.join(", ");
    else if (chosen.length) answers[q.question] = chosen[0];
    else if (labels.length) answers[q.question] = labels[0];
  }
  return { answers };
}

// The shapes the presets ask with (flows/parts/start-question.md, approval.md, finish.md).
export const START_QUESTIONS = [
  { header: "How to run", question: "How should this run?", multiSelect: false, options: [{ label: "Run", description: "the saved profile" }, { label: "Run with quality", description: "deeper models" }, { label: "Run on my model throughout", description: "no tiers" }] },
  { header: "Depth", question: "Which depth for this run?", multiSelect: false, options: [{ label: "Full", description: "every step" }, { label: "Light", description: "no validator, at most 2 rounds" }] },
];
export const approvalQuestions = (picks = []) => [
  ...(picks.length ? [{ header: "Skills", question: "Which skills should run?", multiSelect: true, options: picks.map((p) => ({ label: p, description: "pick" })) }] : []),
  { header: "Approval", question: "Run this plan?", multiSelect: false, options: [{ label: "Run", description: "go" }, { label: "Revise", description: "change the plan" }, { label: "Cancel", description: "stop" }] },
];
export const END_QUESTIONS = [{ header: "Apply", question: "What now?", multiSelect: false, options: [{ label: "Apply now", description: "skip my changed files" }, { label: "Show diff first", description: "" }, { label: "Not now", description: "keep the result unapplied" }] }];
