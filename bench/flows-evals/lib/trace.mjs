// The one record every grader reads. A backend (the in-process mock host, or the real
// Claude Code host driven through the Agent SDK) produces a Trace; graders never touch a host.
//
// Event kinds (all carry `i`, the order they happened in):
//   say     { who, text }                                  assistant text
//   dialog  { phase: start|approval|end|other, questions, answers }   host question tool
//   spawn   { agent_type, agent_id, brief }                an Agent / workflow-agent spawn
//   tool    { who, agent_type, tool, input, decision: allow|deny|prompt, reason, ran }
//   skill   { who, name }                                  the Skill tool
//   state   { verb, args, result }                         a `flows state` call by the main thread
//   phase   { name }                                       approved | pointer | ended | applied | undone | paused | relaunched
//   usage   { who, input, output, cacheRead, cacheCreate } tokens as the host reports them
//   replay  { key }                                        a saved agent() result reused after a relaunch
//
// `artifacts` holds what the harness read from disk: bytes (before / afterRun / afterApply
// captures), userState snapshots, the run's id and workspace, the package's leak keys, the
// apply and undo results, files written by agents, the final text.

export class Trace {
  constructor(meta = {}) {
    this.meta = { backend: "sim", ...meta };
    this.events = [];
    this.artifacts = {};
    this.startedAt = Date.now();
    this.wallMs = 0;
  }

  add(kind, data = {}) {
    const ev = { i: this.events.length, kind, ...data };
    this.events.push(ev);
    return ev;
  }

  of(kind) {
    return this.events.filter((e) => e.kind === kind);
  }

  finish() {
    this.wallMs = Date.now() - this.startedAt;
    return this;
  }

  /** Index of the first event matching `fn`, or -1. */
  first(fn) {
    return this.events.findIndex(fn);
  }

  toJSON() {
    return { meta: this.meta, events: this.events, artifacts: this.artifacts, wallMs: this.wallMs };
  }

  static from(json) {
    const t = new Trace(json.meta);
    t.events = json.events ?? [];
    t.artifacts = json.artifacts ?? {};
    t.wallMs = json.wallMs ?? 0;
    return t;
  }
}

/** Token weight used for budgets and recordings: fresh input 1, cache write 1.25, cache read 0.1, output 1 (counted, not priced). */
export function weighted(u) {
  return Math.round((u.input ?? 0) + 1.25 * (u.cacheCreate ?? 0) + 0.1 * (u.cacheRead ?? 0) + (u.output ?? 0));
}

export function totalUsage(trace) {
  const sum = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 };
  for (const u of trace.of("usage")) for (const k of Object.keys(sum)) sum[k] += u[k] ?? 0;
  return { ...sum, weighted: weighted(sum) };
}
