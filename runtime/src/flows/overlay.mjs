// F9, the project overlay (plugin-skills-workflows 05 §6 F9): a file a team commits at
// <repo>/.agent-daemon/flows-overlay.json to adjust flows for their repo. It may only add or
// tighten: extra exit checks, a skill per slot where the user bound none, a lower wave cap, a
// narrower set of profiles, and extra rules text for roles. It never loosens a guard or a cap:
// any other key is refused, and so is a wave above 3 or a profile outside the known four.
//
// Gated like `rules.lock`: the file in the repo has no effect on its own. The user accepts it in
// their own terminal (`flows overlay accept`, the review token); the accepted copy, pinned by
// the file's sha-256, is kept under <ad root>/flows/overlays/. An edited file is drift: the
// accepted copy stays in force (it only ever tightened) and the edit waits for a new accept.
// A deleted file is drift too; `flows overlay forget` removes the accepted copy.
//
//   {
//     "version": 1,
//     "checks":   ["npm test", …],                   at most 8, one line each, ≤ 200 characters
//     "bindings": { "review": "skill-name", … },     slots and names as `flows bind`
//     "caps":     { "wave": 1 },                     a ceiling on the user's wave cap (1–3)
//     "profiles": ["default", "quality"],            the profiles allowed in this repo
//     "roles":    { "reviewer": "text", … }          extra rules text per role, ≤ 600 characters
//   }

import fs from "node:fs";
import path from "node:path";
import { BIND_NAME, BIND_SLOTS } from "./context.mjs";
import { lintMarkdown, lintScript } from "./lint.mjs";
import { parseChecks } from "./write-verbs.mjs";
import { findSecrets } from "../security/secret-patterns.mjs";
import TIERS from "./tiers-data.mjs";

import { OVERLAY_PROFILES, acceptedPath, overlayLine, overlayPath, overlayState, real, sha256 } from "./overlay-state.mjs";

export { OVERLAY_FILE, OVERLAY_LINE, OVERLAY_PROFILES, acceptedPath, applyOverlay, overlayChecks, overlayLine, overlayPath, overlayState } from "./overlay-state.mjs";
export const OVERLAY_BUDGETS = Object.freeze({ fileBytes: 8000, roleChars: 600, rolesChars: 2000 });
const KEYS = new Set(["version", "checks", "bindings", "caps", "profiles", "roles"]);
// Keys a team might reach for that would loosen something: named in the refusal.
const LOOSENING = new Set(["prove", "enforce", "guards", "rules", "allow", "deny", "permissions", "allowRules", "allow-once", "hooks", "env", "model", "effort", "budgets", "rounds", "agents"]);

/**
 * Lint an overlay's text. → { value, findings: [{ rule, message, where? }] } (value is null when
 * the text doesn't parse). Budgets, closure (known keys, slots, roles, profiles), the flows text
 * lint on checks and role text, no fences or script markup in role text, no secrets anywhere.
 */
export function lintOverlay(text) {
  const findings = [];
  const add = (rule, message, where) => findings.push({ rule, message, ...(where ? { where } : {}) });
  const s = String(text);
  if (Buffer.byteLength(s) > OVERLAY_BUDGETS.fileBytes) add("budget", `the overlay is at most ${OVERLAY_BUDGETS.fileBytes} bytes`);
  for (const h of findSecrets(s)) add("secret", `a secret (${h.kind}) can't be in a committed overlay`);
  let v;
  try {
    v = JSON.parse(s);
  } catch {
    add("json", "the overlay is not valid JSON");
    return { value: null, findings };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    add("json", "the overlay is a JSON object");
    return { value: null, findings };
  }
  if (v.version !== 1) add("version", "version is 1");
  for (const k of Object.keys(v)) {
    if (LOOSENING.has(k)) add("loosen", `an overlay only adds or tightens: "${k}" isn't something it can set`, k);
    else if (!KEYS.has(k)) add("unknown-key", `unknown key "${k}"`, k);
  }
  if (v.checks !== undefined) {
    if (!Array.isArray(v.checks)) add("checks", "checks is a list of commands", "checks");
    else {
      const p = parseChecks(v.checks);
      if (p.error) add("checks", p.error, "checks");
      else p.items.forEach((c, i) => lintScript(`checks[${i}]`, c).forEach((f) => add(f.rule, f.message, `checks[${i}]`)));
    }
  }
  if (v.bindings !== undefined) {
    if (!v.bindings || typeof v.bindings !== "object" || Array.isArray(v.bindings)) add("bindings", "bindings maps a slot to a skill name", "bindings");
    else
      for (const [slot, name] of Object.entries(v.bindings)) {
        if (!BIND_SLOTS.includes(slot)) add("closure", `unknown slot "${slot}" (${BIND_SLOTS.join(", ")})`, `bindings.${slot}`);
        else if (typeof name !== "string" || !BIND_NAME.test(name)) add("bindings", "a skill is bound by name only: lowercase letters, digits and - _ . :, at most 64 characters", `bindings.${slot}`);
      }
  }
  if (v.caps !== undefined) {
    const ok = v.caps && typeof v.caps === "object" && !Array.isArray(v.caps) && Object.keys(v.caps).every((k) => k === "wave");
    if (!ok) add("caps", "caps holds only wave", "caps");
    else if (v.caps.wave !== undefined && !(Number.isInteger(v.caps.wave) && v.caps.wave >= 1 && v.caps.wave <= 3)) add(Number(v.caps.wave) > 3 ? "loosen" : "caps", "caps.wave is a ceiling of 1, 2 or 3", "caps.wave");
  }
  if (v.profiles !== undefined) {
    if (!Array.isArray(v.profiles) || v.profiles.length === 0) add("profiles", "profiles is a non-empty list", "profiles");
    else {
      for (const p of v.profiles) if (!OVERLAY_PROFILES.includes(p)) add("closure", `unknown profile "${p}"`, "profiles");
      if (new Set(v.profiles).size !== v.profiles.length) add("profiles", "a profile is listed twice", "profiles");
    }
  }
  if (v.roles !== undefined) {
    if (!v.roles || typeof v.roles !== "object" || Array.isArray(v.roles)) add("roles", "roles maps a role to extra rules text", "roles");
    else {
      let total = 0;
      for (const [role, t] of Object.entries(v.roles)) {
        const where = `roles.${role}`;
        if (!TIERS.roles.includes(role)) add("closure", `unknown role "${role}"`, where);
        if (typeof t !== "string" || !t.trim()) {
          add("roles", "a role's text is a non-empty string", where);
          continue;
        }
        total += t.length;
        if (t.length > OVERLAY_BUDGETS.roleChars) add("budget", `a role's text is at most ${OVERLAY_BUDGETS.roleChars} characters`, where);
        // No workflow-script injection: no fences, no front matter, no markup, no workflow-script shapes.
        if (/`{3}|~{3}|^---\s*$|<\/?[a-z][^>]*>|\bexport\s+(?:const|default|function)\b|\bimport\s*\(|\brequire\s*\(/im.test(t)) add("injection", "role text is plain prose: no fences, front matter, markup or script", where);
        for (const f of lintMarkdown(where, t)) add(f.rule, f.message, where);
      }
      if (total > OVERLAY_BUDGETS.rolesChars) add("budget", `role text is at most ${OVERLAY_BUDGETS.rolesChars} characters in all`, "roles");
    }
  }
  return { value: v, findings };
}

const show = (s) => String(s).replace(/[\u{0}-\u{8}\u{b}-\u{1f}\u{7f}-\u{9f}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{feff}]/gu, "?");

/**
 * flows overlay [lint|accept|forget] [--project <dir>]
 * Reading and lint are ungated; accept and forget are the user's, in their own terminal.
 */
export async function overlayVerb(rest, { out, env, isTTY, home, root, cwd, now, o, top }) {
  const args = [...rest];
  let project = null;
  const i = args.indexOf("--project");
  if (i >= 0) {
    if (typeof args[i + 1] !== "string") return usage(out);
    project = path.resolve(cwd, args[i + 1]);
    args.splice(i, 2);
  }
  project ??= top ?? cwd;
  const [sub = "show", ...extra] = args;
  if (extra.length || !["show", "lint", "accept", "forget"].includes(sub)) return usage(out);
  const file = overlayPath(project);

  if (sub === "show") {
    const st = overlayState({ project, root });
    out(overlayLine(st));
    if (st.state === "drift") out(st.fileSha ? "the file was edited since it was accepted: the accepted copy stays in effect until you accept the edit (`flows overlay accept`)" : "the file was removed: the accepted copy stays in effect until `flows overlay forget`");
    if (st.state === "unaccepted") {
      let clean = false;
      try {
        clean = lintOverlay(fs.readFileSync(file, "utf8")).findings.length === 0;
      } catch {
        /* unreadable: not clean */
      }
      out(clean ? "not in effect: review it, then accept it in your own terminal (`flows overlay accept`)" : "not in effect, and it fails the lint: `flows overlay lint` shows why");
    }
    if (st.state === "invalid") out("not in effect: the accepted copy doesn't hold (edited or unreadable); accept the file again, or `flows overlay forget`");
    const v = st.state === "ok" || st.state === "drift" ? st.value : null;
    if (v) {
      for (const c of v.checks ?? []) out(`  check: ${show(c)}`);
      for (const [s, n] of Object.entries(v.bindings ?? {})) out(`  bind ${s}: ${show(n)}`);
      for (const [r, t] of Object.entries(v.roles ?? {})) out(`  role ${r}: ${show(t).replace(/\n/g, " ")}`);
    }
    return 0;
  }
  if (sub === "lint") {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      out(`no overlay at ${file}`);
      return 1;
    }
    const { findings } = lintOverlay(text);
    if (!findings.length) {
      out(`overlay: clean (sha=${sha256(Buffer.from(text)).slice(0, 12)})`);
      return 0;
    }
    for (const f of findings) out(`  ${f.rule}${f.where ? ` ${f.where}` : ""}: ${f.message}`);
    out(`overlay: ${findings.length} finding${findings.length === 1 ? "" : "s"}`);
    return 1;
  }

  // accept: show exactly what the token will accept, then accept only those bytes.
  let shown = null;
  if (sub === "accept") {
    try {
      shown = fs.readFileSync(file);
    } catch {
      out(`no overlay at ${file}. Nothing changed.`);
      return 1;
    }
    out(`accepting ${file} (sha=${sha256(shown).slice(0, 12)}):`);
    for (const l of String(shown).split("\n")) out(`  | ${show(l)}`);
  }
  // accept / forget: the user's own terminal.
  const { userGate } = await import("./gate.mjs");
  const refused = await userGate(o, { out, env, isTTY, root, home });
  if (refused) {
    out(refused);
    return 1;
  }
  const dest = acceptedPath(root, project);
  if (sub === "forget") {
    fs.rmSync(dest, { force: true });
    out("overlay: the accepted copy is removed (no overlay in effect)");
    return 0;
  }
  // Read the file after the token prompt, and accept exactly those bytes.
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    out(`no overlay at ${file}. Nothing changed.`);
    return 1;
  }
  if (!buf.equals(shown)) {
    out("the overlay changed after it was shown: run accept again. Nothing changed.");
    return 1;
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf);
  } catch {
    out("the overlay is not UTF-8. Nothing changed.");
    return 1;
  }
  const { findings } = lintOverlay(text);
  if (findings.length) {
    for (const f of findings) out(`  ${f.rule}${f.where ? ` ${f.where}` : ""}: ${f.message}`);
    out("the overlay fails the lint. Nothing changed.");
    return 1;
  }
  const sha = sha256(buf);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ project: real(project), sha, accepted: now.toISOString(), text }, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, dest);
  out(`overlay: accepted sha=${sha.slice(0, 12)} (${now.toISOString().slice(0, 10)})`);
  return 0;
}

const usage = (out) => {
  out("flows overlay [lint|accept|forget] [--project <dir>]   the repo's overlay (accept and forget are yours, in your own terminal)");
  return 1;
};
