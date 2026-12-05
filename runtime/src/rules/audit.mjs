// The rule audit log (Phase D, G4.1c): opt-in, off by default. When on, every decision the
// rules check makes (a rule's ask or stop, an allow-once pass, the project policy, a
// self-protection stop) adds one line: the time, the host, the decision and the rule ids.
// Never the command, its hash, the file or the project: an audit says which rule acted
// where and when, not what was typed.
//
//   adRoot()/hooks/rule-audit.on               the switch (`rules audit on|off`, your own terminal)
//   adRoot()/hooks/rule-audit/YYYY-MM.jsonl    one file a month
//
// Retention: 180 days. Reads drop older lines; a month's file is deleted once its last day
// is more than 180 days old (checked when a new month's file starts, and on every read).

import fs from "node:fs";
import path from "node:path";

export const RETENTION_DAYS = 180;
const DAY = 86_400_000;

const dirOf = (root) => path.join(root, "hooks", "rule-audit");
const switchOf = (root) => path.join(root, "hooks", "rule-audit.on");
const monthOf = (ms) => new Date(ms).toISOString().slice(0, 7);

export const auditOn = (root) => fs.existsSync(switchOf(root));

/** Turn the log on or off. Off keeps what was written (it ages out); `purge` deletes it now. */
export function setAudit(root, on, { purge = false } = {}) {
  fs.mkdirSync(path.dirname(switchOf(root)), { recursive: true });
  if (on) fs.writeFileSync(switchOf(root), "on\n");
  else fs.rmSync(switchOf(root), { force: true });
  if (!on && purge) fs.rmSync(dirOf(root), { recursive: true, force: true });
}

/** A rule event (hooks/rule-events.mjs) → the audit's redacted line, or null. */
export function auditLine(entry, now) {
  const decision = entry?.decision === "self-protect" ? `self-protect:${entry.outcome === "deny" ? "deny" : "ask"}` : entry?.decision;
  if (!["stopped", "asked", "passed"].includes(decision) && !String(decision).startsWith("self-protect:")) return null;
  const rules = [
    ...(Array.isArray(entry.rules) ? entry.rules.map((r) => r?.id).filter((id) => Number.isInteger(id)).map(String) : []),
    ...(Array.isArray(entry.policy) ? entry.policy.filter((p) => typeof p === "string").map((p) => p.slice(0, 80)) : []),
    ...(entry.decision === "self-protect" && typeof entry.class === "string" ? [`self-protect:${entry.class.slice(0, 40)}`] : []),
  ];
  return { at: new Date(now).toISOString(), host: typeof entry.host === "string" ? entry.host.slice(0, 20) : "unknown", decision, rules };
}

/** Append one decision when the log is on. Best effort: it never changes a decision. */
export function appendAudit(entry, { root, now = Date.now() } = {}) {
  try {
    if (!auditOn(root)) return false;
    const line = auditLine(entry, now);
    if (!line) return false;
    const dir = dirOf(root);
    const file = path.join(dir, `${monthOf(now)}.jsonl`);
    const fresh = !fs.existsSync(file);
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(line)}\n`);
    if (fresh) pruneAudit({ root, now });
    return true;
  } catch {
    return false;
  }
}

/** Delete the months wholly past retention. → the files removed */
export function pruneAudit({ root, now = Date.now(), days = RETENTION_DAYS } = {}) {
  const removed = [];
  let names = [];
  try {
    names = fs.readdirSync(dirOf(root));
  } catch {
    return removed;
  }
  for (const n of names) {
    const m = /^(\d{4})-(\d{2})\.jsonl$/.exec(n);
    if (!m) continue;
    const end = Date.UTC(Number(m[1]), Number(m[2]), 1); // the first moment after the month
    if (now - end > days * DAY) {
      fs.rmSync(path.join(dirOf(root), n), { force: true });
      removed.push(n);
    }
  }
  return removed;
}

/** The lines inside retention, oldest first (prunes first). */
export function readAudit({ root, now = Date.now(), days = RETENTION_DAYS } = {}) {
  pruneAudit({ root, now, days });
  const out = [];
  let names = [];
  try {
    names = fs.readdirSync(dirOf(root)).filter((n) => /^\d{4}-\d{2}\.jsonl$/.test(n)).sort();
  } catch {
    return out;
  }
  for (const n of names) {
    for (const l of fs.readFileSync(path.join(dirOf(root), n), "utf8").split("\n")) {
      if (!l.trim()) continue;
      try {
        const j = JSON.parse(l);
        if (now - Date.parse(j.at) <= days * DAY) out.push(j);
      } catch {
        // a torn line
      }
    }
  }
  return out;
}
