// Opt-in native mirrors (Phase D, G4.1c): for rules the user scoped to "all projects",
// ad also writes the host's own permission entry, so the host stops the call even where
// ad's hook doesn't run. Off by default; turned on per host from the user's own terminal
// (`rules mirror on --host …`, the review token). ad's hook stays the enforcer: a mirror
// is a second lock, never the only one.
//
//   Claude Code  <CLAUDE_CONFIG_DIR|~/.claude>/settings.json  permissions.deny / permissions.ask
//                "Bash(git push:*)" for a command rule, "Edit(<glob>)" for a write rule
//   Codex        <CODEX_HOME|~/.codex>/rules/agent-daemon.rules (a file ad owns)
//                prefix_rule(pattern = ["git", "push"], decision = "forbidden"|"prompt", …)
//
// Every entry is one ledger v2 item (kind "native-rule", locator {list, entry} or {line}),
// so `rules mirror off` and uninstall remove exactly what ad wrote: an entry the user had
// before stays (preExisted), and so does everything else in the file. Removal puts back the
// containers ad created and deletes a file ad created once it is empty again.
//
// Not mirrored (the hook still enforces them): rules for one project, branch-aware rules,
// rules with flags (a native prefix can't say "with this flag anywhere"), write rules on
// Codex (it has no file rules), and words a native entry can't spell. A native entry has no
// allow-once and no per-project pause: `rules pause --all` lifts every mirror, and a pause
// in one project doesn't (turn mirrors off for that).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFileAtomic } from "../atomic-write.mjs";
import { openLedger2ForWrite, readLedger2, removalDecision, upsertItem, dropItem, writeLedger2 } from "../memory-install/ledger2.mjs";

export const MIRROR_HOSTS = Object.freeze(["claude-code", "codex"]);
export const KIND = "native-rule";
const CONFIG = "rule-mirrors.json";
const CODEX_FILE = "agent-daemon.rules";
const HEADER = "# Written by agent-daemon: native mirrors of your all-projects rules. `ad rules mirror off` removes them.";
const WORD = /^[\w.@+=,/-]{1,80}$/;

const configPath = (root) => path.join(root, CONFIG);
const homeOf = (env) => (env.HOME && path.isAbsolute(env.HOME) ? env.HOME : os.homedir());
const own = (v, home, dir) => (v && path.isAbsolute(v) ? v : path.join(home, dir));

/** The file a host's mirrors live in. */
export function mirrorFile(host, { env = process.env } = {}) {
  const home = homeOf(env);
  if (host === "claude-code") return path.join(own(env.CLAUDE_CONFIG_DIR, home, ".claude"), "settings.json");
  if (host === "codex") return path.join(own(env.CODEX_HOME, home, ".codex"), "rules", CODEX_FILE);
  throw new Error(`rules: no native mirror for ${host}`);
}

/** The hosts mirrors are on for (none by default). */
export function mirrorHosts(root) {
  try {
    const j = JSON.parse(fs.readFileSync(configPath(root), "utf8"));
    return MIRROR_HOSTS.filter((h) => Array.isArray(j?.hosts) && j.hosts.includes(h));
  } catch {
    return [];
  }
}

async function setMirrorHosts(root, hosts) {
  fs.mkdirSync(root, { recursive: true });
  await writeFileAtomic(configPath(root), JSON.stringify({ hosts: MIRROR_HOSTS.filter((h) => hosts.includes(h)) }, null, 2) + "\n");
}

/** One rule → the native entries it mirrors to on `host`, or { skip: why }. */
export function entriesFor(rule, host) {
  const p = rule?.pattern;
  const list = rule?.decision === "deny" ? "deny" : "ask";
  if (rule?.scope !== "all") return { skip: "it is for one project" };
  if (!p || typeof p !== "object") return { skip: "its pattern can't be read" };
  if (p.type === "write" || rule.kind === "write") {
    if (host !== "claude-code") return { skip: "Codex has no file rules" };
    const globs = (p.globs ?? []).map(String);
    if (!globs.length || globs.some((g) => /[()\s]|^[A-Za-z]:|^~/.test(g))) return { skip: "a file pattern a native entry can't spell" };
    return { list, entries: globs.map((g) => `Edit(${g.startsWith("/") ? `/${g}` : g})`) };
  }
  if (p.type !== "command") return { skip: "it isn't a command or file rule" };
  if (p.branches?.length) return { skip: "it depends on the branch" };
  if (p.flags?.length) return { skip: "it matches flags anywhere in the command" };
  const words = [p.program, ...(p.subcommands ?? [])].map(String);
  if (!words.every((w) => WORD.test(w))) return { skip: "a word a native entry can't spell" };
  const prefixes = p.subcommands?.length ? p.subcommands.map((s) => [p.program, s]) : [[p.program]];
  if (host === "claude-code") return { list, entries: prefixes.map((w) => `Bash(${w.join(" ")}:*)`) };
  const decision = list === "deny" ? "forbidden" : "prompt";
  return { list, entries: prefixes.map((w) => `prefix_rule(pattern = [${w.map((x) => JSON.stringify(x)).join(", ")}], decision = "${decision}", justification = "agent-daemon rule ${Number(rule.id) || 0}")`) };
}

/** What `rules` would mirror to `host`: [{list, entry}] (deduped; a deny wins over an ask) and what it skips. */
export function desiredEntries(rules, host, { pausedAll = false } = {}) {
  const want = new Map();
  const skipped = [];
  if (pausedAll) return { entries: [], skipped };
  for (const r of rules ?? []) {
    if (r?.scope !== "all" || r?.source === "policy") continue;
    const e = entriesFor(r, host);
    if (e.skip) {
      skipped.push({ id: r.id, why: e.skip });
      continue;
    }
    for (const entry of e.entries) if (want.get(entry) !== "deny") want.set(entry, e.list);
  }
  return { entries: [...want].map(([entry, list]) => ({ list, entry })), skipped };
}

// ---- Claude Code: settings.json, kept in its own layout ------------------------------------

function jsonLayout(text) {
  const eol = /\r\n/.test(text) ? "\r\n" : "\n";
  const indent = /\n([ \t]+)"/.exec(text)?.[1] ?? "  ";
  return { eol, indent, trailing: /\r?\n$/.test(text) };
}

function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return { root: {}, text: null };
    throw e;
  }
  const root = JSON.parse(text.replace(/^﻿/, ""));
  if (!root || typeof root !== "object" || Array.isArray(root)) throw new Error("it isn't a JSON object");
  return { root, text };
}

const showJson = (root, text) => {
  const l = text === null ? { eol: "\n", indent: "  ", trailing: true } : jsonLayout(text);
  const s = JSON.stringify(root, null, l.indent).replace(/\n/g, l.eol);
  return (text?.startsWith("﻿") ? "﻿" : "") + s + (l.trailing ? l.eol : "");
};

// ---- Codex: a file ad owns --------------------------------------------------------------

const codexLines = (text) => (text ?? "").split(/\r?\n/).filter((l) => l.trim());

// ---- sync and removal ----------------------------------------------------------------------

/**
 * Bring one host's native entries in line with `entries` ([{list, entry}]): add what's
 * missing, remove ad's own that no rule wants. → { added, removed, kept: [{entry, why}], file }
 */
export async function syncHost(root, host, entries, { env = process.env, now = new Date() } = {}) {
  const opened = openLedger2ForWrite(root, { now });
  if (opened.refuse) throw new Error(opened.refuse);
  const ledger = opened.ledger;
  const mine = ledger.items.filter((i) => i.kind === KIND && i.host === host && !i.source);
  // Where ad wrote before (whatever the environment says now), else where the host reads.
  const file = mine.find((i) => i.file)?.file ?? mirrorFile(host, { env });
  const origPath = path.join(root, "rule-mirrors-orig", `${host}.json`);
  const wantKey = new Set(entries.map((e) => `${e.list}\n${e.entry}`));
  const res = { added: [], removed: [], kept: [], file };
  if (host === "claude-code") {
    const { root: doc, text } = readJson(file);
    // The file's bytes before ad's first entry: put back when ad's entries are all gone and nothing else changed.
    if (!mine.length && text !== null && entries.length) {
      fs.mkdirSync(path.dirname(origPath), { recursive: true });
      fs.writeFileSync(origPath, JSON.stringify({ text }));
    }
    // What ad created, over all its entries here (any of them may be the last to go).
    const created = new Set(mine.flatMap((i) => i.created ?? []));
    let fileCreated = text === null || mine.some((i) => i.fileCreated);
    for (const item of mine) {
      if (wantKey.has(`${item.locator.list}\n${item.value}`)) continue;
      takeOutJson(doc, item, res);
      dropItem(ledger, item.id);
    }
    for (const { list, entry } of entries) {
      const prev = ledger.items.find((i) => i.kind === KIND && i.host === host && i.locator?.list === list && i.value === entry);
      // Recorded and still there: nothing to do. Recorded but gone (removed by hand): written again, as ad's.
      if (prev && Array.isArray(doc.permissions?.[list]) && doc.permissions[list].includes(entry)) continue;
      if (prev) prev.preExisted = false;
      if (doc.permissions === undefined) {
        doc.permissions = {};
        created.add("permissions");
      } else if (!doc.permissions || typeof doc.permissions !== "object" || Array.isArray(doc.permissions)) throw new Error(`${file}: "permissions" isn't an object; nothing changed`);
      if (doc.permissions[list] === undefined) {
        doc.permissions[list] = [];
        created.add(`permissions.${list}`);
      } else if (!Array.isArray(doc.permissions[list])) throw new Error(`${file}: "permissions.${list}" isn't a list; nothing changed`);
      const had = doc.permissions[list].includes(entry);
      if (!had) {
        doc.permissions[list].push(entry);
        res.added.push(entry);
      }
      if (!prev) upsertItem(ledger, { host, kind: KIND, file, locator: { list, entry }, value: entry, preExisted: had, now });
    }
    for (const c of dropEmpty(doc, ["permissions.deny", "permissions.ask", "permissions"], [...created])) created.delete(c);
    for (const i of ledger.items.filter((x) => x.kind === KIND && x.host === host && !x.source)) {
      if (created.size) i.created = [...created];
      if (fileCreated) i.fileCreated = true;
    }
    let out = showJson(doc, text);
    const left = ledger.items.some((x) => x.kind === KIND && x.host === host && !x.source);
    if (!left) {
      try {
        const orig = JSON.parse(fs.readFileSync(origPath, "utf8")).text;
        if (JSON.stringify(JSON.parse(orig.replace(/^\uFEFF/, ""))) === JSON.stringify(doc)) out = orig;
      } catch {
        // no saved bytes: the file keeps its indent and line ends
      }
      fs.rmSync(origPath, { force: true });
    }
    if (res.added.length || res.removed.length) {
      if (fileCreated && !Object.keys(doc).length) fs.rmSync(file, { force: true });
      else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await writeFileAtomic(file, out);
      }
    }
  } else {
    let text = null;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (e) {
      if (e?.code !== "ENOENT") throw e;
    }
    if (text !== null && !mine.length && !text.startsWith(HEADER)) throw new Error(`${file} is yours (ad didn't write it); nothing changed`);
    const dirCreated = mine.some((i) => i.created?.includes("rules-dir")) || (!mine.length && !fs.existsSync(path.dirname(file)));
    let lines = codexLines(text).filter((l) => l !== HEADER);
    for (const item of mine) {
      if (wantKey.has(`${item.locator.list}\n${item.value}`)) continue;
      if (lines.includes(item.value)) {
        lines = lines.filter((l) => l !== item.value);
        res.removed.push(item.value);
      }
      dropItem(ledger, item.id);
    }
    for (const { list, entry } of entries) {
      if (ledger.items.some((i) => i.kind === KIND && i.host === host && i.value === entry) && lines.includes(entry)) continue;
      if (!lines.includes(entry)) {
        lines.push(entry);
        res.added.push(entry);
      }
      upsertItem(ledger, { host, kind: KIND, file, locator: { list, entry }, value: entry, fileCreated: true, ...(dirCreated ? { created: ["rules-dir"] } : {}), now });
    }
    if (res.added.length || res.removed.length) {
      if (!lines.length) fs.rmSync(file, { force: true });
      else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await writeFileAtomic(file, [HEADER, ...lines].join("\n") + "\n");
      }
      // The rules folder, when ad made it and its file was all that was in it.
      if (!lines.length && dirCreated) rmEmptyDir(path.dirname(file));
    }
  }
  await writeLedger2(root, ledger);
  return res;
}

function takeOutJson(doc, item, res) {
  const arr = doc.permissions?.[item.locator.list];
  const live = Array.isArray(arr) && arr.includes(item.value) ? item.value : undefined;
  const d = removalDecision(item, live);
  if (d.action === "remove") {
    doc.permissions[item.locator.list] = arr.filter((x) => x !== item.value);
    res.removed.push(item.value);
  } else if (d.action === "keep") res.kept.push({ entry: item.value, why: d.why });
  dropEmpty(doc, ["permissions.deny", "permissions.ask", "permissions"], item.created ?? []);
}

// Remove a container ad created, once empty (innermost first). → the names dropped
function dropEmpty(doc, order, created) {
  const dropped = [];
  for (const c of order) {
    if (!created.includes(c)) continue;
    if (c === "permissions") {
      if (doc.permissions && typeof doc.permissions === "object" && !Array.isArray(doc.permissions) && !Object.keys(doc.permissions).length) {
        delete doc.permissions;
        dropped.push(c);
      }
    } else {
      const k = c.split(".")[1];
      if (Array.isArray(doc.permissions?.[k]) && !doc.permissions[k].length) {
        delete doc.permissions[k];
        dropped.push(c);
      }
    }
  }
  return dropped;
}

function rmEmptyDir(dir) {
  try {
    if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
  } catch {
    // not there or not empty
  }
}

/**
 * Sync every host mirrors are on for with the rules store. `rules` are listRules' rows,
 * `pausedAll` whether every rule is paused. → { <host>: syncHost's result | {error} }
 */
export async function syncMirrors(root, { rules, pausedAll = false, env = process.env, now = new Date(), hosts = mirrorHosts(root) } = {}) {
  const out = {};
  for (const host of hosts) {
    const { entries, skipped } = desiredEntries(rules, host, { pausedAll });
    try {
      out[host] = { ...(await syncHost(root, host, entries, { env, now })), skipped };
    } catch (e) {
      out[host] = { error: String(e?.message ?? e).replace(/^rules: /, ""), skipped };
    }
  }
  return out;
}

/** Turn mirrors on for `host` and write them. */
export async function mirrorOn(root, host, o = {}) {
  if (!MIRROR_HOSTS.includes(host)) throw new Error(`rules: no native mirror for ${host} (there is one for ${MIRROR_HOSTS.join(" and ")})`);
  await setMirrorHosts(root, [...new Set([...mirrorHosts(root), host])]);
  return (await syncMirrors(root, { ...o, hosts: [host] }))[host];
}

/** Turn mirrors off for `host` (every host: null) and remove ad's entries. */
export async function mirrorOff(root, host = null, o = {}) {
  const hosts = host ? [host] : MIRROR_HOSTS;
  const res = {};
  for (const h of hosts) {
    const had = readLedger2(root).items.some((i) => i.kind === KIND && i.host === h && !i.source);
    if (had) {
      try {
        res[h] = await syncHost(root, h, [], o);
      } catch (e) {
        res[h] = { error: String(e?.message ?? e).replace(/^rules: /, "") };
      }
    }
  }
  // A host whose entries couldn't be taken out stays on, so a later run tries again.
  await setMirrorHosts(root, mirrorHosts(root).filter((h) => !hosts.includes(h) || res[h]?.error));
  return res;
}

/** For uninstall: remove ad's native entries for these hosts (all: null). → [{item, action, why}] */
export async function uninstallMirrors(root, { hosts = null, env = process.env } = {}) {
  const items = readLedger2(root).items.filter((i) => i.kind === KIND && !i.source && (!hosts || hosts.includes(i.host)));
  const out = [];
  for (const h of new Set(items.map((i) => i.host))) {
    const mine = items.filter((i) => i.host === h);
    try {
      const r = await syncHost(root, h, [], { env });
      for (const i of mine) {
        const kept = r.kept.find((k) => k.entry === i.value);
        out.push({ item: i, action: kept ? "kept" : i.preExisted ? "kept" : r.removed.includes(i.value) ? "removed" : "gone", why: kept?.why ?? (i.preExisted ? "you had it before" : undefined) });
      }
    } catch (e) {
      for (const i of mine) out.push({ item: i, action: "kept", why: `${String(e?.message ?? e)}; run uninstall again`, retry: true });
    }
  }
  const left = mirrorHosts(root).filter((h) => hosts && !hosts.includes(h));
  if (fs.existsSync(configPath(root))) await setMirrorHosts(root, left);
  return out;
}

/** Per host: on or off, the file and how many entries ad holds there. */
export function mirrorStatus(root, { env = process.env } = {}) {
  const on = mirrorHosts(root);
  const items = readLedger2(root).items.filter((i) => i.kind === KIND && !i.source);
  return MIRROR_HOSTS.map((host) => ({ host, on: on.includes(host), file: mirrorFile(host, { env }), entries: items.filter((i) => i.host === host && !i.preExisted).length }));
}
