// `ad rules policy …` — the project policy (Phase D G4.1b) and the conflict report (G1.6).
//   show       what is accepted, what policy.yml says now, and whether they differ (default)
//   check      validate policy.yml (exit 1 on errors)
//   accept     enforce policy.yml as it is now (the user, in their own terminal; --sha <prefix> is required and
//              pins the text they reviewed)
//   drop       stop enforcing it (policy.yml stays)
//   conflicts  contradicting and shadowed entries across your rules and the accepted policy

import path from "node:path";
import { PRODUCT } from "../product.mjs";

export function policyUsage(command = (v) => `ad ${v}`) {
  return [
    `${PRODUCT.displayName} project policy (.agent-daemon/policy.yml):`,
    `  ${command("rules policy show")}        what is enforced here, and unaccepted changes`,
    `  ${command("rules policy check")}       validate policy.yml`,
    `  ${command("rules policy accept")}      enforce policy.yml as it is now (you, in your terminal)`,
    `  ${command("rules policy drop")}        stop enforcing it`,
    `  ${command("rules policy conflicts")}   rules and policy entries that contradict or shadow each other`,
  ].join("\n");
}

const describe = (e) => {
  if (e.kind === "write") return `${e.effect} writes to ${e.globs.join(", ")}${e.except?.length ? ` except ${e.except.join(", ")}` : ""}`;
  if (e.kind === "target") return `${e.effect} ${e.programs?.length ? e.programs.join("/") : "deploy tools"} naming ${e.values.join(", ")}`;
  return `${e.effect} ${[e.program, ...(e.subcommands ?? [])].join(" ")}${e.flags?.length ? ` (${e.flags.join(" ")})` : ""}`;
};

/** The project root a command run here means: the git top, else the folder. */
async function projectRootOf(cwd) {
  const { gitRoots } = await import("../hooks/git-root.mjs");
  const g = gitRoots(path.resolve(cwd));
  return g?.top ?? path.resolve(cwd);
}

/** Your rules that apply in this project, plus the global ones, as conflict entries. */
export async function conflictEntries({ root, projectRoot, platform = process.platform } = {}) {
  const { loadGuards, projectFor } = await import("../hooks/guards.mjs");
  const { fromLockRule } = await import("../rules/conflicts.mjs");
  const { readAccepted } = await import("../rules/policy-store.mjs");
  const { snapshot } = loadGuards(root ? { root } : undefined);
  const here = snapshot && projectRoot ? projectFor(snapshot, projectRoot, { platform }) : null;
  const lock = [...(here?.project?.rules ?? []), ...(snapshot?.global?.rules ?? [])].map(fromLockRule);
  const rec = projectRoot ? readAccepted(projectRoot, { ...(root ? { root } : {}), platform }) : null;
  const policy = rec && !rec.error ? rec.policy.entries : [];
  return [...lock, ...policy].filter(Boolean);
}

/** → exit code */
export async function policyMain(argv = [], o = {}) {
  const out = o.out ?? ((l) => console.log(l));
  const env = o.env ?? process.env;
  const isTTY = o.isTTY ?? (() => Boolean(process.stdin.isTTY && process.stdout.isTTY));
  const command = o.command ?? ((v) => `ad ${v}`);
  const name = PRODUCT.displayName;
  const sub = argv[0] ?? "show";
  const rest = argv.slice(1);
  if (["--help", "-h", "help"].includes(sub)) {
    out(policyUsage(command));
    return 0;
  }
  if (!["show", "check", "accept", "drop", "conflicts"].includes(sub)) {
    out(policyUsage(command));
    return 1;
  }
  const fromAgent = env.AD_TOOL_SHELL === "1" || !isTTY();
  if ((sub === "accept" || sub === "drop") && fromAgent) {
    out(`${name}: the project policy is changed by the user, in their own terminal. Nothing changed.`);
    return 1;
  }
  const store = await import("../rules/policy-store.mjs");
  const { adRoot } = await import("../ad-root.mjs");
  const root = o.root ?? adRoot({ env });
  const projectRoot = o.projectRoot ?? (await projectRootOf(o.cwd ?? process.cwd()));
  const opts = { root };

  if (sub === "conflicts") {
    const { findConflicts } = await import("../rules/conflicts.mjs");
    const conflicts = findConflicts(await conflictEntries({ root, projectRoot }));
    if (rest.includes("--json")) {
      out(JSON.stringify(conflicts, null, 2));
      return 0;
    }
    if (!conflicts.length) {
      out(`${name}: no conflicting rules here.`);
      return 0;
    }
    for (const c of conflicts) out(`${c.type === "contradiction" ? "contradiction" : "shadowed"}  ${c.note}`);
    return 0;
  }

  const st = store.policyStatus(projectRoot, opts);
  const p = st.proposed;
  if (sub === "check") {
    if (!p.exists) {
      out(`${name}: no ${store.POLICY_FILE} here.`);
      return 1;
    }
    for (const e of p.errors) out(`error: ${e}`);
    for (const w of p.warnings ?? []) out(`warning: ${w}`);
    if (p.errors.length) return 1;
    out(`${name}: ${store.POLICY_FILE} is valid (${p.policy.entries.length} entr${p.policy.entries.length === 1 ? "y" : "ies"}, sha ${p.sha256.slice(0, 12)}).`);
    return 0;
  }
  if (sub === "accept") {
    const i = rest.indexOf("--sha");
    const expectSha = i >= 0 ? rest[i + 1] ?? "" : null;
    if (!expectSha || !/^[0-9a-f]{8,64}$/i.test(expectSha)) {
      out(`${name}: accept needs --sha <the 12-character sha \`${command("rules policy show")}\` printed>, so only the text you reviewed is enforced.`);
      return 1;
    }
    try {
      const rec = store.acceptPolicy(projectRoot, { ...opts, expectSha });
      out(`${name}: the project policy is now enforced here (${rec.policy.entries.length} entr${rec.policy.entries.length === 1 ? "y" : "ies"}, sha ${rec.sha256.slice(0, 12)}).`);
      return 0;
    } catch (err) {
      out(`${name}: ${err.message}. Nothing changed.`);
      return 1;
    }
  }
  if (sub === "drop") {
    out(store.dropAccepted(projectRoot, opts) ? `${name}: the project policy is no longer enforced here (${store.POLICY_FILE} stays).` : `${name}: no project policy was enforced here.`);
    return 0;
  }
  // show
  const STATE = {
    none: `no ${store.POLICY_FILE} here`,
    unaccepted: `${store.POLICY_FILE} is not enforced yet: review it, then \`${command("rules policy accept")}\``,
    current: "enforced, and policy.yml matches what you accepted",
    changed: `policy.yml changed since you accepted it: the accepted copy is still what runs; review the change, then \`${command("rules policy accept")}\``,
    invalid: `${store.POLICY_FILE} has errors (\`${command("rules policy check")}\`)${st.accepted ? ": the accepted copy is still what runs" : ""}`,
    removed: `${store.POLICY_FILE} is gone but an accepted copy still runs: \`${command("rules policy drop")}\` to stop it`,
    unreadable: st.note ?? "the accepted policy can't be read",
  };
  out(`${name} project policy (${projectRoot}): ${STATE[st.state]}`);
  if (st.accepted) {
    out(`accepted ${st.accepted.accepted_at} (sha ${st.accepted.sha256.slice(0, 12)}):`);
    for (const e of st.accepted.policy.entries) out(`  ${e.origin.replace(/^policy:/, "")}  ${describe(e)}`);
  }
  if (p.exists && p.policy && st.state !== "current") {
    out(`policy.yml now (sha ${p.sha256.slice(0, 12)}):`);
    for (const e of p.policy.entries) out(`  ${e.origin.replace(/^policy:/, "")}  ${describe(e)}`);
  }
  return 0;
}
