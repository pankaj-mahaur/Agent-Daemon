// FD33 wiring (owner decision O15, 6 Dec 2026): the `flows-profile-check` step, and with it
// `Workflow|Agent` in Claude Code's tool.before matcher, is installed only while
// `flows enforce on` is set. `flows enforce off` and `flows uninstall` put the matcher back
// byte for byte. Each change is a ledger item of kind "hook-matcher" in flows' own ledger
// (<ad root>/flows/ledger.json), so uninstall takes back exactly what flows changed and
// nothing else. Only Claude Code's user settings file is touched: the other host has no Workflow or
// Agent tool and never gets the matcher. The settings file is never created here: with no
// tool.before entry of ad's in it, enforcement is "on, not wired" until setup writes one.

import fs from "node:fs";
import path from "node:path";
import { routesFor, classifyHandler } from "../hooks/routes.mjs";
import { loadGuards } from "../hooks/guards.mjs";
import { applyOps, claudeSettingsFile, parseSettings } from "../memory-install/setup.mjs";
import { inspect, writeChecked } from "../memory-install/fsx.mjs";
import { dropItem, openLedger2ForWrite, upsertItem, writeLedger2 } from "../memory-install/ledger2.mjs";
import { flowsLedgerFile, withFlowsLedgerLock } from "./allow-write.mjs";

const toolBefore = (steps) => routesFor(steps, "claude").find((r) => r.event === "tool.before");
/** The default matcher (enforce off) and the wired one (enforce on). */
export const BASE_MATCHER = toolBefore([]).matcher;
export const WIRED_MATCHER = toolBefore(["flows-profile-check"]).matcher;
const KIND = "hook-matcher";
const HOST = "claude-code";

// ad's tool.before groups in a settings object: [{gi, matcher, script}].
function toolBeforeGroups(root) {
  const groups = root?.hooks?.PreToolUse;
  if (!Array.isArray(groups)) return [];
  const out = [];
  groups.forEach((g, gi) => {
    const hs = Array.isArray(g?.hooks) ? g.hooks : [];
    const info = hs.map((h) => classifyHandler(h, { hostEvent: "PreToolUse", matcher: g?.matcher })).find((i) => i?.event === "tool.before");
    if (info) out.push({ gi, matcher: typeof g?.matcher === "string" ? g.matcher : null, script: info.script ?? null });
  });
  return out;
}

const ctxOf = ({ home, env = process.env, root }) => ({ home, env, root });

/**
 * Change ad's tool.before matcher(s) from `from` to `to`, recording (on) or dropping (off)
 * the ledger items. → {code, lines}
 */
async function swap(o, on) {
  const ctx = ctxOf(o);
  const file = claudeSettingsFile(ctx);
  return withFlowsLedgerLock(ctx.root, async () => {
    const ledgerFile = flowsLedgerFile(ctx.root);
    const opened = openLedger2ForWrite(ctx.root, { now: o.now, file: ledgerFile });
    if (opened.refuse) return { code: 2, lines: [opened.refuse] };
    const ledger = opened.ledger;
    const mine = ledger.items.filter((i) => i.kind === KIND && i.host === HOST);
    const t = inspect(file);
    const lines = [];
    let text = t.exists ? t.text : null;
    const p = text === null ? null : parseSettings(text);
    if (text !== null && !p.ok) return { code: 1, lines: [`hooks: ${file}: ${p.error}; the matcher was left as it is`] };
    const groups = p ? toolBeforeGroups(p.root) : [];
    const ops = [];
    const record = [];
    if (on) {
      const targets = groups.filter((g) => g.matcher === BASE_MATCHER);
      for (const g of targets) {
        ops.push({ path: ["hooks", "PreToolUse", g.gi, "matcher"], value: WIRED_MATCHER });
        record.push(g);
      }
      if (!targets.length && !groups.some((g) => g.matcher === WIRED_MATCHER)) lines.push("hooks: no tool.before entry of ad's in Claude Code's settings yet; run setup, then `flows enforce on` again to wire the check");
    } else {
      for (const item of mine) {
        const live = groups.find((g) => g.matcher === item.value?.to && (!item.locator?.script || g.script === item.locator.script));
        if (live) ops.push({ path: ["hooks", "PreToolUse", live.gi, "matcher"], value: item.value.from });
        else if (groups.some((g) => g.script === item.locator?.script)) lines.push("hooks: the tool.before matcher was changed since flows wired it; left as it is");
        dropItem(ledger, item.id);
      }
    }
    for (const g of record) upsertItem(ledger, { host: HOST, kind: KIND, file, locator: { hostEvent: "PreToolUse", event: "tool.before", script: g.script }, value: { from: BASE_MATCHER, to: WIRED_MATCHER }, now: o.now });
    const saveLedger = async () => {
      if (ledger.items.length) await writeLedger2(ctx.root, ledger, { file: ledgerFile });
      else if (fs.existsSync(ledgerFile)) fs.rmSync(ledgerFile, { force: true });
    };
    if (ops.length) {
      const plan = { body: p.body, ops };
      let next;
      try {
        next = p.bom + applyOps(plan.body, plan.ops).text;
      } catch (e) {
        return { code: 1, lines: [`hooks: ${e.message}; nothing changed in ${file}`] };
      }
      // On: the ledger first, so a failed settings write leaves an item that reads as gone,
      // never a wired matcher nothing records. Off: the settings first, the items after.
      if (on) await saveLedger();
      // Written only over the bytes it was planned from.
      await writeChecked(t.realFile, next, t.bytes);
    }
    if (!on) await saveLedger();
    if (ops.length) lines.push(on ? "hooks: Workflow and Agent calls now reach the flows profile check (tool.before)" : "hooks: the tool.before matcher is back to what it was");
    return { code: 0, lines };
  });
}

export const wireEnforce = (o) => swap(o, true);
export const unwireEnforce = (o) => swap(o, false);

/** Whether ad's tool.before matcher in Claude Code's settings names Workflow and Agent. */
export function enforceWired(o) {
  try {
    const p = parseSettings(fs.readFileSync(claudeSettingsFile(ctxOf(o)), "utf8"));
    return p.ok && toolBeforeGroups(p.root).some((g) => g.matcher === WIRED_MATCHER);
  } catch {
    return false;
  }
}

/** doctor's line for FD33: off / on + wired / on + not compiled / on + not wired; null when flows never saved it. */
export function enforceDoctorRow(o) {
  let cfg = null;
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(o.root, "flows", "config.json"), "utf8"));
  } catch {}
  if (!cfg?.enforce) return null;
  if (cfg.enforce.value !== "on") return { code: "flows.enforce", ok: true, note: "off (default): Workflow and Agent calls aren't checked" };
  const compiled = Boolean(loadGuards({ root: o.root }).snapshot?.flows);
  const wired = enforceWired(o);
  if (!compiled) return { code: "flows.enforce", ok: false, note: "on, but not compiled into your rules snapshot: run `review` in your own terminal" };
  if (!wired) return { code: "flows.enforce", ok: false, note: "on and compiled, but the tool.before matcher isn't wired: run `flows enforce on` in your own terminal" };
  return { code: "flows.enforce", ok: true, note: "on: compiled and wired (Workflow|Agent in tool.before)" };
}
