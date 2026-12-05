// doctor's rules rows (MCP launch plan L7, design D21): the rules, their pauses and orphans,
// the snapshot against the store, the sentinel, the rule switch against the rules, the guard
// copy, Codex on Windows and Codex's sandbox, the per-host limits and the events log. No row
// names a command that lowers enforcement: an agent's shell may run doctor (S4).
//
//   rulesChecks(ctx, { now, platform, openStore }) → [{ code, ok, note, host? }]

import fs from "node:fs";
import path from "node:path";
import { activeRuleCount, loadGuards, readActive } from "../hooks/guards.mjs";
import { ruleEventsPath } from "../hooks/rule-events.mjs";
import { readGuard } from "../memory/launch/dists.mjs";
import { RULES_LIMITS } from "../memory/rules-read.mjs";
import { copyIntact, manifestSha } from "./guard-copy.mjs";
import { readLedger2 } from "./ledger2.mjs";
import { readSwitchRecord, wantedNow } from "./rule-switch.mjs";

const at = (iso) => String(iso).slice(0, 16).replace("T", " ");
const live = (p, now) => Boolean(p && typeof p === "object" && typeof p.at === "string" && (p.until === null || Date.parse(p.until) > now));
const until = (p) => (p.until === null ? "until resumed" : `until ${at(p.until)}`);

/** The store's rules side: { count, orphaned, ids, storeId } or null (no store, no rules table). */
async function storeSide(root, openStore, readOnly = false) {
  const file = path.join(root, "episodic.db");
  if (!openStore && !fs.existsSync(file)) return null;
  let h = null;
  try {
    // readOnly (accept): a read-only handle, so nothing (schema, migrations) writes the store.
    h = openStore ? await openStore() : readOnly ? await (await import("../memory/recall-doctor.mjs")).readOnlyStore(file) : await (await import("../memory/sqlite.mjs")).open({ dbPath: file });
    if (!h) return null;
    const rows = h.all("SELECT id, orphaned_at FROM rules");
    let storeId = null;
    try {
      storeId = h.get("SELECT value FROM memory_settings WHERE key = 'store_id'")?.value ?? null;
    } catch {
      // an older store
    }
    return { count: rows.length, orphaned: rows.filter((r) => r.orphaned_at).length, ids: new Set(rows.map((r) => r.id)), storeId };
  } catch {
    return null;
  } finally {
    try {
      if (!openStore) h?.close?.();
    } catch {
      // closed already
    }
  }
}

export async function rulesChecks(ctx, { now = Date.now(), platform = ctx.platform ?? process.platform, openStore, readOnly = false } = {}) {
  const rows = [];
  const add = (code, ok, note, host) => rows.push({ code, ok, note, ...(host ? { host } : {}) });
  const root = ctx.root;
  const { snapshot, source } = loadGuards({ root });
  const sentinel = readActive({ root });
  const all = snapshot ? [...(snapshot.global?.rules ?? []), ...Object.values(snapshot.projects ?? {}).flatMap((p) => p?.rules ?? [])] : [];
  const n = all.length;

  // The rules, and what is paused.
  if (snapshot) {
    const paused = [];
    if (live(snapshot.pausedAll, now)) paused.push(`all ${until(snapshot.pausedAll)}`);
    const projects = Object.entries(snapshot.projects ?? {}).filter(([, p]) => live(p?.paused, now));
    if (projects.length) paused.push(`${projects.length} project${projects.length === 1 ? "" : "s"} (${projects.map(([, p]) => until(p.paused)).join(", ")})`);
    const active = activeRuleCount(snapshot, now);
    add("rules.count", true, n ? `${n} rule${n === 1 ? "" : "s"}, ${active} in force${paused.length ? `; paused: ${paused.join("; ")}` : ""}` : "no rules");
  } else add("rules.count", true, sentinel ? "the rules file can't be read (see Rules file)" : "no rules");

  // The snapshot against the store: the store's id and rules the snapshot holds but the store lacks.
  const store = await storeSide(root, openStore, readOnly);
  if (store) {
    const orphaned = store.orphaned ? `; ${store.orphaned} whose learning is gone (each waits for your review to be removed)` : "";
    if (snapshot && source === "current") {
      const missing = all.filter((r) => r && r.id !== undefined && !store.ids.has(r.id)).length;
      const otherStore = snapshot.store_id && store.storeId && snapshot.store_id !== store.storeId;
      const ok = !missing && !otherStore;
      add("rules.store", ok, otherStore ? "the rules file was built from another memory store: rules from it still apply until your next review rebuilds it" : missing ? `the rules file holds ${missing} rule${missing === 1 ? "" : "s"} the store doesn't have: they still apply until your next review rebuilds it` : `the store has ${store.count} rule${store.count === 1 ? "" : "s"}${orphaned}`);
    } else add("rules.store", true, `the store has ${store.count} rule${store.count === 1 ? "" : "s"}${orphaned}`);
  }

  // The sentinel (D3): present while rules exist, so an unreadable rules file never reads as none.
  if (snapshot && source === "current") {
    const ok = n > 0 ? sentinel !== null : true;
    add("rules.sentinel", ok, n > 0 ? (sentinel !== null ? "present" : "missing although rules exist: your next review in your own terminal writes it again") : sentinel !== null ? "present from earlier rules (removed by your next review)" : "none (no rules)");
  }

  // The rule switch (D13): ad's tool.before fails open, and covers Read while an .env rule
  // exists; a 3.2.0 install may still hold it raised (fail-closed) until repair puts it back.
  const want = wantedNow(root, now);
  const rec = readSwitchRecord(root);
  const claude = readLedger2(root).items.filter((i) => i.host === "claude-code" && i.kind === "hook" && i.locator?.event === "tool.before");
  if (claude.length) {
    const legacy = claude.some((i) => i.orig?.had && ("onFailure" in i.orig.had || "timeout" in i.orig.had));
    if (legacy) add("rules.switch", false, "ad's rules check still fails closed as 3.2.0 left it (a failed check blocks the tool call): run repair to put its values back");
    else if (rec?.failed) add("rules.switch", false, "ad couldn't update its rules check the last time the rules changed: run repair; taking Read out waits for your next review");
    else if (want.readMatcher && rec?.readMatcher !== true) add("rules.switch", false, "an .env rule exists but ad's rules check doesn't cover Read yet: run repair");
    else if (rec?.pendingLower) add("rules.switch", true, "fails open; Read stays in it although no .env rule is left: your next review in your own terminal takes it out");
    else add("rules.switch", true, `fails open: a crashed or timed-out check lets the tool call run${want.readMatcher ? "; Read included" : ""}`);
  }

  // The guard copy the rules check runs (D10).
  const g = readGuard(root);
  if (g.missing) {
    if (n) add("rules.guard", false, "no guard copy recorded although rules exist: run repair");
  } else if (g.unreadable) add("rules.guard", false, `the guard record is ${g.unreadable}: run repair`);
  else if (g.route === "npm") {
    const intact = copyIntact(g.path) && manifestSha(g.path) === g.manifestSha256;
    add("rules.guard", intact, intact ? `${g.version} (manifest verified)` : `${g.version}: its files don't match the manifest ad recorded, so the rules check decides without it: run repair`);
  } else add("rules.guard", true, `${g.version} from ${g.path} (ad's clone)`);

  // Codex on Windows: tool.before arrives with the first rule (C-L3-CODEXWIN).
  const codex = readLedger2(root).items.filter((i) => i.host === "codex" && i.kind === "hook");
  if (platform === "win32" && codex.length && !codex.some((i) => i.locator?.event === "tool.before")) {
    add("rules.codex-windows", !n, n ? "Codex on Windows has no rules check yet although rules exist: run setup" : "Codex on Windows gets ad's rules check with your first rule (until then no rule or self-protection check runs there)", "codex");
  }
  // Codex's sandbox: a hook runs outside it, but full access lets the agent do what a rule can't see.
  if (codex.length && n) {
    try {
      const { codexConfigFile, safeToml } = await import("./setup-codex.mjs");
      const mode = safeToml(fs.readFileSync(codexConfigFile(ctx), "utf8")).doc?.sandbox_mode ?? null;
      if (mode) add("rules.codex-sandbox", true, `sandbox_mode = ${mode}${mode === "danger-full-access" ? ": rules see the shell and patch calls only; anything else runs unchecked" : ""}`, "codex");
    } catch {
      // no config.toml, or unreadable: nothing to say
    }
  }

  // The project policies (G4.1b) and the conflict report (G1.6).
  for (const row of await policyRows({ root, snapshot, platform })) add(row.code, row.ok, row.note);

  if (n) add("rules.limits", true, RULES_LIMITS);

  // The events log (capped at 256 KB with one rotation).
  try {
    const size = [ruleEventsPath(root), `${ruleEventsPath(root)}.1`].reduce((s, f) => s + (fs.existsSync(f) ? fs.statSync(f).size : 0), 0);
    if (size) add("rules.events", true, `${Math.round(size / 1024)} KB (kept under 512 KB)`);
  } catch {
    // unreadable: nothing to say
  }
  return rows;
}

/**
 * The doctor's policy and conflict lines: how many project policies are enforced, and the
 * contradictions and shadowed entries across each project's rules, the global ones and its
 * accepted policy. Nothing when there are no rules and no policy.
 */
export async function policyRows({ root, snapshot, platform = process.platform }) {
  const rows = [];
  const fs = (await import("node:fs")).default;
  const path = (await import("node:path")).default;
  const { POLICIES_DIR } = await import("../rules/policy-store.mjs");
  const { fromLockRule, findConflicts, conflictSummary } = await import("../rules/conflicts.mjs");
  let records = [];
  try {
    records = fs.readdirSync(path.join(root, POLICIES_DIR)).filter((f) => f.endsWith(".json")).map((f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(root, POLICIES_DIR, f), "utf8"));
      } catch {
        return { broken: true };
      }
    });
  } catch {
    // no policies folder
  }
  const broken = records.filter((r) => r.broken || !Array.isArray(r.policy?.entries)).length;
  const good = records.filter((r) => !r.broken && Array.isArray(r.policy?.entries));
  if (records.length) rows.push({ code: "rules.policy", ok: broken === 0, note: `${good.length} project polic${good.length === 1 ? "y" : "ies"} enforced${broken ? `, ${broken} unreadable (those projects run without one)` : ""}` });
  const global = (snapshot?.global?.rules ?? []).map(fromLockRule);
  const sets = [];
  for (const p of Object.values(snapshot?.projects ?? {})) sets.push([...(p?.rules ?? []).map(fromLockRule), ...global]);
  const { projectFor } = await import("../hooks/guards.mjs");
  for (const r of good) {
    const here = snapshot && r.project_root ? projectFor(snapshot, r.project_root, { platform }) : null;
    sets.push([...r.policy.entries, ...(here?.project?.rules ?? []).map(fromLockRule), ...global]);
  }
  if (!sets.length && global.length) sets.push(global);
  if (!sets.length) return rows;
  const seen = new Set();
  const all = [];
  for (const set of sets) for (const c of findConflicts(set)) {
    const k = c.note;
    if (!seen.has(k)) {
      seen.add(k);
      all.push(c);
    }
  }
  const s = conflictSummary(all);
  rows.push({ code: "rules.conflicts", ok: s.ok, note: s.note });
  return rows;
}
