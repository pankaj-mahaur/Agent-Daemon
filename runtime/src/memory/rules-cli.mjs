// `rules` (MCP launch plan L7, design D19): the package's `rules` verb and `ad rules`.
//
//   rules list [--json]                                   no token
//   rules test <pattern> [--block] [--json]               no token, read-only (Phase D C2)
//   rules add <learning-id> [--pattern "…"] [--all-projects] [--block]   the review token
//   rules rm <id>                                         token + typed code (D16)
//   rules pause [--all] [--for 30m|1h|2d|--until-resume]  token + typed code (default 1 hour)
//   rules resume [--all]                                  token
//   rules allow-once <rule> [<callId>] [--pick N] [--minutes N]   token + typed code
//   rules mirror [status]                                 no token (G4.1c)
//   rules mirror on --host claude-code|codex | off [--host …] | sync   the review token
//   rules audit [--json]                                  no token (G4.1c)
//   rules audit on | off [--purge]                        the review token
//
// Every write ends with rebuildGuards and the rule switch (D13). From the agent's
// shell (AD_TOOL_SHELL=1, no terminal) the writes refuse and name no command; help and
// usage there name only `rules list` (S4).

import { PRODUCT } from "../product.mjs";

const LOWERING = new Set(["rm", "pause", "allow-once"]);
const WRITES = new Set(["add", "rm", "pause", "resume", "allow-once"]);

export const rulesUsage = ({ fromAgent = false, command = (v) => `ad ${v}` } = {}) =>
  fromAgent
    ? `usage: ${command("rules list")} [--json]`
    : [
        `usage: ${command("rules list")} [--json]`,
        `       ${command("rules test")} "<program> <sub>|… [on <branch>]" | "write <glob>" [--block] [--json]`,
        `       ${command("rules add")} <learning-id> [--pattern "<program> <sub>|… [on <branch>]" | "write <glob>"] [--all-projects] [--block]`,
        `       ${command("rules rm")} <id>`,
        `       ${command("rules pause")} [--all] [--for 30m|1h|2d | --until-resume]`,
        `       ${command("rules resume")} [--all]`,
        `       ${command("rules allow-once")} <rule> [<call-id>] [--pick N] [--minutes N]`,
        `       ${command("rules sync")} [--check [--json] | --write | --uninstall]`,
        `       ${command("rules lock propose")}`,
        `       ${command("rules mirror")} [on --host claude-code|codex | off [--host …] | sync]`,
        `       ${command("rules audit")} [on | off [--purge]] [--json]`,
      ].join("\n");

/** "30m" | "1h" | "2d" → ms, or null. */
export function parseFor(s) {
  const m = /^(\d{1,4})\s*(m|min|h|d)$/i.exec(String(s ?? "").trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  const ms = n * (unit === "d" ? 86_400_000 : unit === "h" ? 3_600_000 : 60_000);
  return ms > 0 && ms <= 30 * 86_400_000 ? ms : null;
}

function parseArgs(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    if (a === "--json" || a === "--all" || a === "--all-projects" || a === "--block" || a === "--until-resume" || a === "--purge") flags[a.slice(2)] = true;
    else if (["--pattern", "--for", "--minutes", "--pick", "--host"].includes(a)) {
      if (i + 1 >= argv.length) return { error: `${a} needs a value` };
      flags[a.slice(2)] = String(argv[++i]);
    } else if (/^--(pattern|for|minutes|pick|host)=/.test(a)) {
      const [k, ...v] = a.slice(2).split("=");
      flags[k] = v.join("=");
    } else if (a.startsWith("--")) return { error: `unknown option ${a}` };
    else pos.push(a);
  }
  return { flags, pos };
}

const ago = (iso, now) => {
  const t = Date.parse(iso ?? "");
  if (!Number.isFinite(t)) return null;
  const m = Math.max(0, Math.round((now - t) / 60_000));
  return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

/**
 * → exit code.
 * @param {string[]} argv
 * @param {{out?:Function, ask?:Function, env?:object, isTTY?:Function, handle?:any, root?:string, cwd?:string,
 *   token?:Function, command?:(v:string)=>string, cmdName?:string|null, now?:Date, confirm?:Function, projectId?:string|null}} [o]
 */
export async function rulesMain(argv = [], o = {}) {
  const out = o.out ?? ((l) => console.log(l));
  const env = o.env ?? process.env;
  const isTTY = o.isTTY ?? (() => Boolean(process.stdin.isTTY && process.stdout.isTTY));
  const command = o.command ?? ((v) => `npx -y ${PRODUCT.package} ${v}`);
  const name = PRODUCT.displayName;
  const fromAgent = env.AD_TOOL_SHELL === "1" || !isTTY();
  const sub = argv[0] ?? "list";
  // The project policy (Phase D G4.1b): its own subcommands (memory/policy-cli.mjs).
  if (sub === "policy") return (await import("./policy-cli.mjs")).policyMain(argv.slice(1), { ...o, out, env, isTTY, command });
  // Rule sync from rules.lock (Phase D G1.4): its own flags (memory/rule-sync-cli.mjs).
  // A proposed rules.lock from the local store (Phase D G1.4): memory/rule-sync-cli.mjs.
  if (sub === "lock") return (await import("./rule-sync-cli.mjs")).lockMain(argv.slice(1), { ...o, out, env, isTTY, command, ask: o.ask ?? askLine });
  if (sub === "sync") return (await import("./rule-sync-cli.mjs")).syncMain(argv.slice(1), { ...o, out, env, isTTY, command, ask: o.ask ?? askLine });
  if (sub === "--help" || sub === "-h" || sub === "help") {
    out(rulesUsage({ fromAgent, command }));
    return 0;
  }
  const parsed = parseArgs(argv.slice(1));
  if (!["list", "test", "mirror", "audit", ...WRITES].includes(sub) || parsed.error) {
    if (parsed.error) out(`${name}: ${parsed.error}`);
    out(rulesUsage({ fromAgent, command }));
    return 1;
  }
  const { flags, pos } = parsed;
  // Phase D C2: replay a pattern on the last 30 days before `rules add`. Reads only: no store.
  if (sub === "test") return testMain({ text: flags.pattern ?? pos.join(" "), block: flags.block === true, json: flags.json === true, out, name, command, cwd: o.cwd ?? process.cwd(), env, home: o.home, now: o.now ?? new Date(), readCalls: o.readCalls });
  // G4.1c: `mirror` and `audit` read with no word (or `status`) and write with on/off/sync.
  const switchSub = sub === "mirror" || sub === "audit";
  if (switchSub && !(pos.length === 0 || (pos.length === 1 && (sub === "mirror" ? ["status", "on", "off", "sync"] : ["on", "off"]).includes(pos[0])))) {
    out(rulesUsage({ fromAgent, command }));
    return 1;
  }
  const writes = WRITES.has(sub) || (switchSub && pos.length === 1 && pos[0] !== "status");
  if (writes && fromAgent) {
    // S4: no command here; the user decides in their own terminal.
    out(`${name}: rules are changed by the user, in their own terminal. Nothing changed.`);
    return 1;
  }
  const { adRoot } = await import("../ad-root.mjs");
  const root = o.root ?? adRoot({ env });
  const cwd = o.cwd ?? process.cwd();
  const now = o.now ?? new Date();
  const ep = await import("./episodic.mjs");
  const handle = o.handle ?? (await ep.db().catch(() => null));
  if (!handle) {
    out(`${name}: the memory store can't be opened.`);
    return 1;
  }
  const svc = await import("./rules-service.mjs");
  const props = await import("./rule-proposals.mjs");
  const projectId = o.projectId !== undefined ? o.projectId : (await import("./projects.mjs")).projectIdOf(cwd);

  if (switchSub && !writes) return switchRead(sub, { root, out, env, json: flags.json, name, command, now });

  if (sub === "list") {
    const { readRuleEvents } = await import("../hooks/rule-events.mjs");
    return listMain({ handle, root, out, svc, props, json: flags.json, fromAgent, command, now: now.getTime(), name, readEvents: () => readRuleEvents({ root }) });
  }

  // Writes: the review token first.
  const rs = await import("./review-service.mjs");
  const ask = o.ask ?? askLine;
  const t = await (o.token ?? (() => rs.reviewToken({ ask, out })))();
  if (!t?.token || !rs.isReviewToken(t.token)) {
    out(`${name}: nothing changed: this needs your own terminal (${t?.refused ?? "not your own terminal"}).`);
    return 1;
  }
  const token = t.token;
  const { confirmLowering } = await import("./rule-removal.mjs");
  const code = (what) => confirmLowering({ what, tty: o.tty, confirm: o.confirm, proven: t.dialogProven === true });
  const { rebuildGuards } = await import("./guards-build.mjs");
  const cmd = o.cmdName ?? null;
  // Rebuild; a drop this run didn't name is shown and needs the code again (D3).
  // Then the rule switch (D13): ad's tool.before entries follow the rules (CLI-side only).
  const rebuild = async (extra = {}) => {
    let built;
    try {
      built = await rebuildGuards(handle, { root, token, now, cmd, ...extra });
    } catch (e) {
      if (e?.code !== "UNEXPECTED_DROP") throw e;
      out(`${name}: ${String(e.message).replace(/^rebuildGuards: /, "")}`);
      const c = await code("Rebuild the rules file anyway");
      if (!c.ok) throw new Error(`the rules file wasn't rebuilt (${c.text ?? "not confirmed"})`);
      built = await rebuildGuards(handle, { root, token, now, cmd, ...extra, confirmed: true });
    }
    const { switchAfterRules } = await import("../memory-install/rule-switch.mjs");
    return { ...built, switch: await switchAfterRules({ root, token, now: now.getTime() }), mirrors: await resyncMirrors() };
  };
  // G4.1c: native mirrors follow the rules on every write (only for hosts the user turned them on for).
  const mirrorsLib = () => import("../rules/native-mirrors.mjs");
  const mirrorRules = () => ({ rules: svc.listRules(handle), pausedAll: svc.pausedState(handle).all?.until === null });
  const resyncMirrors = async () => {
    const nm = await mirrorsLib();
    return nm.mirrorHosts(root).length ? nm.syncMirrors(root, { ...mirrorRules(), env, now }) : {};
  };
  const mirrorLines = (res) => {
    for (const [h, r] of Object.entries(res ?? {})) {
      if (r.error) out(`${name}: ${h} mirror: ${r.error}`);
      else if (r.added?.length || r.removed?.length) out(`${name}: ${h} mirror: ${r.added.length} added, ${r.removed.length} removed (${r.file}).`);
      for (const k of r.kept ?? []) out(`${name}: ${h} mirror kept \`${k.entry}\`: ${k.why}.`);
    }
  };
  const done = (r) => {
    mirrorLines(r?.mirrors);
    if (r?.switch?.why) out(r.switch.why);
    for (const l of r?.switch?.codex ?? []) out(l.trim()); // Codex on Windows: the entry's cost and the /hooks step
    return 0;
  };
  try {
    if (sub === "audit") {
      const { setAudit, RETENTION_DAYS } = await import("../rules/audit.mjs");
      setAudit(root, pos[0] === "on", { purge: pos[0] === "off" && flags.purge === true });
      out(pos[0] === "on" ? `${name}: the rule audit is on: each rule decision keeps its time, host, decision and rule ids (never the command), for ${RETENTION_DAYS} days.` : `${name}: the rule audit is off${flags.purge ? " and its log deleted" : `; what it kept ages out after ${RETENTION_DAYS} days (--purge deletes it now)`}.`);
      return 0;
    }
    if (sub === "mirror") {
      const nm = await mirrorsLib();
      if (pos[0] === "on") {
        if (!nm.MIRROR_HOSTS.includes(flags.host)) {
          out(`${name}: name the host: --host ${nm.MIRROR_HOSTS.join(" or --host ")}.`);
          return 1;
        }
        const r = await nm.mirrorOn(root, flags.host, { ...mirrorRules(), env, now });
        mirrorLines({ [flags.host]: r });
        out(`${name}: native mirrors are on for ${flags.host}: your all-projects rules are also written into ${r.file ?? nm.mirrorFile(flags.host, { env })}.${r.skipped?.length ? ` Not mirrored: ${r.skipped.map((x) => `rule ${x.id} (${x.why})`).join(", ")}; ad's hook still enforces them.` : ""} A mirrored rule can't be allowed once; \`${command("rules mirror off")}\` takes them out.`);
        return r.error ? 1 : 0;
      }
      if (pos[0] === "off") {
        if (flags.host !== undefined && !nm.MIRROR_HOSTS.includes(flags.host)) {
          out(`${name}: --host is ${nm.MIRROR_HOSTS.join(" or ")}.`);
          return 1;
        }
        const r = await nm.mirrorOff(root, flags.host ?? null, { env, now });
        mirrorLines(r);
        out(`${name}: native mirrors are off${flags.host ? ` for ${flags.host}` : ""}; ad's own entries were taken out, yours kept.`);
        return Object.values(r).some((x) => x.error) ? 1 : 0;
      }
      const r = await resyncMirrors();
      mirrorLines(r);
      out(`${name}: ${Object.keys(r).length ? "native mirrors are in line with your rules" : "native mirrors are off"}.`);
      return Object.values(r).some((x) => x.error) ? 1 : 0;
    }
    if (sub === "add") {
      const id = Number(pos[0]);
      if (!Number.isInteger(id) || pos.length !== 1) {
        out(rulesUsage({ command }));
        return 1;
      }
      const { ruleProposalSql } = await import("./trust.mjs");
      const row = handle.get(`SELECT id, text, project_id FROM learnings WHERE id = ? AND ${ruleProposalSql()}`, [id]);
      if (!row) {
        out(`${name}: #${id} isn't an accepted learning in use, so it can't become a rule.`);
        return 1;
      }
      const p = flags.pattern !== undefined ? props.parsePatternText(flags.pattern) : props.proposalFor(row.text);
      if (!p || p.error) {
        out(`${name}: ${p?.error ?? `#${id} doesn't name a command or a file a rule can match; give one with --pattern`}.`);
        return 1;
      }
      const decision = flags.block ? "deny" : "ask";
      const scope = flags["all-projects"] ? "all" : "project";
      const ruleId = svc.addRule(handle, token, { learningId: id, projectId: row.project_id, scope, kind: p.kind, decision, pattern: p.pattern, reason: row.text, now });
      out(`${name}: rule ${ruleId} ${props.ruleSummary(p.kind, p.pattern, decision)} (${scope === "all" ? "all projects" : "this project"}).`);
      return done(await rebuild());
    }
    if (sub === "rm") {
      const id = Number(pos[0]);
      const rule = Number.isInteger(id) && pos.length === 1 ? svc.listRules(handle).find((r) => r.id === id) : null;
      if (!rule) {
        out(Number.isInteger(id) && pos.length === 1 ? `${name}: there is no rule ${id}.` : rulesUsage({ command }));
        return 1;
      }
      const c = await code(`Remove rule ${id} (${props.ruleSummary(rule.kind, rule.pattern, rule.decision)})`);
      if (!c.ok) {
        out(`${name}: nothing changed (${c.text ?? "not confirmed"}).`);
        return 1;
      }
      svc.removeRule(handle, token, id, { now });
      out(`${name}: rule ${id} removed.`);
      return done(await rebuild({ expected: { rules: [id] } }));
    }
    if (sub === "pause") {
      if (pos.length || (flags.for !== undefined && flags["until-resume"])) {
        out(rulesUsage({ command }));
        return 1;
      }
      const ms = flags["until-resume"] ? null : flags.for !== undefined ? parseFor(flags.for) : 3_600_000;
      if (ms === null && !flags["until-resume"]) {
        out(`${name}: --for takes minutes, hours or days (30m, 1h, 2d; up to 30 days).`);
        return 1;
      }
      const target = flags.all ? null : projectId;
      if (!flags.all && !target) {
        out(`${name}: this folder isn't a project; pause every rule with --all.`);
        return 1;
      }
      const until = ms === null ? null : new Date(now.getTime() + ms);
      const n = svc.listRules(handle, target ? { projectId: target } : {}).length;
      const span = until ? `until ${until.toISOString().slice(0, 16).replace("T", " ")} UTC` : "until you resume them";
      const c = await code(`Pause ${flags.all ? `all ${n}` : `${n}`} rule${n === 1 ? "" : "s"}${flags.all ? "" : " in this project"} ${span}`);
      if (!c.ok) {
        out(`${name}: nothing changed (${c.text ?? "not confirmed"}).`);
        return 1;
      }
      svc.pauseRules(handle, token, { projectId: target, until, now });
      out(`${name}: rules paused ${flags.all ? "everywhere" : "in this project"} ${span}. Self-protection still runs. Resume: \`${command(`rules resume${flags.all ? " --all" : ""}`)}\``);
      return done(await rebuild({ expected: { pause: true } }));
    }
    if (sub === "resume") {
      if (pos.length) {
        out(rulesUsage({ command }));
        return 1;
      }
      const target = flags.all ? null : projectId;
      if (!flags.all && !target) {
        out(`${name}: this folder isn't a project; resume every rule with --all.`);
        return 1;
      }
      const had = svc.resumeRules(handle, token, { projectId: target, now });
      out(`${name}: ${had ? `rules resumed ${flags.all ? "everywhere" : "in this project"}` : "nothing was paused there"}.`);
      return done(await rebuild());
    }
    // allow-once
    const rule = Number(pos[0]);
    if (!Number.isInteger(rule) || pos.length > 2) {
      out(rulesUsage({ command }));
      return 1;
    }
    const found = svc.findAllowable({ root, rule, callId: pos[1] ?? null, pick: flags.pick ?? null, now: now.getTime() });
    if (found.refused) {
      out(`${name}: ${found.refused}.`);
      for (const ch of found.choices ?? []) out(`  ${ch.number}. ${ch.callId} ${ch.at} ${ch.view}`);
      if (found.choices?.length) out(`  pick one: \`${command(`rules allow-once ${rule} --pick <number>`)}\``);
      return 1;
    }
    const minutes = flags.minutes !== undefined ? Number(flags.minutes) : 5;
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 30) {
      out(`${name}: --minutes is 1 to 30.`);
      return 1;
    }
    const c = await code(`Allow once: ${found.view}`);
    if (!c.ok) {
      out(`${name}: nothing changed (${c.text ?? "not confirmed"}).`);
      return 1;
    }
    const tok = await svc.grantAllowOnce(handle, token, found.entry, { root, minutes, now: now.getTime() });
    const nm = await mirrorsLib();
    if (nm.mirrorHosts(root).length && svc.listRules(handle).some((r) => r.id === rule && r.scope === "all")) out(`${name}: rule ${rule} is also a native entry (${nm.mirrorHosts(root).join(", ")}): the host itself may still stop the call. \`${command("rules mirror off")}\` takes the native entries out.`);
    out(`${name}: the agent may run that call once in the next ${minutes} minute${minutes === 1 ? "" : "s"} (rule ${tok.rules.join(", rule ")}).`);
    return 0;
  } catch (e) {
    out(`${name}: ${String(e?.message ?? e).replace(/^rules: /, "")}`);
    return 1;
  }
}

function listMain({ handle, out, svc, props, json, fromAgent, command, now, name, readEvents }) {
  const rules = svc.listRules(handle);
  const paused = svc.pausedState(handle);
  const waiting = new Map(svc.rulesAwaitingRemoval(handle).map((w) => [w.id, w.why]));
  const last = new Map();
  try {
    for (const e of readEvents()) {
      for (const r of e?.rules ?? []) {
        if (!Number.isInteger(r?.id)) continue;
        const l = last.get(r.id) ?? {};
        if (e.decision === "asked") l.asked = e.at;
        else if (e.decision === "stopped") l.stopped = e.at;
        last.set(r.id, l);
      }
    }
  } catch {
    // no log yet
  }
  const live = (p) => p && (p.until === null || Date.parse(p.until) > now);
  const rows = rules.map((r) => {
    const p = live(paused.all) ? paused.all : live(paused.projects[r.project_id]) && r.scope !== "all" ? paused.projects[r.project_id] : null;
    return {
      id: r.id,
      decision: r.decision,
      scope: r.scope,
      kind: r.kind,
      pattern: props.patternText(r.kind, r.pattern),
      reason: r.reason,
      source: r.source,
      learning: r.learning_id,
      paused: p ? { until: p.until } : null,
      orphaned: waiting.has(r.id) ? waiting.get(r.id) : null,
      lastAsked: last.get(r.id)?.asked ?? null,
      lastStopped: last.get(r.id)?.stopped ?? null,
    };
  });
  if (json) {
    out(JSON.stringify({ rules: rows, paused: { all: live(paused.all) ? paused.all : null } }, null, 2));
    return 0;
  }
  if (!rows.length) {
    out(`${name}: no rules yet. A correction becomes a rule at review.`);
    return 0;
  }
  out(`${name} rules (Claude Code asks; bypass and don't-ask modes and Codex stop the call):`);
  for (const r of rows) {
    const bits = [r.decision === "deny" ? "blocks" : "asks", r.scope === "all" ? "all projects" : "this project", r.pattern];
    const extra = [
      r.paused && `paused ${r.paused.until ? `until ${r.paused.until.slice(0, 16).replace("T", " ")} UTC` : "until resumed"}`,
      r.lastStopped && `last stopped ${ago(r.lastStopped, now)}`,
      r.lastAsked && `last asked ${ago(r.lastAsked, now)}`,
    ].filter(Boolean);
    out(`  ${r.id}  ${bits.join(" · ")}  — ${r.reason}${extra.length ? ` (${extra.join(", ")})` : ""}`);
    if (r.orphaned) out(`      rule ${r.id}'s learning is ${r.orphaned === "orphaned" ? "gone" : r.orphaned}: keep it${fromAgent ? " (the user can settle this in their own terminal)" : ` or \`${command(`rules rm ${r.id}`)}\``}`);
  }
  return 0;
}

/**
 * `rules test <pattern>`: what the rule would have done on this project's agent calls of the
 * last 30 days (the review step's replay: readPreviewCalls + replayMatches), with dates, the
 * agent and each command redacted like the mistakes report. Nothing is written.
 */
async function testMain({ text, block, json, out, name, command, cwd, env, home, now, readCalls }) {
  const props = await import("./rule-proposals.mjs");
  if (!String(text ?? "").trim()) {
    out(`${name}: name the pattern: ${command("rules test")} "npm install|ci" or "write migrations/**".`);
    return 1;
  }
  const p = props.parsePatternText(text);
  if (!p || p.error) {
    out(`${name}: ${p?.error ?? "that isn't a pattern a rule can hold"}.`);
    return 1;
  }
  const decision = block ? "deny" : "ask";
  const read = readCalls ?? (async () => (await import("./rule-preview.mjs")).readPreviewCalls({ cwd, env, ...(home ? { home } : {}), now: now.getTime() }));
  let history;
  try {
    history = await read();
  } catch {
    history = null;
  }
  if (!history?.root) {
    out(`${name}: no agent history to replay here: this folder isn't a project with Claude Code or Codex transcripts.`);
    return 1;
  }
  const { replayMatches } = await import("../rules/replay.mjs");
  const { redactSentence } = await import("../mistakes/redact.mjs");
  const calls = history.calls ?? [];
  const idx = [...replayMatches(p.pattern, calls, { rootOf: () => history.root })].sort((a, b) => (calls[b].ts ?? 0) - (calls[a].ts ?? 0));
  const shown = (c) => {
    const cmd = c?.input?.command ?? c?.input?.cmd;
    const raw = Array.isArray(cmd) ? cmd.join(" ") : typeof cmd === "string" ? cmd : c?.input?.file_path ?? c?.input?.path ?? c?.input?.notebook_path ?? (c?.input?.patch ? "(a patch)" : "");
    return redactSentence(String(raw).replace(/[\u{0}-\u{1f}\u{7f}-\u{9f}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2066}-\u{2069}]+/gu, " "), { ...(home ? { home } : {}), max: 120 });
  };
  const hits = idx.map((i) => ({ date: new Date(calls[i].ts).toISOString().slice(0, 10), host: calls[i].host === "codex" ? "codex" : "claude", command: shown(calls[i]) }));
  const summary = props.ruleSummary(p.kind, p.pattern, decision);
  const would = decision === "deny" ? "would have blocked" : "would have asked before";
  if (json) {
    out(JSON.stringify({ pattern: props.patternText(p.kind, p.pattern), kind: p.kind, decision, days: props.PREVIEW_DAYS, calls: calls.length, hits: hits.length, matches: hits.slice(0, 50) }));
    return 0;
  }
  out(`${name}: a rule that ${summary} ${would} ${hits.length} of ${calls.length} agent call${calls.length === 1 ? "" : "s"} in this project's last ${props.PREVIEW_DAYS} days.`);
  for (const h of hits.slice(0, 20)) out(`  ${h.date}  ${h.host.padEnd(6)}  ${h.command}`);
  if (hits.length > 20) out(`  … ${hits.length - 20} more (--json lists up to 50)`);
  out(`Nothing was saved. To keep it: ${command("rules add")} <learning-id> --pattern "${props.patternText(p.kind, p.pattern)}"${block ? " --block" : ""}`);
  return 0;
}

async function askLine(q) {
  const readline = await import("node:readline/promises");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(q);
  } finally {
    rl.close();
  }
}

export { LOWERING };

/** `rules mirror` / `rules audit` with no word: what is on, read-only. */
async function switchRead(sub, { root, out, env, json, name, command, now }) {
  if (sub === "mirror") {
    const st = (await import("../rules/native-mirrors.mjs")).mirrorStatus(root, { env });
    if (json) out(JSON.stringify(st));
    else for (const s of st) out(`${name}: ${s.host} native mirror ${s.on ? `on: ${s.entries} entr${s.entries === 1 ? "y" : "ies"} in ${s.file}` : "off"}.`);
    return 0;
  }
  const a = await import("../rules/audit.mjs");
  const lines = a.readAudit({ root, now: now.getTime() });
  if (json) out(JSON.stringify({ on: a.auditOn(root), retentionDays: a.RETENTION_DAYS, entries: lines }));
  else {
    out(`${name}: the rule audit is ${a.auditOn(root) ? "on" : `off (\`${command("rules audit on")}\` turns it on)`}; ${lines.length} decision${lines.length === 1 ? "" : "s"} in the last ${a.RETENTION_DAYS} days.`);
    for (const l of lines.slice(-20)) out(`  ${l.at} ${l.host} ${l.decision} ${l.rules.join(",") || "-"}`);
  }
  return 0;
}
