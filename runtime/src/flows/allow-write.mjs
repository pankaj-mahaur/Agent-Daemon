// `flows allow --write` (plugin-skills-workflows F1j, FD39; O16 still open, built as "yes,
// opt-in"): writes the narrow allow rules `flows status --allow` prints into the project's
// .claude/settings.local.json (permissions.allow), each rule a ledger item of kind
// "allow-rule" in flows' own ledger file (D31 extension). A rule the user already had is
// recorded as theirs (preExisted) and never removed. `flows allow --remove` and
// `flows uninstall` take back exactly flows' rules and nothing else; the file goes only when
// flows created it and nothing else is left in it. The ledger lives under <ad root>/flows/,
// which self-protection already covers (self-protect-state.mjs: flows/**).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../atomic-write.mjs";
import { dropItem, openLedger2ForWrite, removalDecision, upsertItem, writeLedger2 } from "../memory-install/ledger2.mjs";
import { pasteBlock } from "./paste-block.mjs";

export const flowsLedgerFile = (root) => path.join(root, "flows", "ledger.json");

/**
 * Every read-modify-write of flows' ledger runs under the memory ledger lock (the one memory
 * setup and uninstall take), so two flows writers never lose each other's items. Not reentrant:
 * callers never nest it.
 */
export async function withFlowsLedgerLock(root, fn, { lockWaitMs } = {}) {
  const { withLedgerLock } = await import("../memory-install/setup.mjs");
  return withLedgerLock({ root, ...(lockWaitMs ? { lockWaitMs } : {}) }, fn);
}

export const writeAllowRules = (o) => withFlowsLedgerLock(o.root, () => writeAllowRulesLocked(o));
export const removeAllowRules = (o) => withFlowsLedgerLock(o.root, () => removeAllowRulesLocked(o));
export const settingsFile = (project) => path.join(project, ".claude", "settings.local.json");

// The file's bytes before flows' first write and right after its last one, so remove can put the
// original back exactly when nobody touched the file since (else it edits the JSON).
const origFile = (root, file) => path.join(root, "flows", "allow-orig", `${crypto.createHash("sha256").update(path.resolve(file)).digest("hex").slice(0, 16)}.json`);
const readOrig = (root, file) => {
  try {
    return JSON.parse(fs.readFileSync(origFile(root, file), "utf8"));
  } catch {
    return null;
  }
};

function readSettings(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { state: "none", value: {} };
  }
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== "object" || Array.isArray(v)) return { state: "bad" };
    if (v.permissions !== undefined && (typeof v.permissions !== "object" || Array.isArray(v.permissions))) return { state: "bad" };
    if (v.permissions?.allow !== undefined && !Array.isArray(v.permissions.allow)) return { state: "bad" };
    return { state: "ok", value: v };
  } catch {
    return { state: "bad" };
  }
}

const writeSettings = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return writeFileAtomic(file, JSON.stringify(value, null, 2) + "\n");
};

/** → { code, lines } */
async function writeAllowRulesLocked({ project, root, mode = "default", checks = [], now = new Date() }) {
  const file = settingsFile(project);
  const s = readSettings(file);
  if (s.state === "bad") return { code: 1, lines: [`${file} isn't a JSON object with a permissions.allow list: fix it first. Nothing changed.`] };
  const opened = openLedger2ForWrite(root, { now, file: flowsLedgerFile(root) });
  if (opened.refuse) return { code: 2, lines: [opened.refuse] };
  const ledger = opened.ledger;
  const { rules } = pasteBlock({ T: project, mode, checks, root });
  const settings = s.value;
  const allow = Array.isArray(settings.permissions?.allow) ? [...settings.permissions.allow] : [];
  const fileCreated = s.state === "none" || ledger.items.some((i) => i.kind === "allow-rule" && i.file === file && i.fileCreated);
  const dir = path.dirname(file);
  const created = fs.existsSync(dir) ? undefined : [dir];
  let added = 0;
  for (const rule of rules) {
    const had = allow.includes(rule);
    const prev = ledger.items.find((i) => i.kind === "allow-rule" && i.file === file && i.locator?.rule === rule);
    if (!had) {
      allow.push(rule);
      added++;
    }
    upsertItem(ledger, { host: "claude-code", kind: "allow-rule", file, locator: { rule }, value: rule, preExisted: had && !prev, fileCreated, created, now });
  }
  // The ledger first: if the settings write then fails, its items read as "gone", never as the user's.
  await writeLedger2(root, ledger, { file: flowsLedgerFile(root) });
  if (added) {
    const prev = readOrig(root, file);
    const original = prev ? prev.original : s.state === "none" ? null : fs.readFileSync(file, "utf8");
    const text = JSON.stringify({ ...settings, permissions: { ...(settings.permissions ?? {}), allow } }, null, 2) + "\n";
    fs.mkdirSync(path.dirname(origFile(root, file)), { recursive: true });
    await writeFileAtomic(origFile(root, file), JSON.stringify({ file, original, written: text }) + "\n");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await writeFileAtomic(file, text);
  }
  return { code: 0, lines: [`allow rules: ${added} added to ${file} (${rules.length - added} already there). \`flows allow --remove\` or \`flows uninstall\` takes back exactly these.`] };
}

/** Remove flows' allow rules (all projects, or one). → { code, lines } */
const allowHad = (s, item) => Array.isArray(s.value.permissions?.allow) && s.value.permissions.allow.includes(item.locator.rule) && !item.preExisted;

async function removeAllowRulesLocked({ root, project = null, now = new Date() }) {
  const opened = openLedger2ForWrite(root, { now, file: flowsLedgerFile(root) });
  if (opened.refuse) return { code: 2, lines: [opened.refuse] };
  const ledger = opened.ledger;
  const items = ledger.items.filter((i) => i.kind === "allow-rule" && (!project || i.file === settingsFile(project)));
  const lines = [];
  let removed = 0;
  for (const file of [...new Set(items.map((i) => i.file))]) {
    const s = readSettings(file);
    const mine = items.filter((i) => i.file === file);
    if (s.state === "bad") {
      lines.push(`kept ${file}: it isn't valid JSON now, so flows left it alone; remove its flows rules by hand`);
      continue;
    }
    let allow = Array.isArray(s.value.permissions?.allow) ? [...s.value.permissions.allow] : [];
    for (const item of mine) {
      const live = allow.includes(item.locator.rule) ? item.locator.rule : undefined;
      const d = removalDecision(item, live);
      if (d.action === "remove") {
        allow = allow.filter((r) => r !== item.locator.rule);
        removed++;
      }
      dropItem(ledger, item.id);
    }
    const orig = readOrig(root, file);
    fs.rmSync(origFile(root, file), { force: true });
    if (s.state === "none" || !mine.some((i) => allowHad(s, i))) continue;
    // Untouched since flows' write: the original bytes come back exactly.
    if (orig && orig.original !== null && fs.readFileSync(file, "utf8") === orig.written) {
      await writeFileAtomic(file, orig.original);
      continue;
    }
    const next = { ...s.value, permissions: { ...(s.value.permissions ?? {}), allow } };
    if (allow.length === 0) delete next.permissions.allow;
    if (Object.keys(next.permissions).length === 0) delete next.permissions;
    if (mine.some((i) => i.fileCreated) && Object.keys(next).length === 0) {
      fs.rmSync(file, { force: true });
      const dir = path.dirname(file);
      try {
        if (mine.some((i) => i.created?.includes(dir)) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
      } catch {}
    } else await writeSettings(file, next);
  }
  if (ledger.items.length) await writeLedger2(root, ledger, { file: flowsLedgerFile(root) });
  else fs.rmSync(flowsLedgerFile(root), { force: true });
  lines.unshift(`allow rules: ${removed} removed.`);
  return { code: 0, lines };
}
