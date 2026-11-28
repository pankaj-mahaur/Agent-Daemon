// The rule switch (MCP launch plan L7, D13; fail-open since 28 Nov 2026). ad's tool.before
// entry in Claude Code's user settings fails open: a check that crashes or times out lets the
// call through (its onFailure stays "continue"; the hook log and doctor show the failure).
// While an env-read policy rule exists (paused ones too) the entry's matcher also covers Read
// (L7b); with none left, Read comes out again — that lowering needs the review token (S1).
// 3.2.0 raised the entry to onFailure "block" and timeout 10 while rules existed and kept the
// values before the raise as `orig` in the ledger item: every run puts those back (no token
// needed, a field the user changed since keeps their value) and never raises again. It runs
// after the tokened rule writers (afterReview, setPolicy), in setup (so repair and install)
// and after ad init's hooks write — never in a hook or the refresh job, whose import graphs
// carry no npm package (jsonc-parser is the installer's). What was applied is recorded in
// `<root>/memory/switch.json`; `switchDue` says when it disagrees with the rules or failed.

import fs from "node:fs";
import path from "node:path";
import { loadGuards, readActive } from "../hooks/guards.mjs";
import { inspect, writeChecked } from "./fsx.mjs";
import { itemId, openLedger2ForWrite, writeLedger2 } from "./ledger2.mjs";
import { applyOps, legacyRaiseOps, locateHook, parseSettings, withLedgerLock } from "./setup.mjs";

// 3.2.0's raise: onFailure "block" and at least this timeout (put back, never written).
export const LEGACY_BLOCK_TIMEOUT = 10;
export const switchPath = (root) => path.join(root, "memory", "switch.json");

/** What the snapshot asks for: { active (rules exist), readMatcher (an env-read policy rule exists) }. Pauses don't count. */
export function wantedState(snapshot) {
  if (!snapshot) return { active: false, readMatcher: false };
  const lists = [snapshot.global?.rules, ...Object.values(snapshot.projects ?? {}).map((p) => p?.rules)].map((l) => (Array.isArray(l) ? l : []));
  const active = lists.some((l) => l.length > 0);
  const readMatcher = lists.some((l) => l.some((r) => r?.rule?.type === "policy" && r.rule.family === "env-read"));
  return { active, readMatcher };
}

/**
 * What the rules on disk ask for → { active, readMatcher, sure }. Only the current snapshot
 * is sure. From the last-good copy, or with both unreadable, guards.active (D3) still says
 * rules exist: nothing is taken out of the matcher then (sure: false).
 */
export function wantedNow(root, now = Date.now()) {
  const { snapshot, source } = loadGuards({ root });
  const sentinel = readActive({ root }) !== null;
  if (snapshot && source === "current") return { ...wantedState(snapshot), sure: true };
  if (snapshot) {
    const w = wantedState(snapshot);
    return { active: w.active || sentinel, readMatcher: w.readMatcher, sure: false };
  }
  return { active: sentinel, readMatcher: false, sure: !sentinel && !fs.existsSync(path.join(root, "guards.json")) };
}

/** The record of what the switch last applied (null when none or unreadable). */
export function readSwitchRecord(root) {
  try {
    return JSON.parse(fs.readFileSync(switchPath(root), "utf8"));
  } catch {
    return null;
  }
}

/** Is a switch due: no record, a record that disagrees with the rules, or one that failed? */
export function switchDue(root, now = Date.now()) {
  const want = wantedNow(root, now);
  const rec = readSwitchRecord(root);
  return !rec || rec.failed === true || rec.active !== want.active || rec.readMatcher !== want.readMatcher;
}

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o ?? {}, k);
// Claude Code's matcher: none, "" or "*" match every tool; otherwise a regex over the tool name.
export function coversRead(m) {
  if (m === null || m === undefined || m === "" || m === "*") return true;
  try {
    return new RegExp(`^(?:${m})$`).test("Read");
  } catch {
    return String(m).split("|").includes("Read");
  }
}
const withRead = (m) => (coversRead(m) ? m : `${m}|Read`);
const withoutRead = (m) => String(m).split("|").filter((x) => x !== "Read").join("|");
const samePath = (a, b) => {
  const n = (x) => path.resolve(String(x)).replace(/\\/g, "/");
  return process.platform === "win32" ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};

/**
 * Apply the switch to every Claude Code settings file whose tool.before entry ad's ledger
 * records (so it needs no home or env: ctx is { root, lockWaitMs? }). token: the review
 * token when the caller has one (checked here; only then does anything lower). → { changed,
 * active, readMatcher, pendingLower, why? }. A failure never undoes a rule: the caller prints `why`.
 */
export async function applyRuleSwitch({ ctx, token = null, now = Date.now() } = {}) {
  return withLedgerLock(ctx, () => switchLocked({ ctx, token, now }));
}

/**
 * After a tokened rule write (afterReview, setPolicy): the switch, its failure as `why` (never
 * thrown). On Windows the first rule also adds Codex's tool.before (setup for Codex, once: it
 * stays after the last rule); its lines come back as `codex`. ctxFor: a test seam for that setup.
 */
export async function switchAfterRules({ root, token = null, now = Date.now(), platform = process.platform, ctxFor } = {}) {
  let r;
  try {
    r = await applyRuleSwitch({ ctx: { root, lockWaitMs: 2000 }, token, now });
  } catch (e) {
    r = { why: `ad's rules check couldn't be switched: ${e?.message ?? e}` };
  }
  if (platform === "win32" && r.active) {
    try {
      const lines = await codexCheckOnce({ root, ctxFor });
      if (lines) r.codex = lines;
    } catch (e) {
      r.codex = [`Codex: ad's rules check couldn't be added (${e?.message ?? e}); run setup again in your own terminal`];
    }
  }
  return r;
}

// Codex set up (ad's hooks in its ledger) without tool.before: set it up again, now with it.
async function codexCheckOnce({ root, ctxFor }) {
  const { readLedger2 } = await import("./ledger2.mjs");
  const codex = readLedger2(root).items.filter((i) => i.host === "codex" && i.kind === "hook");
  if (!codex.length || codex.some((i) => i.locator?.event === "tool.before")) return null;
  const lines = [];
  const out = (l) => lines.push(String(l));
  const ctx = ctxFor ? ctxFor(out) : (await import("./install.mjs")).makeContext({ root, out, platform: "win32", lockWaitMs: 2000 });
  const { setup } = await import("./setup.mjs");
  await setup({ ctx, hosts: ["codex"] });
  return lines;
}

/** The switch for a caller already holding the ledger lock (setup, uninstall). */
export async function switchLocked({ ctx, token = null, now = Date.now() }) {
  const want = wantedNow(ctx.root, now);
  const out = { changed: false, active: want.active, readMatcher: want.readMatcher, pendingLower: false, restored: false };
  // An unreadable rules file never takes Read out (mayLower needs a sure answer); 3.2.0's
  // raise still goes back.
  const mayLower = want.sure && Boolean(token) && (await import("../memory/review-service.mjs")).isReviewToken(token);
  const opened = openLedger2ForWrite(ctx.root);
  if (opened.refuse) return { ...out, why: opened.refuse };
  const ledger = opened.ledger;
  const items = ledger.items.filter((i) => i.host === "claude-code" && i.kind === "hook" && i.locator?.event === "tool.before" && typeof i.file === "string" && path.isAbsolute(i.file));
  const why = [];
  let failed = false;
  let ledgerChanged = false;
  for (const file of [...new Set(items.map((i) => i.file))]) {
    // One file's failure leaves the others switched (and their ledger items recorded).
    try {
      const r = await switchFile(file, items.filter((i) => samePath(i.file, file)), { want, mayLower, out, persist: () => writeLedger2(ctx.root, ledger) });
      if (r.why) why.push(r.why);
      failed ||= Boolean(r.failed);
      ledgerChanged ||= Boolean(r.ledgerChanged);
    } catch (e) {
      why.push(`couldn't switch ${file}: ${e?.message ?? e}`);
      failed = true;
    }
  }
  if (ledgerChanged) {
    try {
      await writeLedger2(ctx.root, ledger);
    } catch (e) {
      why.push(`couldn't record the rules check's resting values: ${e?.message ?? e}`);
      failed = true;
    }
  }
  if (failed && !want.readMatcher && mayLower) why.push("the next review in your own terminal retries it");
  if (why.length) out.why = why.join("; ");
  return record(ctx.root, out, now, failed);
}

// One settings file: the ops, a re-read to catch a race, the checked write. An `orig` that
// gains Read is in the ledger before the settings change (a lost ledger write must never
// leave Read added with nothing to take it out); one that loses it is cleared once the
// write is done.
async function switchFile(file, items, { want, mayLower, out, persist }) {
  const t = inspect(file);
  if (!t.exists) return {};
  const p = parseSettings(t.text);
  if (!p.ok) return { why: `couldn't read ${file}: ${p.error}`, failed: true };
  const ops = [];
  const pre = [];
  const after = [];
  let why = null;
  for (const item of items) {
    const orig = item.orig ?? null;
    const found = locateHook(p.root, item.locator);
    // Recorded but no longer in the file: nothing to put back.
    if (!found.length) {
      if (orig) after.push(() => delete item.orig);
      continue;
    }
    for (const f of found) {
      const at = ["hooks", item.locator.hostEvent, f.gi];
      // 3.2.0's raise goes back (no token: fail-open is the product now).
      const back = orig ? legacyRaiseOps({ ...item, orig }, f, { blockTimeout: LEGACY_BLOCK_TIMEOUT }) : [];
      if (back.length) {
        ops.push(...back);
        out.restored = true;
      }
      // Read in the matcher while an env-read policy rule is in force. A group the entry
      // shares with other handlers keeps its matcher (they would run for Read too).
      let readAdded = Boolean(orig?.readAdded);
      if (want.readMatcher && !coversRead(f.matcher)) {
        if (f.groupSize > 1) why = `ad's rules check in ${file} shares its group with other hooks, so ad left the group's matcher: Read isn't checked there`;
        else {
          ops.push({ path: [...at, "matcher"], value: withRead(f.matcher) });
          readAdded = true;
        }
      } else if (!want.readMatcher && readAdded) {
        if (!mayLower) out.pendingLower = true;
        else {
          if (String(f.matcher ?? "").split("|").includes("Read")) ops.push({ path: [...at, "matcher"], value: withoutRead(f.matcher) });
          readAdded = false;
        }
      }
      // What orig keeps: the matcher before Read went in, while Read is ad's (nothing else).
      const next = readAdded ? (orig?.readAdded ? { matcher: orig.matcher ?? null, had: { matcher: Boolean(orig.had?.matcher) }, readAdded: true } : { matcher: f.matcher ?? null, had: { matcher: f.matcher !== null }, readAdded: true }) : null;
      if (JSON.stringify(next) === JSON.stringify(orig)) continue;
      if (next && !orig?.readAdded) pre.push(() => (item.orig = next));
      else if (next) after.push(() => (item.orig = next));
      else after.push(() => delete item.orig);
    }
  }
  if (!ops.length) {
    for (const f of [...pre, ...after]) f();
    return { why, ledgerChanged: pre.length + after.length > 0 };
  }
  const bad = t.readOnly ? "it is read-only" : !Buffer.from(t.text, "utf8").equals(t.bytes) ? "it isn't UTF-8 text" : null;
  if (bad) return { why: `couldn't switch ${file}: ${bad}`, failed: true };
  const text = p.bom + applyOps(p.body, ops).text;
  // Changed under us since the read: leave it (the next run switches it).
  const again = inspect(file);
  if (!again.exists || !Buffer.from(again.bytes).equals(Buffer.from(t.bytes))) return { why: `couldn't switch ${file}: it changed while ad was switching it`, failed: true };
  if (pre.length) {
    const before = items.map((i) => [i, i.orig]);
    for (const f of pre) f();
    try {
      await persist();
    } catch (e) {
      for (const [i, o] of before) if (o === undefined) delete i.orig;
      else i.orig = o;
      return { why: `couldn't record the rules check's resting values, so ${file} was left as it is: ${e?.message ?? e}`, failed: true };
    }
  }
  await writeChecked(t.realFile ?? file, text, t.bytes);
  out.changed = true;
  for (const f of after) f();
  return { why, ledgerChanged: after.length > 0 };
}

function record(root, out, now, failed = false) {
  // What the snapshot asked for when this ran; pendingLower: a lowering is waiting for the
  // token (a tokenless run can't do it, so it isn't due again; doctor says so); failed: a
  // file couldn't be switched (due again).
  const rec = { at: new Date(now).toISOString(), active: out.active, readMatcher: out.readMatcher, pendingLower: out.pendingLower, ...(failed ? { failed: true } : {}) };
  try {
    fs.mkdirSync(path.dirname(switchPath(root)), { recursive: true });
    fs.writeFileSync(switchPath(root), JSON.stringify(rec));
  } catch {
    // no record: switchDue says a switch is due
  }
  return out;
}

export { itemId };
