// `ad handoff` (G3.1): write, list, show and resume handoff.v1 packets, and the
// job the PreCompact and SessionEnd hooks start detached (`from-transcript`).
//
//   ad handoff write --next "<action>" [--goal …] [--done …] [--in-progress …] [--blocked …]
//                    [--question …] [--file …] [--skill …] [--to codex|claude-code] [--host …] [--json]
//   ad handoff list [--json]
//   ad handoff show [latest|<id>|<file.json>] [--json|--md]
//   ad handoff resume-from [latest|<id>|<file.json>] [--for codex|claude-code] [--json] [--keep]
//   ad handoff from-transcript --transcript <file> --cwd <dir> [--host …] [--session-id …]
//                    [--reason session-end|precompact] [--always]

import fs from "node:fs";
import { parseArgs } from "node:util";
import { HOSTS, buildHandoff, hostName, renderMarkdown, resumeBrief } from "./schema.mjs";
import { recogniseTail } from "./quota.mjs";
import { readTranscript } from "./transcript.mjs";
import { listHandoffs, markConsumed, readHandoff, writeHandoff } from "./store.mjs";

const USAGE = `Usage: ad handoff <write|list|show|resume-from|from-transcript> [options]
  write --next "<action>" [--goal …] [--done …] [--in-progress …] [--blocked …] [--question …]
        [--file …] [--skill …] [--to codex|claude-code] [--host codex|claude-code] [--json]
  list [--json]
  show [latest|<id>|<file.json>] [--json|--md]
  resume-from [latest|<id>|<file.json>] [--for codex|claude-code] [--json] [--keep]
Guide: docs/memory/cross-agent-handoff.md`;

const hostArg = (v) => (v === "claude" ? "claude-code" : v);

/**
 * The packet a session's log implies. An automatic one records no next action:
 * nobody wrote it, so the brief says to read the last prompt and reply instead.
 */
export function handoffFromTranscript({ text, host = null, cwd, sessionId = null, transcriptPath = null, reason = "session-end", always = false, now = Date.now() }) {
  const t = readTranscript(text, host);
  const stop = recogniseTail(t.hostTexts, { now });
  if (!stop && !always) return null;
  if (!t.prompts.length && !t.lastAssistant) return null;
  return buildHandoff(
    {
      reason: stop && stop.kind !== "context-limit" ? "quota" : reason,
      from: { host: t.host, sessionId: sessionId ?? t.sessionId, model: t.model, transcriptPath },
      project: { cwd: cwd || t.cwd || "", repo: t.branch ? { branch: t.branch } : null },
      goal: t.prompts[0] ?? "",
      files: t.files,
      commands: t.commands,
      recentPrompts: t.prompts,
      lastAssistant: t.lastAssistant,
      stop: stop ? { kind: stop.kind, resetsAt: stop.resetsAt, text: stop.text } : null,
    },
    { now: new Date(now) },
  );
}

const out = (s) => process.stdout.write(s.endsWith("\n") ? s : `${s}\n`);
const err = (s) => process.stderr.write(`ad handoff: ${s}\n`);

export async function handoffMain(argv, { cwd = process.cwd(), now = Date.now() } = {}) {
  const [sub, ...rest] = argv;
  if (!sub || sub === "--help" || sub === "-h") {
    out(USAGE);
    return sub ? 0 : 2;
  }
  let a;
  try {
    a = parseArgs({
      args: rest,
      allowPositionals: true,
      strict: true,
      options: {
        next: { type: "string" },
        goal: { type: "string" },
        done: { type: "string", multiple: true },
        "in-progress": { type: "string", multiple: true },
        blocked: { type: "string", multiple: true },
        question: { type: "string", multiple: true },
        file: { type: "string", multiple: true },
        skill: { type: "string", multiple: true },
        ref: { type: "string", multiple: true },
        to: { type: "string" },
        for: { type: "string" },
        host: { type: "string" },
        cwd: { type: "string" },
        transcript: { type: "string" },
        "session-id": { type: "string" },
        reason: { type: "string" },
        always: { type: "boolean" },
        keep: { type: "boolean" },
        json: { type: "boolean" },
        md: { type: "boolean" },
      },
    });
  } catch (e) {
    err(`${e.message}\n\n${USAGE}`);
    return 2;
  }
  const v = a.values;
  const dir = v.cwd || cwd;
  for (const k of ["to", "for", "host"]) {
    if (v[k] !== undefined && !HOSTS.includes(hostArg(v[k]))) {
      err(`--${k} must be one of ${HOSTS.join(", ")}`);
      return 2;
    }
  }
  switch (sub) {
    case "write": {
      if (!v.next && !v.goal) {
        err("write needs --next (and usually --goal)");
        return 2;
      }
      const { file, handoff } = writeHandoff(
        {
          reason: "manual",
          from: { host: hostArg(v.host) ?? "other" },
          to: { host: hostArg(v.to) ?? null },
          project: { cwd: "" },
          goal: v.goal,
          nextAction: v.next,
          state: { done: v.done, inProgress: v["in-progress"], blocked: v.blocked },
          openQuestions: v.question,
          files: v.file,
          skills: v.skill,
          refs: (v.ref ?? []).map((r) => {
            const i = r.indexOf(":");
            return { kind: r.slice(0, i), value: r.slice(i + 1) };
          }),
        },
        { cwd: dir, now: new Date(now) },
      );
      out(v.json ? JSON.stringify({ file, id: handoff.id }) : `Wrote ${handoff.id} → ${file}`);
      return 0;
    }
    case "list": {
      const all = listHandoffs(dir);
      if (v.json) out(JSON.stringify(all.map(({ file, handoff: h }) => ({ id: h.id, file, createdAt: h.createdAt, reason: h.reason, from: h.from.host, consumed: h.consumed }))));
      else if (!all.length) out("No handoffs in this project.");
      else for (const { handoff: h } of all) out(`${h.id}  ${h.reason.padEnd(11)} from ${hostName(h.from.host)}${h.consumed ? `  (resumed by ${hostName(h.consumed.by)})` : ""}  ${h.nextAction || h.goal}`.slice(0, 200));
      return 0;
    }
    case "show":
    case "resume-from": {
      const found = readHandoff(dir, a.positionals[0] ?? "latest");
      if (!found) {
        err(`no handoff ${a.positionals[0] ?? "here"} (ad handoff list)`);
        return 1;
      }
      const h = found.handoff;
      if (sub === "show") {
        out(v.json ? JSON.stringify(h, null, 2) : renderMarkdown(h));
        return 0;
      }
      const target = hostArg(v.for) ?? null;
      const brief = resumeBrief(h, { target });
      out(v.json ? JSON.stringify({ id: h.id, file: found.file, brief }) : brief);
      // A packet carried in from elsewhere is left as it is.
      if (!v.keep && !found.external) {
        try {
          markConsumed(found.file, target ?? "other", new Date(now));
        } catch {
          // read-only or gone: the brief is already out
        }
      }
      return 0;
    }
    case "from-transcript": {
      // The hooks' detached job: quiet, never fails loudly.
      try {
        if (!v.transcript) return 2;
        const text = fs.readFileSync(v.transcript, "utf8");
        const h = handoffFromTranscript({ text, host: hostArg(v.host) ?? null, cwd: dir, sessionId: v["session-id"] ?? null, transcriptPath: v.transcript, reason: v.reason === "precompact" ? "precompact" : "session-end", always: Boolean(v.always), now });
        if (!h) return 0;
        const { file } = writeHandoff(h, { cwd: dir });
        if (v.json) out(JSON.stringify({ file, id: h.id, reason: h.reason }));
        return 0;
      } catch {
        return 0;
      }
    }
    default:
      err(`unknown subcommand "${sub}"\n\n${USAGE}`);
      return 2;
  }
}
