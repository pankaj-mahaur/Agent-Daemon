// Where the project policy lives (G4.1b), and the hook's side of it.
//
// The project's `.agent-daemon/policy.yml` is a proposal: nothing is enforced until the
// user reviews and accepts it (`ad rules policy accept`, the review token's). The accepted
// copy — compiled entries plus the file's sha256 — lives under ad's own folder
// (`<ad root>/policies/<project key>.json`), which self-protection already guards, so an
// agent that edits policy.yml changes nothing until the user accepts it again.
// Fail-open: a policy that can't be read or judged lets the call run, with a notice.

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { adRoot as defaultRoot } from "../ad-root.mjs";
import { readPolicyText } from "./project-policy.mjs";

export const POLICY_FILE = path.join(".agent-daemon", "policy.yml");
export const POLICIES_DIR = "policies";

// node:crypto only when a policy is read (the hook's start-up budget).
const sha256 = (s) => (process.getBuiltinModule?.("node:crypto") ?? createRequire(import.meta.url)("node:crypto")).createHash("sha256").update(s).digest("hex");

/** A project root as a stable key: forward slashes, no trailing slash, case-folded on Windows/macOS. */
export function projectKey(projectRoot, { platform = process.platform } = {}) {
  let s = String(projectRoot).replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  if (platform === "win32" || platform === "darwin") s = s.toLowerCase();
  return sha256(s).slice(0, 24);
}

export const policyFileOf = (projectRoot) => path.join(projectRoot, POLICY_FILE);
export const acceptedPathOf = (projectRoot, { root = defaultRoot(), platform = process.platform } = {}) => path.join(root, POLICIES_DIR, `${projectKey(projectRoot, { platform })}.json`);

/** The accepted copy, or null (none, or unreadable: `error` says which). */
export function readAccepted(projectRoot, opts = {}) {
  const file = acceptedPathOf(projectRoot, opts);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    return err?.code === "ENOENT" ? null : { error: `can't read the accepted policy (${err?.code ?? "error"})` };
  }
  try {
    const doc = JSON.parse(text);
    if (!doc || doc.v !== 1 || !Array.isArray(doc.policy?.entries) || typeof doc.sha256 !== "string") return { error: "the accepted policy file is malformed" };
    return doc;
  } catch {
    return { error: "the accepted policy file is malformed" };
  }
}

/** The project's policy.yml as it is now: {exists, text, sha256, policy, errors, warnings}. */
export function readProposed(projectRoot) {
  let text;
  try {
    text = fs.readFileSync(policyFileOf(projectRoot), "utf8");
  } catch (err) {
    return { exists: false, error: err?.code === "ENOENT" ? null : err?.code ?? "error", errors: [], warnings: [] };
  }
  return { exists: true, text, sha256: sha256(text), ...readPolicyText(text) };
}

/**
 * The state the CLI and doctor report: none | unaccepted | current | changed | invalid | removed | unreadable.
 */
export function policyStatus(projectRoot, opts = {}) {
  const proposed = readProposed(projectRoot);
  const accepted = readAccepted(projectRoot, opts);
  if (accepted?.error) return { state: "unreadable", proposed, accepted: null, note: accepted.error };
  if (!proposed.exists) return { state: accepted ? "removed" : "none", proposed, accepted };
  if (proposed.errors.length) return { state: "invalid", proposed, accepted };
  if (!accepted) return { state: "unaccepted", proposed, accepted };
  return { state: accepted.sha256 === proposed.sha256 ? "current" : "changed", proposed, accepted };
}

/** Accept the policy.yml text the user reviewed (its sha256 must still match). → the record. */
export function acceptPolicy(projectRoot, { expectSha = null, root = defaultRoot(), platform = process.platform, now = new Date() } = {}) {
  const proposed = readProposed(projectRoot);
  if (!proposed.exists) throw new Error(`no ${POLICY_FILE} in ${projectRoot}`);
  if (proposed.errors.length) throw new Error(`the policy has errors: ${proposed.errors.join("; ")}`);
  if (expectSha && !proposed.sha256.startsWith(expectSha)) throw new Error("policy.yml changed since you reviewed it: review it again");
  const record = { v: 1, project_root: projectRoot, sha256: proposed.sha256, accepted_at: now.toISOString(), policy: proposed.policy };
  const file = acceptedPathOf(projectRoot, { root, platform });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
  fs.renameSync(tmp, file);
  return record;
}

/** Stop enforcing a project's policy (the accepted copy goes; policy.yml stays). → removed? */
export function dropAccepted(projectRoot, opts = {}) {
  try {
    fs.unlinkSync(acceptedPathOf(projectRoot, opts));
    return true;
  } catch (err) {
    if (err?.code === "ENOENT") return false;
    throw err;
  }
}

/** Is any policy accepted at all? (The hook's fast path: one stat when there is none.) */
export function anyAccepted({ root = defaultRoot() } = {}) {
  try {
    return fs.readdirSync(path.join(root, POLICIES_DIR)).some((f) => f.endsWith(".json"));
  } catch {
    return false;
  }
}
