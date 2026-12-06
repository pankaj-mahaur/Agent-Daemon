// F9, the overlay's read side (overlay.mjs has the lint and the verb). Kept apart so the plugin
// server's closure (context.mjs) reads an overlay without the lint, whose verb lists pull in the
// memory store. Static files only: the repo's file and the accepted copy, nothing runs.
//
// The accepted copy is <ad root>/flows/overlays/<sha256(realpath(project))[:16]>.json:
//   { project, sha, accepted, text }   sha = sha256 of the file's bytes when it was accepted
// It was linted at accept; here it is hash-checked and its shape checked again (a copy whose
// shape doesn't hold applies nothing).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const OVERLAY_FILE = path.join(".agent-daemon", "flows-overlay.json");
export const OVERLAY_PROFILES = Object.freeze(["default", "quality", "budget", "inherit"]);
// The slots and the name rule of `flows bind` (context.mjs); repeated here, not imported, to keep this module a leaf.
const SLOTS = ["clarify", "plan", "tdd", "debug", "review", "verify", "research", "finish"];
const NAME = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;
const KEYS = new Set(["version", "checks", "bindings", "caps", "profiles", "roles"]);

export const overlayPath = (project) => path.join(project, OVERLAY_FILE);
export const acceptedDir = (root) => path.join(root, "flows", "overlays");
export const real = (d) => {
  try {
    return fs.realpathSync.native(d);
  } catch {
    return path.resolve(d);
  }
};
export const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
export const acceptedPath = (root, project) => path.join(acceptedDir(root), `${sha256(real(project)).slice(0, 16)}.json`);
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** Does a parsed overlay hold its shape (no unknown key, every value in range)? The lint is stricter. */
export function overlayShapeOk(v) {
  if (!isObj(v) || v.version !== 1 || Object.keys(v).some((k) => !KEYS.has(k))) return false;
  if (v.checks !== undefined && !(Array.isArray(v.checks) && v.checks.length <= 8 && v.checks.every((c) => typeof c === "string" && c.length && c.length <= 200 && !/[\n\r]/.test(c)))) return false;
  if (v.bindings !== undefined && !(isObj(v.bindings) && Object.entries(v.bindings).every(([s, n]) => SLOTS.includes(s) && typeof n === "string" && NAME.test(n)))) return false;
  if (v.caps !== undefined && !(isObj(v.caps) && Object.keys(v.caps).every((k) => k === "wave") && (v.caps.wave === undefined || [1, 2, 3].includes(v.caps.wave)))) return false;
  if (v.profiles !== undefined && !(Array.isArray(v.profiles) && v.profiles.length && v.profiles.length <= 4 && new Set(v.profiles).size === v.profiles.length && v.profiles.every((p) => OVERLAY_PROFILES.includes(p)))) return false;
  if (v.roles !== undefined && !(isObj(v.roles) && Object.keys(v.roles).length <= 10 && Object.entries(v.roles).every(([r, t]) => /^[a-z][a-z-]{0,30}$/.test(r) && typeof t === "string" && t.length <= 600))) return false;
  return true;
}

function readAccepted(root, project) {
  let a;
  try {
    a = JSON.parse(fs.readFileSync(acceptedPath(root, project), "utf8"));
  } catch (e) {
    return { state: e?.code === "ENOENT" ? "none" : "invalid" };
  }
  if (!isObj(a) || a.project !== real(project) || typeof a.sha !== "string" || typeof a.text !== "string" || sha256(Buffer.from(a.text)) !== a.sha) return { state: "invalid" };
  let value;
  try {
    value = JSON.parse(a.text);
  } catch {
    return { state: "invalid" };
  }
  return overlayShapeOk(value) ? { state: "ok", sha: a.sha, accepted: typeof a.accepted === "string" ? a.accepted : null, value } : { state: "invalid" };
}

/**
 * The overlay's state for a project. → { state, fileSha?, sha?, accepted?, value? }
 *   none        no file and nothing accepted
 *   unaccepted  a file, nothing accepted (no effect; `flows overlay` says whether it passes the lint)
 *   invalid     an accepted copy that doesn't hold (tampered or unreadable): no effect
 *   ok          the file matches the accepted copy (in effect)
 *   drift       the file was edited or removed since it was accepted (the accepted copy stays in
 *               effect: it only ever tightened; the edit waits for a new accept)
 */
export function overlayState({ project, root }) {
  let buf = null;
  try {
    buf = fs.readFileSync(overlayPath(project));
  } catch {
    /* no file */
  }
  const fileSha = buf ? sha256(buf) : null;
  const a = readAccepted(root, project);
  if (a.state === "ok") return { state: fileSha === a.sha ? "ok" : "drift", fileSha, sha: a.sha, accepted: a.accepted, value: a.value };
  if (a.state === "invalid") return { state: "invalid", fileSha };
  return buf ? { state: "unaccepted", fileSha } : { state: "none" };
}

// How strong a profile's models are; inherit follows the session, ranked as default.
const RANK = { budget: 0, default: 1, inherit: 1, quality: 2 };
const inEffect = (o) => (o && (o.state === "ok" || o.state === "drift") ? o.value : null);

/**
 * Apply an in-effect overlay to the user's settings. Only ever tightens. Pure.
 * @param {{profile:{name:string, saved:string}, wave:number, bound:[string,string][]}} user
 */
export function applyOverlay({ profile, wave, bound }, o) {
  const v = inEffect(o);
  if (!v) return { profile, wave, bound };
  const w = Number.isInteger(v.caps?.wave) ? Math.min(wave, v.caps.wave) : wave;
  // Outside the list: the nearest allowed profile at or above the user's (never a cheaper one), else the strongest allowed.
  let p = profile;
  if (Array.isArray(v.profiles) && !v.profiles.includes(profile.name)) {
    const byRank = [...v.profiles].sort((x, y) => RANK[x] - RANK[y]);
    p = { name: byRank.find((x) => RANK[x] >= RANK[profile.name]) ?? byRank.at(-1), saved: profile.saved };
  }
  const have = new Set(bound.map(([s]) => s));
  return { profile: p, wave: w, bound: [...bound, ...Object.entries(v.bindings ?? {}).filter(([s]) => !have.has(s))] };
}

/** The accepted overlay's checks (in effect), for the allow-rule paste block. */
export const overlayChecks = (o) => inEffect(o)?.checks ?? [];

/** The `overlay:` line of flows context. */
export function overlayLine(o) {
  if (!o || o.state === "none") return "overlay: none";
  if (o.state === "unaccepted" || o.state === "invalid") return `overlay: ${o.state}${o.fileSha ? ` sha=${o.fileSha.slice(0, 12)}` : ""}`;
  const v = o.value;
  const day = typeof o.accepted === "string" && /^\d{4}-\d{2}-\d{2}T/.test(o.accepted) && !Number.isNaN(Date.parse(o.accepted)) ? o.accepted.slice(0, 10) : "invalid";
  const roles = Object.keys(v.roles ?? {}).filter((r) => /^[a-z][a-z-]{0,30}$/.test(r)).sort();
  return `overlay: ${o.state} sha=${o.sha.slice(0, 12)} accepted=${day} checks=${v.checks?.length ?? 0} bindings=${Object.keys(v.bindings ?? {}).length} roles=${roles.join("+") || "-"} wave=${v.caps?.wave ?? "-"} profiles=${v.profiles?.join("+") ?? "-"}`;
}

export const OVERLAY_LINE = /^overlay: (?:none|(?:unaccepted|invalid)(?: sha=[0-9a-f]{12})?|(?:ok|drift) sha=[0-9a-f]{12} accepted=(?:invalid|\d{4}-\d{2}-\d{2}) checks=[0-8] bindings=[0-8] roles=(?:-|[a-z][a-z-]{0,30}(?:\+[a-z][a-z-]{0,30}){0,9}) wave=(?:-|[1-3]) profiles=(?:-|[a-z]+(?:\+[a-z]+){0,3}))$/;
