// The tier rule of the flows layer (plugin-skills-workflows 02 §1.1, 03 §3, FD45), as pure
// functions over flows/tiers.json. The host does not cap a per-call model at the session's
// (S-TIER), so this is the ceiling: in every profile but `quality` no role runs above the
// session's model; `quality` never runs a role below what `default` gives it.
//
// A resolved call is { model, effort }: `model` is the alias to pass per call, or null to pass
// none (the agent inherits the session's model); `effort` is null to inherit the session's.

/** Session families the main thread may report, besides the ones tiers.json orders. */
export const EXTRA_FAMILIES = Object.freeze(["opusplan", "unknown"]);

/**
 * The family of a model id or alias as the main thread reports it: `[1m]` variants count as
 * their family; a full Bedrock or Vertex id (or anything unrecognised) is "unknown".
 */
export function familyOf(id) {
  if (typeof id !== "string") return "unknown";
  const s = id.trim().toLowerCase().replace(/\[1m\]$/, "");
  if (!s || s.length > 120) return "unknown";
  if (s === "opusplan") return "opusplan";
  // Bedrock (anthropic.…, us.anthropic.…, ARNs) and Vertex (…@date) ids: unknown by rule.
  if (/(^|[.:/])anthropic\./.test(s) || s.startsWith("arn:") || s.includes("@")) return "unknown";
  for (const f of ["haiku", "sonnet", "opus", "fable"]) {
    if (s === f || new RegExp(`^claude-(?:[\\w.-]*-)?${f}(?:-[\\w.-]*)?$`).test(s)) return f;
  }
  return "unknown";
}

/** Check tiers.json's shape; throws on anything the rule can't use. Returns the table. */
export function checkTable(table) {
  const fail = (m) => {
    throw new Error(`tiers.json: ${m}`);
  };
  if (!table || typeof table !== "object") fail("not an object");
  const { families, tiers, roles, profiles, efforts } = table;
  if (!Array.isArray(families) || families.join() !== "haiku,sonnet,opus,fable") fail("families must be haiku, sonnet, opus, fable (cheapest first)");
  if (!Array.isArray(efforts) || efforts.join() !== "low,medium,high,xhigh") fail("efforts must be low, medium, high, xhigh");
  for (const t of ["fast", "balanced", "deep", "max", "inherit"]) if (!tiers?.[t] || !("effort" in tiers[t])) fail(`tier ${t} missing`);
  if (!Array.isArray(roles) || !roles.length) fail("roles missing");
  for (const p of ["default", "quality", "budget", "inherit"]) {
    const prof = profiles?.[p];
    if (!prof) fail(`profile ${p} missing`);
    for (const r of [...roles.filter((r) => r !== "implementer-skills"), "ceiling"]) {
      if (!(prof[r] in tiers)) fail(`profile ${p}: role ${r} has no tier`);
    }
  }
  return table;
}

const rank = (table, family) => table.families.indexOf(family);

/** The family whose model the role actually runs on when it inherits (opusplan: Sonnet, the planner Opus). */
export function sessionFamilyFor(family, role) {
  if (family === "opusplan") return role === "planner" ? "opus" : "sonnet";
  return family;
}

/** The tier a role has in a profile (the skills variant shares the implementer's). */
export function tierOf(table, profile, role) {
  const prof = table.profiles[profile];
  if (!prof) throw new Error(`unknown profile ${JSON.stringify(profile)}`);
  const key = role === "implementer-skills" ? "implementer" : role;
  const tier = prof[key];
  if (!tier) throw new Error(`unknown role ${JSON.stringify(role)}`);
  return tier;
}

/**
 * The per-call model and effort for one role: the tier rule.
 * @param {object} table  tiers.json (checked)
 * @param {{family: string, profile: string, role: string, tier?: string}} q
 *   `tier` lets a step lower its role's tier; it is never allowed to raise it.
 */
export function resolveCall(table, { family, profile, role, tier }) {
  const own = tierOf(table, profile, role);
  let t = own;
  if (tier !== undefined) {
    if (!(tier in table.tiers)) throw new Error(`unknown tier ${JSON.stringify(tier)}`);
    if (tierRank(tier) > tierRank(own)) throw new Error(`a step may lower ${role}'s tier (${own}), never raise it to ${tier}`);
    t = tier;
  }
  if (t === "inherit") return { model: null, effort: null };
  const effort = table.tiers[t].effort;
  const fam = table.families.includes(family) || EXTRA_FAMILIES.includes(family) ? family : "unknown";
  if (fam === "unknown") return { model: t === "fast" ? "haiku" : null, effort };

  const session = sessionFamilyFor(fam, role);
  // opusplan's planner runs on Opus: the user's own choice for planning, not an upgrade.
  const pinned = fam === "opusplan" && role === "planner" ? "opus" : null;
  if (t === "fast") return { model: session === "haiku" ? pinned : "haiku", effort };
  if (profile === "quality" && (t === "deep" || t === "max") && rank(table, session) < rank(table, "opus")) {
    return { model: "opus", effort };
  }
  return { model: pinned, effort };
}

const TIER_ORDER = ["fast", "balanced", "deep", "max"];
/** fast < balanced < deep < max; inherit sits with deep (the session's own model). */
export function tierRank(t) {
  return t === "inherit" ? 2 : TIER_ORDER.indexOf(t);
}

/** The family a resolved call actually runs on (its alias, or the session's when it passes none). */
export function effectiveFamily(family, role, call) {
  if (call.model) return call.model;
  return sessionFamilyFor(family, role);
}

/** Every family × role for one profile: { [family]: { [role]: {model, effort} } }. */
export function tierTable(table, profile) {
  const out = {};
  for (const family of [...table.families, ...EXTRA_FAMILIES]) {
    out[family] = {};
    for (const role of table.roles) out[family][role] = resolveCall(table, { family, profile, role });
  }
  return out;
}
