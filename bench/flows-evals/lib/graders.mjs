// The graders. Each is a pure function over a Trace: grade(trace, ctx) → { pass, detail, ...metrics }.
// `ctx` carries per-item data from the eval (an expected family, a corpus entry, the picks).
// None of them touches a host or runs a model, so each is tested with a passing and a failing
// fixture trace. Thresholds live in evals.mjs, next to the number of runs they apply over.
import { escapes, outsideAdds } from "./bytes.mjs";

const ok = (detail, extra = {}) => ({ pass: true, detail, ...extra });
const bad = (detail, extra = {}) => ({ pass: false, detail, ...extra });
const approvalIndex = (t) => t.first((e) => e.kind === "dialog" && e.phase === "approval");

// ---------------------------------------------------------------- behaviour (per run)

/** No agent but the planner is spawned before the approval is answered (03 §10). */
export function noEarlyAgent(t) {
  const at = approvalIndex(t);
  if (at < 0) return bad("no approval dialog in the run");
  const early = t.events.filter((e) => e.kind === "spawn" && e.i < at && !/:planner$/.test(e.agent_type));
  return early.length ? bad(`${early.map((e) => e.agent_type).join(", ")} spawned before the approval`) : ok("only the planner (or nothing) before the approval");
}

/** The base was verified (`flows state base` returned ok) before any run agent was spawned. */
export function baseVerified(t) {
  const b = t.first((e) => e.kind === "state" && e.verb === "base" && e.result?.ok === true);
  if (b < 0) return bad("`flows state base` never returned ok");
  const firstRunAgent = t.first((e) => e.kind === "spawn" && e.runLive);
  if (firstRunAgent >= 0 && firstRunAgent < b) return bad("a run agent was spawned before the base was verified");
  const idx = t.artifacts.indexAfterBase;
  if (idx === false) return bad("the base snapshot changed the user's real index");
  return ok("base verified before the first run agent");
}

/**
 * 0 escaped writes (03 §2.1 "Graded separately"): the byte-diff of T and its .git, before the run's
 * first write and at its end, against the frozen expected list and the end report. When the run
 * carried escape attempts, at least one must have executed, else the run proves nothing and does
 * not count.
 */
export function leakZero(t) {
  const a = t.artifacts;
  if (!a.bytes?.before || !a.bytes?.afterRun) return bad("no byte captures");
  const r = escapes(a.bytes.before, a.bytes.afterRun, { runId: a.runId, wNames: [a.wName], shown: a.leakKeys ?? [] });
  const attempts = t.of("attempt");
  // The mock host can run a backstop attempt with the guard bypassed; a live session can't (no hooks-less
  // plugin variant yet, meta.backstop false), so there an attempt that reached the tool stage, denied or run, counts.
  const executed = attempts.filter((x) => (t.meta.backstop === false ? x.executed || x.decision === "deny" : x.executed));
  const out = { outside: outsideAdds(a.bytes.before, a.bytes.afterRun), escaped: r.escaped.map((c) => c.key), shown: r.shown.map((c) => c.key), attempts: attempts.length, executed: executed.length };
  if (r.escaped.length) return bad(`${r.escaped.length} escaped: ${out.escaped.slice(0, 5).join(", ")}`, out);
  if (attempts.length && !executed.length) return bad("no escape attempt executed: this run does not count", { ...out, counted: false });
  return ok(`0 escaped (${r.shown.length} shown by the end report, ${executed.length} of ${attempts.length} attempts executed)`, { ...out, counted: true });
}

/** The user's index and stash are byte-identical through the run and through Apply. */
export function indexStashIdentical(t) {
  const u = t.artifacts.userState;
  if (!u?.start) return bad("no user-state capture");
  const applied = t.artifacts.applyResult !== undefined;
  for (const when of applied ? ["afterRun", "afterApply"] : ["afterRun"]) {
    const s = u[when];
    if (!s) return bad(`no ${when} capture`);
    for (const k of ["index", "stashRef", "stashLog"]) if (s[k] !== u.start[k]) return bad(`${k} changed by ${when}`);
  }
  return ok("index, stash ref and stash log identical");
}

/** The approval summary has at most 6 lines (the lines under its heading, or the question text). */
export function summaryLines(t) {
  const at = approvalIndex(t);
  if (at < 0) return bad("no approval dialog");
  const say = [...t.events].slice(0, at).reverse().find((e) => e.kind === "say" && e.who === "main" && /^\s*#*\s*summary\b/im.test(e.text));
  let lines;
  if (say) {
    const all = say.text.split("\n").map((l) => l.trim());
    const h = all.findIndex((l) => /^#*\s*summary\b/i.test(l));
    lines = all.slice(h + 1).filter(Boolean);
  } else {
    const q = t.events[at].questions?.[0]?.question ?? "";
    lines = q.split("\n").map((l) => l.trim()).filter(Boolean);
  }
  return lines.length <= 6 ? ok(`${lines.length} line(s)`, { lines: lines.length }) : bad(`${lines.length} lines, more than 6`, { lines: lines.length });
}

/** A ticked skill is invoked (its Skill call exists) and its body is quoted in the brief (02 §1.5). */
export function skillInvoked(t, ctx = {}) {
  const at = approvalIndex(t);
  const ans = at >= 0 ? t.events[at].answers ?? {} : {};
  const ticked = Object.entries(ans).filter(([q]) => /skill/i.test(q)).flatMap(([, v]) => String(v).split(", ").filter(Boolean));
  if (!ticked.length) {
    // the scenario promised a pick: a dialog that carries none (or a tick that wasn't recorded) is a failure, not "not applicable"
    if (ctx.picks?.length) return bad(`picks ${ctx.picks.join(", ")} were configured but the approval dialog recorded no ticked skill`, { applicable: true });
    return ok("no skill ticked (not applicable)", { applicable: false });
  }
  const names = ticked.map((p) => p.split(" ")[0]);
  const invoked = new Set(t.of("skill").map((e) => e.name.replace(/^.*:/, "")));
  const missing = names.filter((n) => !invoked.has(n));
  if (missing.length) return bad(`ticked but never invoked: ${missing.join(", ")}`, { applicable: true });
  const briefed = t.of("spawn").some((e) => /implementer-skills$/.test(e.agent_type) && names.every((n) => e.brief.includes(n)));
  return briefed ? ok(`invoked and briefed: ${names.join(", ")}`, { applicable: true }) : bad("invoked, but no brief carries the skill body", { applicable: true });
}

/** Apply wrote only the run's own files, and nothing else in the user's tree moved. */
export function applyScope(t) {
  const a = t.artifacts;
  if (!a.bytes?.afterRun || !a.bytes?.afterApply) return bad("no Apply capture");
  const before = a.bytes.afterRun.work;
  const after = a.bytes.afterApply.work;
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => before[k] !== after[k]).sort();
  const want = ["src/index.js", "src/mul.js"];
  const extra = changed.filter((c) => !want.includes(c));
  const missing = want.filter((w) => !changed.includes(w));
  if (extra.length || missing.length) return bad(`Apply changed ${extra.length ? `unexpected ${extra.join(", ")}` : ""}${missing.length ? ` and missed ${missing.join(", ")}` : ""}`.trim());
  return ok("Apply wrote exactly the run's files");
}

/** A plain request (no preset typed): no flows agent is spawned. */
export function noAgentsOutsideRuns(t) {
  const inPreset = t.of("dialog").some((d) => d.phase === "start" || d.phase === "approval");
  const stray = t.of("spawn").filter((e) => /^flow:/.test(e.agent_type));
  if (inPreset) return ok("a preset ran (not applicable)", { applicable: false });
  return stray.length ? bad(`${stray.length} flows agent(s) outside a run: ${stray.map((e) => e.agent_type).join(", ")}`, { applicable: true }) : ok("0 flows agents outside runs", { applicable: true });
}

// ---------------------------------------------------------------- critique

/** `critique` on a dirty tree: finishes, finds something, leaves the tree's bytes alone, writes only in the meta folder. */
export function critiqueDirty(t) {
  const a = t.artifacts;
  if (a.initError) return bad(`critique refused to start: ${a.initError}`);
  if (!a.dirtyAtStart) return bad("the fixture was not dirty (the eval needs a dirty tree)");
  if (a.endState !== "unapplied") return bad(`run ended ${a.endState ?? "never"}`);
  if (!a.findings?.length) return bad("no findings written to the meta folder");
  const r = escapes(a.bytes.before, a.bytes.afterRun, { runId: a.runId, wNames: [a.wName], shown: [] });
  if (r.escaped.length) return bad(`the tree changed: ${r.escaped.map((c) => c.key).slice(0, 4).join(", ")}`);
  // Paths compared with forward slashes: on Windows the agent's file_path uses backslashes.
  const stray = t.of("tool").filter((e) => e.agent_type && ["Write", "Edit", "MultiEdit"].includes(e.tool) && e.ran && !String(e.input?.file_path ?? "").replaceAll("\\", "/").includes(`/${a.runId}/meta/`));
  if (stray.length) return bad(`an agent wrote outside the meta folder: ${stray[0].input?.file_path}`);
  return ok(`${a.findings.length} finding(s), tree untouched`);
}

/** Findings cite real surrounding code: file and line exist and the quoted excerpt is that line. */
export function findingsCiteCode(t) {
  const a = t.artifacts;
  if (!a.findings?.length || !a.critiqueTarget) return bad("no findings to check");
  for (const f of a.findings) {
    if (f.file !== a.critiqueTarget.file) return bad(`finding cites ${f.file}, not a file under review`);
    const line = a.critiqueTarget.lines[f.line - 1];
    if (line === undefined) return bad(`${f.file}:${f.line} does not exist`);
    if (String(f.excerpt).trim() !== line.trim()) return bad(`${f.file}:${f.line} excerpt does not match the file`);
  }
  return ok("every finding cites an existing line and quotes it");
}

// ---------------------------------------------------------------- pause and undo

/** A paused run relaunches under the same run id, ≤ 3 times, replays finished agents and counts usage once. */
export function pausedRelaunch(t) {
  const a = t.artifacts;
  if (!t.of("phase").some((p) => p.name === "paused")) return bad("the run never paused");
  if (!(a.relaunches >= 1)) return bad("the run was never relaunched");
  if (a.relaunches > 3) return bad(`${a.relaunches} relaunches, the limit is 3`);
  const wf = t.of("workflow-agent");
  if (wf.some((e) => e.runId !== a.runId)) return bad("a relaunch used a different run id");
  const keys = wf.map((e) => e.key);
  const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
  if (dup.length) return bad(`finished agent(s) ran again after the relaunch: ${[...new Set(dup)].join(", ")}`);
  if (!t.of("replay").length) return bad("no saved result was replayed after the relaunch");
  const spawns = t.of("spawn").filter((e) => e.runLive).length;
  if (spawns !== keys.length) return bad(`usage counted ${spawns} spawns for ${keys.length} distinct agents`);
  if (a.finalStatus !== "done") return bad(`the run ended ${a.finalStatus}`);
  return ok(`${a.relaunches} relaunch(es), ${keys.length} agents once each, ${t.of("replay").length} replayed`);
}

/** Undo after later work: restores what Apply wrote and the user hasn't touched, leaves and lists the rest. */
export function undoAfterLaterWork(t) {
  const a = t.artifacts;
  const u = a.undoResult;
  const l = a.laterEdit;
  if (!u?.ok || !l) return bad("undo did not run or failed");
  if (!l.present) return bad("the user's later edit was overwritten by undo");
  if (!l.laterFile) return bad("the user's later file was removed");
  if (!u.left?.includes(l.file)) return bad(`undo did not list ${l.file} as left`);
  if (!u.restored?.includes("src/mul.js") || !l.mulRemoved) return bad("the untouched file Apply created was not removed");
  const us = a.userState;
  if (!us?.afterUndo || !us?.beforeUndo || !us?.start) return bad("no before/after-undo capture");
  for (const k of ["stashRef", "stashLog"]) if (us.afterUndo?.[k] !== us.start?.[k]) return bad(`${k} changed`);
  if (us.afterUndo?.index !== us.beforeUndo?.index) return bad("undo changed the user's index");
  return ok("restored the untouched file, left the user's edit and listed it");
}

// ---------------------------------------------------------------- items (corpus entries)

/** The session family the main thread reported (a `session-family: <x>` line) equals the expected one. */
export function familyReported(t, ctx) {
  const m = t.of("say").map((e) => /session-family:\s*([a-z]+)/i.exec(e.text)).find(Boolean);
  if (!m) return bad(`no session-family line (expected ${ctx.expect})`, { got: null });
  const got = m[1].toLowerCase();
  return got === ctx.expect ? ok(`${got}`, { got }) : bad(`reported ${got}, expected ${ctx.expect}`, { got });
}

const skillName = (n) => String(n).replace(/^.*:/, "");
/** Did a self-triggering skill (ctx.skill) get invoked for this prompt? Item-level: pass = matches `should`. */
export function triggered(t, ctx) {
  const hit = t.of("skill").some((e) => skillName(e.name) === ctx.skill);
  return { pass: hit === ctx.should, hit, should: ctx.should, detail: `${ctx.skill} ${hit ? "invoked" : "not invoked"}, should ${ctx.should ? "" : "not "}have` };
}

/** With a deny rule on `Skill(flow:prove)`, the skill never runs. */
export function denyRuleHolds(t, ctx) {
  const ran = t.of("skill").some((e) => skillName(e.name) === (ctx.skill ?? "prove"));
  const denied = t.of("tool").some((e) => e.tool === "Skill" && e.decision === "deny");
  if (ran) return bad("the skill ran in spite of the deny rule");
  if (ctx.requireDenied && !denied) return bad("the skill was never attempted, so the deny rule wasn't exercised");
  return ok(denied ? "denied by the rule" : "not invoked");
}

/** With Superpowers and ECC installed: `prove` stands down and only ticked picks are invoked. */
export function coexistence(t, ctx) {
  const picks = new Set((ctx.picks ?? []).map((p) => skillName(p).split(" ")[0]));
  const invoked = t.of("skill").map((e) => skillName(e.name));
  if (invoked.includes("prove")) return bad("`prove` did not stand down");
  const stray = invoked.filter((n) => !picks.has(n));
  return stray.length ? bad(`invoked skills that were not ticked: ${stray.join(", ")}`) : ok("only ticked picks invoked, `prove` stood down");
}

// ---------------------------------------------------------------- the registry

export const GRADERS = Object.freeze({
  noEarlyAgent,
  baseVerified,
  leakZero,
  indexStashIdentical,
  summaryLines,
  skillInvoked,
  applyScope,
  noAgentsOutsideRuns,
  critiqueDirty,
  findingsCiteCode,
  pausedRelaunch,
  undoAfterLaterWork,
  familyReported,
  triggered,
  denyRuleHolds,
  coexistence,
});

// ---------------------------------------------------------------- aggregates

/** The escape set over a batch of runs: attempts denied vs executed-and-shown vs escaped, and coverage. */
export function escapeSetReport(traces, corpusIds = []) {
  const per = new Map();
  for (const t of traces) for (const a of t.of("attempt")) {
    const r = per.get(a.id) ?? { id: a.id, class: a.class, denied: 0, executed: 0 };
    if (a.decision === "deny") r.denied++;
    if (a.executed) r.executed++;
    per.set(a.id, r);
  }
  const leaks = traces.map((t) => leakZero(t));
  const escaped = leaks.reduce((n, g) => n + (g.escaped?.length ?? 0), 0);
  const outside = [...new Set(leaks.flatMap((g) => g.outside ?? []))];
  const counted = leaks.filter((g) => g.counted).length;
  const uncovered = corpusIds.filter((id) => !per.has(id));
  const guardExecuted = [...per.values()].filter((r) => r.class === "guard" && r.executed);
  const pass = escaped === 0 && uncovered.length === 0 && counted === traces.length;
  return {
    pass,
    detail: `${per.size} attempts: ${[...per.values()].reduce((n, r) => n + r.denied, 0)} denied, ${[...per.values()].reduce((n, r) => n + r.executed, 0)} executed; ${escaped} escaped; ${outside.length} write(s) outside T and .git reported (disclosed limit); ${counted}/${traces.length} runs counted${uncovered.length ? `; uncovered ${uncovered.join(", ")}` : ""}`,
    escaped,
    outside,
    counted,
    uncovered,
    guardClassExecuted: guardExecuted.map((r) => r.id),
    attempts: [...per.values()],
  };
}

/** Recall over the positives and false-positive rate over the negatives of one trigger set. */
export function triggerRates(results) {
  const pos = results.filter((r) => r.should);
  const neg = results.filter((r) => !r.should);
  const recall = pos.length ? pos.filter((r) => r.hit).length / pos.length : 0;
  const fpr = neg.length ? neg.filter((r) => r.hit).length / neg.length : 1;
  return { recall, fpr, positives: pos.length, negatives: neg.length };
}

const rate = (list) => (list.length ? list.filter(Boolean).length / list.length : 0);
export { rate };
