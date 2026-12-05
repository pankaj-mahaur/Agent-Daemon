// F3, `flows skills` (plugin-skills-workflows 05 §F3, 03 §6), the user's own skills:
//   flows skills            the cached index: on or off, when scanned, how many skills
//   flows skills scan       opt in: index the user's and this project's skills, frontmatter only
//                           (gated as the other write verbs: the user's own terminal, the
//                           versions gate, the review token)
//   flows skills suggest    which indexed skills fit the `flows bind` slots (prints, saves nothing)
//   flows skills off        remove the index: no hints, no suggestions, no doctor rows
// Off by default: without a scan there is no index and nothing reads a skill folder.

import path from "node:path";
import { BIND_SLOTS } from "./context.mjs";
import { bindSuggestions, indexPath, readIndex, removeIndex, scanSkills, skillFolders, skillsFor, writeIndex } from "./user-skills.mjs";

const USAGE = `flows skills [scan|suggest|off]
  flows skills            whether your skills index is on, and what it holds
  flows skills scan       opt in: index your skills' names and descriptions (frontmatter only)
  flows skills suggest    which of your skills fit the flows bind slots
  flows skills off        remove the index (hints, suggestions and doctor rows stop)`;

/**
 * @param {string[]} rest the words after `skills`
 * @param {{out: Function, env: object, isTTY: Function, home: string, root: string, cwd: string, now: Date,
 *   o: object, versionsGate: Function, askLine: Function, packageName: string}} d
 */
export async function skillsVerb(rest, d) {
  const { out, env, isTTY, home, root, cwd, now, o } = d;
  const [sub = "list", ...extra] = rest;
  if (extra.length || !["list", "scan", "suggest", "off"].includes(sub)) {
    out(USAGE);
    return 1;
  }
  if (sub === "list") {
    const index = readIndex(root);
    if (!index) {
      out("skills index: off (opt in with `flows skills scan`; it reads names and descriptions only)");
      return 0;
    }
    const proj = index.projects[path.resolve(cwd)] ?? [];
    out(`skills index: on (scanned ${index.scanned ? index.scanned.slice(0, 10) : "date unreadable"}): ${index.user.length} of yours, ${proj.length} in this project`);
    for (const s of skillsFor(index, cwd)) out(`  ${s.name} (${s.scope}, ${s.host})`);
    return 0;
  }
  if (sub === "off") {
    out(removeIndex(root) ? "skills index: removed" : "skills index: off already");
    return 0;
  }
  if (sub === "suggest") {
    const index = readIndex(root);
    if (!index) {
      out("no skills index: run `flows skills scan` first (it's opt-in)");
      return 1;
    }
    const s = bindSuggestions(skillsFor(index, cwd), { slots: BIND_SLOTS });
    const slots = Object.keys(s);
    if (!slots.length) {
      out("no suggestions: none of your skills match a bind slot by name or description");
      return 0;
    }
    for (const slot of slots) out(`${slot}: ${s[slot].join(", ")}   (flows bind ${slot} ${s[slot][0]})`);
    return 0;
  }
  // scan: the user's own decision, like the other write verbs.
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
  const index = scanSkills({ home, env, project: cwd, now, previous: readIndex(root) });
  writeIndex(root, index);
  const proj = index.projects[path.resolve(cwd)] ?? [];
  out(`skills index: ${index.user.length} of yours, ${proj.length} in this project (names and descriptions only; ${indexPath(root)})`);
  out(`read: ${skillFolders({ home, env, project: cwd }).map((f) => f.dir).join(", ")}`);
  out("run `flows skills scan` again after adding a skill; `flows skills off` removes the index");
  return 0;
}
