// F1f, the gated write verbs `flows checks set` and `flows bind` (plugin-skills-workflows 05 §F1f,
// 03 §9, 02 §1.6). The same gate as `profile set` and `caps set` (F1s): refused from the agent's
// shell (the marker, or no terminal), refused while the installed plugin and memory differ in
// version, then the review token from the user's own terminal. They save into the flows config
// (<ad root>/flows/config.json):
//   checks:   { items: ["npm test", …], saved }   the user's exit checks, one line each
//   bindings: { items: { plan: "name", … }, saved }   a skill pick per slot, by name only
// Reading (no arguments) is ungated and prints what is saved, verbatim, with its date.
// Nothing here runs a saved command or reads a skill: a binding is a name, and the presets only
// offer it (never pre-ticked; a name that is also a skill of the repo is flagged, never re-ticked).
//
//   flows checks                       list
//   flows checks set "<cmd>" […]       replace the saved checks (no argument clears them)
//   flows bind                         list
//   flows bind <slot> <skill>          save a pick for a slot; <skill> is a name, `plugin:skill` included
//   flows bind <slot> --clear          remove a slot's pick

import { BIND_NAME, BIND_SLOTS } from "./context.mjs";

/** A saved check: one line, no control characters, at most 200 characters (03 §9); at most 8 (the scripts' cap). */
export const CHECK_MAX_CHARS = 200;
export const CHECK_MAX_COUNT = 8;

// C0 and C1 controls, DEL, zero-width and bidirectional-control characters (a check that reads as one command and runs another), and the Unicode line and paragraph separators.
const CONTROL = /[\u{0}-\u{1f}\u{7f}-\u{9f}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{feff}]/u;

/** → { items } or { error }. */
export function parseChecks(words) {
  if (words.length > CHECK_MAX_COUNT) return { error: `flows checks set takes at most ${CHECK_MAX_COUNT} checks` };
  const items = [];
  for (const w of words) {
    if (typeof w !== "string" || !w.trim()) return { error: "a check can't be empty" };
    if (CONTROL.test(w)) return { error: "a check is one line with no control characters" };
    if (w.length > CHECK_MAX_CHARS) return { error: `a check is at most ${CHECK_MAX_CHARS} characters` };
    if (items.includes(w.trim())) return { error: `"${w.trim()}" is listed twice` };
    items.push(w.trim());
  }
  return { items };
}

/** → { slot, name } | { slot, clear: true } | { error }. */
export function parseBind(words) {
  const [slot, name, ...extra] = words;
  if (!BIND_SLOTS.includes(slot)) return { error: `flows bind takes a slot: ${BIND_SLOTS.join(", ")}` };
  if (extra.length || name === undefined) return { error: "flows bind <slot> <skill-name>, or <slot> --clear" };
  if (name === "--clear") return { slot, clear: true };
  if (!BIND_NAME.test(name)) return { error: "a skill is bound by name only: lowercase letters, digits and - _ . :, at most 64 characters" };
  return { slot, name };
}

const day = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}(T|$)/.test(v) && !Number.isNaN(Date.parse(v)) ? v.slice(0, 10) : null);
const savedText = (v, present) => (!present ? "not saved" : day(v) ? `saved ${day(v)}` : "saved, date unreadable");
// A saved line is the user's own text, shown in their terminal; control characters never reach it.
const show = (s) => String(s).replace(/[\u{0}-\u{1f}\u{7f}-\u{9f}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{feff}]/gu, "?");

function listChecks(c, out) {
  const items = Array.isArray(c.checks?.items) ? c.checks.items.filter((x) => typeof x === "string") : [];
  out(`checks: ${items.length ? `${items.length} saved` : "none"} (${savedText(c.checks?.saved, c.checks !== undefined)})`);
  items.forEach((x, i) => out(`  ${i + 1}. ${show(x)}`));
}

function listBindings(c, out) {
  const items = c.bindings?.items && typeof c.bindings.items === "object" && !Array.isArray(c.bindings.items) ? c.bindings.items : {};
  const rows = BIND_SLOTS.filter((s) => typeof items[s] === "string");
  out(`bindings: ${rows.length ? `${rows.length} saved` : "none"} (${savedText(c.bindings?.saved, c.bindings !== undefined)})`);
  for (const s of rows) out(`  ${s}: ${show(items[s])}`);
}

/**
 * @param {"checks"|"bind"} verb
 * @param {string[]} rest the words after the verb
 * @param {{out: Function, env: object, isTTY: Function, home: string, root: string, now: Date, name: string,
 *   o: object, readConfig: Function, writeConfig: Function, versionsGate: Function, askLine: Function, configPath: Function,
 *   packageName: string}} d what cli.mjs passes in (the gate's pieces live there)
 * @returns {Promise<number>}
 */
export async function writeVerb(verb, rest, d) {
  const { out, env, isTTY, home, root, now, o } = d;
  const cfg = d.readConfig(root);
  const c = cfg.state === "ok" ? cfg.value : {};
  if (rest.length === 0) {
    (verb === "checks" ? listChecks : listBindings)(c, out);
    if (cfg.state === "unreadable") out(`(the flows config can't be read: ${d.configPath(root)})`);
    return 0;
  }

  let want;
  if (verb === "checks") {
    want = rest[0] === "set" ? parseChecks(rest.slice(1)) : { error: "flows checks set \"<command>\" [\"<command>\" …]" };
  } else want = parseBind(rest);
  if (want.error) {
    out(want.error);
    return 1;
  }
  // F1s: the agent's shell never changes these (no command named to it).
  if (env.AD_TOOL_SHELL === "1" || !isTTY()) {
    out("flows settings are changed by the user, in their own terminal. Nothing changed.");
    return 1;
  }
  const v = d.versionsGate({ root, home, env });
  if (v) {
    out(`the flows plugin (${v.plugin}) and ${d.packageName} (${v.memory}) differ in version: run \`${v.fix}\` first. Nothing changed.`);
    return 1;
  }
  const rs = await import("../memory/review-service.mjs");
  const isToken = o.isToken ?? rs.isReviewToken;
  const t = await (o.token ?? (() => rs.reviewToken({ ask: o.ask ?? d.askLine, out, env, isTTY, ...(o.ancestry ? { ancestry: o.ancestry } : {}), ...(o.dialog ? { dialog: o.dialog } : {}) })))();
  if (!t?.token || !isToken(t.token)) {
    out(`nothing changed: this needs your own terminal (${t?.refused ?? "not your own terminal"}).`);
    return 1;
  }
  // The token prompt can take a while: read the config again, so a change made meanwhile (another terminal's `profile set`) isn't overwritten.
  const latest = d.readConfig(root);
  if (cfg.state === "unreadable" || latest.state === "unreadable") {
    out(`the flows config can't be read (${d.configPath(root)}): fix or remove it first. Nothing changed.`);
    return 1;
  }
  const c2 = latest.state === "ok" ? latest.value : {};
  const saved = now.toISOString();
  const day10 = saved.slice(0, 10);
  if (verb === "checks") {
    const next = { ...c2 };
    if (want.items.length) next.checks = { items: want.items, saved };
    else delete next.checks;
    d.writeConfig(root, next);
    out(want.items.length ? `checks: ${want.items.length} saved (saved ${day10})` : "checks: none (cleared)");
    return 0;
  }
  const items = c2.bindings?.items && typeof c2.bindings.items === "object" && !Array.isArray(c2.bindings.items) ? { ...c2.bindings.items } : {};
  if (want.clear) delete items[want.slot];
  else items[want.slot] = want.name;
  const next = { ...c2 };
  if (Object.keys(items).length) next.bindings = { items, saved };
  else delete next.bindings;
  d.writeConfig(root, next);
  out(want.clear ? `bindings: ${want.slot} cleared (saved ${day10})` : `bindings: ${want.slot} = ${want.name} (saved ${day10})`);
  return 0;
}
