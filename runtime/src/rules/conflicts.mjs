// The rule-conflict detector (Phase D G1.6). Across the rules lock (your rules) and an
// accepted project policy, it finds pairs that
//   contradict: one allows (a policy allow entry) and the other asks or stops, and some
//               call matches both;
//   shadow:     both block (or both allow) and one covers the other at least as strictly
//               (deny over ask), so the covered one never decides a call.
// A narrower entry that escalates (a deny inside an ask) is no conflict.
//
// Entries use the neutral shape project-policy.mjs compiles to: {kind: command | write |
// target, effect: deny | ask | allow, origin, ...}. Matching is decided on the patterns
// alone (no call), so it is an approximation; the labelled set in
// test/corpora/rule-conflicts holds it to precision ≥ 0.8. Pure: no fs.

import { globsMatch } from "./paths.mjs";
import { DEPLOY_PROGRAMS } from "./project-policy.mjs";

const SEV = { allow: 0, ask: 1, deny: 2 };
const blocks = (e) => e.effect === "ask" || e.effect === "deny";
const list = (v) => (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []);

/** A rules-lock entry ({id, decision, rule}) as a neutral entry; null for kinds the detector skips. */
export function fromLockRule(r) {
  const rule = r?.rule;
  const effect = r?.decision === "deny" ? "deny" : "ask";
  const origin = `rule ${r?.id ?? "?"}`;
  if (rule?.type === "command" && typeof rule.program === "string") return { kind: "command", effect, origin, program: rule.program, subcommands: list(rule.subcommands), flags: list(rule.flags), branches: list(rule.branches) };
  if (rule?.type === "write") return { kind: "write", effect, origin, globs: list(rule.globs), except: [] };
  return null; // the starter safety policy's families and unknown kinds
}

// ---- command patterns ----------------------------------------------------------------------

const CLUSTER = /^-[A-Za-z]{1,3}$/;
const letters = (f) => new Set(f.slice(1));

/** Does every call carrying flag `b` also carry flag `a` (so a rule on `a` sees it)? */
function flagImplies(b, a) {
  if (a === b) return true;
  if (CLUSTER.test(a) && CLUSTER.test(b)) return [...letters(a)].every((l) => letters(b).has(l));
  return false;
}

function commandCovers(A, B) {
  if (A.program !== B.program) return false;
  const as = list(A.subcommands);
  const bs = list(B.subcommands);
  if (as.length && !(bs.length && bs.every((s) => as.includes(s)))) return false;
  const af = list(A.flags);
  const bf = list(B.flags);
  if (af.length && !(bf.length && bf.every((b) => af.some((a) => flagImplies(b, a))))) return false;
  const ab = list(A.branches);
  const bb = list(B.branches);
  if (ab.length && !(bb.length && bb.every((x) => ab.includes(x)))) return false;
  return true;
}

function commandIntersects(A, B) {
  if (A.program !== B.program) return false;
  const as = list(A.subcommands);
  const bs = list(B.subcommands);
  if (as.length && bs.length && !as.some((s) => bs.includes(s))) return false;
  const ab = list(A.branches);
  const bb = list(B.branches);
  if (ab.length && bb.length && !ab.some((x) => bb.includes(x))) return false;
  // Flags: a call may carry every flag either names (taken literally).
  return true;
}

// ---- path patterns -------------------------------------------------------------------------

/** Concrete paths a glob matches, for testing another glob against (several spellings of each wildcard). */
function samples(glob) {
  const out = new Set();
  for (const [deep, star] of [["q1/q2", "q3"], ["", "zz9"], ["k7", "a.b"]]) {
    let s = glob.replace(/\*\*\/?/g, (m) => (deep ? deep + (m.endsWith("/") ? "/" : "") : "")).replace(/\*/g, star).replace(/\?/g, "z");
    s = s.replace(/\/+/g, "/").replace(/^\//, "");
    if (s) out.add(s);
  }
  return [...out];
}

const pathMatches = (globs, p) => globsMatch(globs, p);

function writeCovers(A, B) {
  return list(B.globs).every((bg) => {
    const ss = samples(bg);
    return ss.every((p) => pathMatches(A.globs, p) && !(A.except?.length && pathMatches(A.except, p)));
  }) && !list(B.globs).some((bg) => samples(bg).some((p) => A.except?.length && pathMatches(A.except, p)));
}

function writeIntersects(A, B) {
  const hit = (X, Y) => list(Y.globs).some((g) => samples(g).some((p) => pathMatches(X.globs, p) && !(X.except?.length && pathMatches(X.except, p))));
  return hit(A, B) || hit(B, A);
}

// ---- production targets --------------------------------------------------------------------

const programsOf = (t) => (t.programs?.length ? t.programs : DEPLOY_PROGRAMS);

function covers(A, B) {
  if (A.kind === "command" && B.kind === "command") return commandCovers(A, B);
  if (A.kind === "write" && B.kind === "write") return writeCovers(A, B);
  if (A.kind === "target" && B.kind === "target") return programsOf(B).every((p) => programsOf(A).includes(p)) && B.values.every((v) => A.values.includes(v));
  // Every call of a program, against a target on that program alone.
  if (A.kind === "command" && B.kind === "target") return !list(A.subcommands).length && !list(A.flags).length && !list(A.branches).length && programsOf(B).length === 1 && programsOf(B)[0] === A.program;
  return false;
}

function intersects(A, B) {
  if (A.kind === "command" && B.kind === "command") return commandIntersects(A, B);
  if (A.kind === "write" && B.kind === "write") return writeIntersects(A, B);
  if (A.kind === "target" && B.kind === "target") return programsOf(A).some((p) => programsOf(B).includes(p));
  const t = A.kind === "target" ? A : B.kind === "target" ? B : null;
  const c = A.kind === "command" ? A : B.kind === "command" ? B : null;
  if (t && c) return programsOf(t).includes(c.program); // the command may carry the target's value
  return false;
}

/**
 * Classify one pair. → {type: "contradiction"|"shadow", covering?, covered?, note} | null
 */
export function classifyPair(A, B) {
  if (!A || !B) return null;
  const aAllow = A.effect === "allow";
  const bAllow = B.effect === "allow";
  if (aAllow !== bAllow) {
    const allow = aAllow ? A : B;
    const block = aAllow ? B : A;
    return intersects(allow, block) ? { type: "contradiction", allow: allow.origin, block: block.origin, note: `${allow.origin} allows calls ${block.origin} ${block.effect === "deny" ? "stops" : "asks before"}` } : null;
  }
  if (aAllow && bAllow) {
    if (covers(A, B)) return { type: "shadow", covering: A.origin, covered: B.origin, note: `${B.origin} adds nothing: ${A.origin} already allows it` };
    if (covers(B, A)) return { type: "shadow", covering: B.origin, covered: A.origin, note: `${A.origin} adds nothing: ${B.origin} already allows it` };
    return null;
  }
  if (!blocks(A) || !blocks(B)) return null;
  if (covers(A, B) && SEV[A.effect] >= SEV[B.effect]) return { type: "shadow", covering: A.origin, covered: B.origin, note: `${B.origin} never decides: ${A.origin} covers it${A.effect === B.effect ? "" : " and stops it first"}` };
  if (covers(B, A) && SEV[B.effect] >= SEV[A.effect]) return { type: "shadow", covering: B.origin, covered: A.origin, note: `${A.origin} never decides: ${B.origin} covers it${A.effect === B.effect ? "" : " and stops it first"}` };
  return null;
}

/**
 * Every conflict among entries (rules-lock rules converted with fromLockRule, policy entries
 * as compiled). Policy allows only carve out the policy, so an allow against a rule is still
 * reported: the two say opposite things about the same calls.
 * @returns {{type:string, note:string}[]}
 */
export function findConflicts(entries) {
  const es = entries.filter(Boolean);
  const out = [];
  for (let i = 0; i < es.length; i++) {
    for (let j = i + 1; j < es.length; j++) {
      const c = classifyPair(es[i], es[j]);
      if (c) out.push(c);
    }
  }
  return out;
}

/** The doctor / readiness line: → {ok, note}. */
export function conflictSummary(conflicts) {
  const n = (t) => conflicts.filter((c) => c.type === t).length;
  const contra = n("contradiction");
  const shadow = n("shadow");
  if (!contra && !shadow) return { ok: true, note: "no conflicting rules" };
  const parts = [];
  if (contra) parts.push(`${contra} contradiction${contra === 1 ? "" : "s"}`);
  if (shadow) parts.push(`${shadow} shadowed`);
  return { ok: contra === 0, note: `${parts.join(", ")}: \`ad rules policy conflicts\`` };
}
