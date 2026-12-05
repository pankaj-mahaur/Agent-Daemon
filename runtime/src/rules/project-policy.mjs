// The project policy engine (Phase D G4.1b). A project's `.agent-daemon/policy.yml`
// names protected paths, production targets and command patterns; once the user has
// reviewed and accepted it (`ad rules policy accept`, never a silent write), the
// PreToolUse hook judges every call against the accepted copy alongside the rules check.
//
//   version: 1
//   protected_paths:            # Write/Edit/apply_patch targets, and shell writers' paths
//     - "infra/prod/**"         # shorthand: ask
//     - path: "secrets/**"      # or paths: [...]
//       decision: deny          # ask (default) | deny
//       except: ["secrets/README.md"]
//       reason: "keys live here"
//   production_targets:         # a deploy tool naming a production target
//     - name: prod cluster
//       values: [prod-eu, production]
//       programs: [kubectl, helm] # default: the deploy tools below
//       decision: ask
//   commands:                   # the rules schema: program, subcommands, flags
//     - { program: terraform, subcommands: [destroy], decision: deny }
//   allow:                      # carve-outs from this policy (never from your rules)
//     - { program: terraform, subcommands: [plan] }
//     - { path: "infra/prod/README.md" }
//
// Pure: no fs, no spawn. A gate against accidents, not a sandbox: a shell redirect, an
// editor run by the shell, or a target held in a variable is a stated limit.

import { commandsIn, programName } from "./shell.mjs";
import { argvMatches, writeTargets, dialectOf, firstNonOption } from "./match.mjs";
import { projectRelative, globsMatch } from "./paths.mjs";
import { parsePolicyYaml, PolicyYamlError } from "./policy-yaml.mjs";

export const POLICY_VERSION = 1;
export const DEPLOY_PROGRAMS = Object.freeze(["kubectl", "helm", "terraform", "tofu", "pulumi", "aws", "gcloud", "az", "fly", "flyctl", "vercel", "netlify", "heroku", "doctl", "eb", "serverless", "sls", "cdk", "ansible-playbook", "docker", "docker-compose", "kustomize", "argocd", "wrangler", "railway", "firebase", "psql", "mysql", "mongosh", "redis-cli"]);

// Shell programs whose path arguments a protected path covers. "last": only the
// destination (cp); "all": every operand.
const SHELL_WRITERS = {
  rm: "all", rmdir: "all", unlink: "all", shred: "all", mv: "all", cp: "last", tee: "all", truncate: "all", touch: "all",
  chmod: "rest", chown: "rest", ln: "last", install: "last", rsync: "last",
  "remove-item": "all", "set-content": "all", "add-content": "all", "clear-content": "all", "out-file": "all", "new-item": "all", "move-item": "all", "copy-item": "last", "rename-item": "all",
  del: "all", erase: "all", rd: "all", ri: "all", sc: "all", ac: "all",
};
const SHELL_TOOLS = new Set(["bash", "powershell", "shell", "shell_command", "exec_command", "local_shell", "exec", "container.exec"]);
const TOP_KEYS = new Set(["version", "protected_paths", "production_targets", "commands", "allow"]);
const DECISIONS = new Set(["ask", "deny"]);

const strList = (v) => (v == null ? null : Array.isArray(v) ? v : [v]);

function strings(v, where, errors, { required = false } = {}) {
  const l = strList(v);
  if (l == null) {
    if (required) errors.push(`${where}: required`);
    return null;
  }
  if (!l.length && required) errors.push(`${where}: must not be empty`);
  const out = [];
  for (const x of l) {
    if (typeof x !== "string" || !x.trim()) errors.push(`${where}: every entry must be a non-empty string`);
    else out.push(x.trim());
  }
  return out;
}

function decisionOf(v, where, errors) {
  if (v == null) return "ask";
  if (!DECISIONS.has(v)) {
    errors.push(`${where}.decision: must be ask or deny`);
    return "ask";
  }
  return v;
}

function onlyKeys(obj, allowed, where, errors) {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) errors.push(`${where}: unknown key ${k}`);
}

const badGlob = (g) => g.startsWith("/") || /^[A-Za-z]:/.test(g) || g.split(/[\\/]/).includes("..");

function compileCommand(o, where, effect, errors) {
  const program = typeof o.program === "string" ? o.program.trim() : "";
  if (!program || /\s/.test(program)) errors.push(`${where}.program: one program name`);
  return {
    kind: "command",
    effect,
    origin: `policy:${where}`,
    program,
    subcommands: strings(o.subcommands, `${where}.subcommands`, errors),
    flags: strings(o.flags, `${where}.flags`, errors),
    ...(o.reason ? { reason: String(o.reason) } : {}),
  };
}

function pathsOf(o, where, errors) {
  if (o.path != null && o.paths != null) errors.push(`${where}: path or paths, not both`);
  const globs = strings(o.path ?? o.paths, `${where}.path`, errors, { required: true }) ?? [];
  for (const g of globs) if (badGlob(g)) errors.push(`${where}.path: ${JSON.stringify(g)} must be project-relative`);
  return globs;
}

/**
 * Check and compile a parsed policy. → {policy, errors, warnings}
 * policy: {version, entries: [...neutral entries]} (the conflict detector's shape too).
 */
export function compilePolicy(doc) {
  const errors = [];
  const warnings = [];
  const entries = [];
  if (doc == null || typeof doc !== "object" || Array.isArray(doc)) return { policy: null, errors: ["the policy must be a map (version, protected_paths, …)"], warnings };
  for (const k of Object.keys(doc)) if (!TOP_KEYS.has(k)) errors.push(`unknown key ${k} (a typo would silently weaken the policy)`);
  if (doc.version !== POLICY_VERSION) errors.push(`version: must be ${POLICY_VERSION}`);
  const listOf = (k) => {
    const v = doc[k];
    if (v == null) return [];
    if (!Array.isArray(v)) {
      errors.push(`${k}: must be a list`);
      return [];
    }
    return v;
  };
  listOf("protected_paths").forEach((p, i) => {
    const where = `protected_paths[${i}]`;
    if (typeof p === "string") {
      if (badGlob(p)) errors.push(`${where}: ${JSON.stringify(p)} must be project-relative`);
      entries.push({ kind: "write", effect: "ask", origin: `policy:${where}`, globs: [p], except: [] });
      return;
    }
    if (!p || typeof p !== "object" || Array.isArray(p)) return errors.push(`${where}: a glob or a map`);
    onlyKeys(p, ["path", "paths", "decision", "except", "reason"], where, errors);
    const except = strings(p.except, `${where}.except`, errors) ?? [];
    entries.push({ kind: "write", effect: decisionOf(p.decision, where, errors), origin: `policy:${where}`, globs: pathsOf(p, where, errors), except, ...(p.reason ? { reason: String(p.reason) } : {}) });
  });
  listOf("production_targets").forEach((t, i) => {
    const where = `production_targets[${i}]`;
    if (!t || typeof t !== "object" || Array.isArray(t)) return errors.push(`${where}: a map with values`);
    onlyKeys(t, ["name", "value", "values", "programs", "decision", "reason"], where, errors);
    if (t.value != null && t.values != null) errors.push(`${where}: value or values, not both`);
    const values = strings(t.values ?? t.value, `${where}.values`, errors, { required: true }) ?? [];
    for (const v of values) if (v.length < 3) warnings.push(`${where}: ${JSON.stringify(v)} is very short and may match unrelated arguments`);
    const programs = strings(t.programs, `${where}.programs`, errors);
    entries.push({ kind: "target", effect: decisionOf(t.decision, where, errors), origin: `policy:${where}`, name: t.name ? String(t.name) : values[0] ?? "", values, programs, ...(t.reason ? { reason: String(t.reason) } : {}) });
  });
  listOf("commands").forEach((c, i) => {
    const where = `commands[${i}]`;
    if (!c || typeof c !== "object" || Array.isArray(c)) return errors.push(`${where}: a map with program`);
    onlyKeys(c, ["program", "subcommands", "flags", "decision", "reason"], where, errors);
    entries.push(compileCommand(c, where, decisionOf(c.decision, where, errors), errors));
  });
  listOf("allow").forEach((a, i) => {
    const where = `allow[${i}]`;
    if (!a || typeof a !== "object" || Array.isArray(a)) return errors.push(`${where}: a map with program or path`);
    const isPath = a.path != null || a.paths != null;
    if (isPath === (a.program != null)) return errors.push(`${where}: either program or path`);
    if (isPath) {
      onlyKeys(a, ["path", "paths", "reason"], where, errors);
      entries.push({ kind: "write", effect: "allow", origin: `policy:${where}`, globs: pathsOf(a, where, errors), except: [] });
    } else {
      onlyKeys(a, ["program", "subcommands", "flags", "reason"], where, errors);
      entries.push(compileCommand(a, where, "allow", errors));
    }
  });
  if (!entries.length && !errors.length) warnings.push("the policy names nothing to check");
  return { policy: errors.length ? null : { version: POLICY_VERSION, entries }, errors, warnings };
}

/** policy.yml text → {policy, errors, warnings}. Never throws. */
export function readPolicyText(text) {
  try {
    return compilePolicy(parsePolicyYaml(text));
  } catch (err) {
    return { policy: null, errors: [err instanceof PolicyYamlError ? err.message : `unreadable: ${err?.message ?? err}`], warnings: [] };
  }
}

// ---- evaluation --------------------------------------------------------------------------

const commandOf = (input) => input?.command ?? input?.cmd ?? input?.action?.command;
const isOpt = (a) => a.startsWith("-") && a.length > 1;

/** The paths a shell command writes, as far as its argv says (redirects are a stated limit). */
function shellWritePaths(argv, os) {
  const name = programName(String(argv[0] ?? "")).toLowerCase();
  const mode = SHELL_WRITERS[name];
  if (!mode) return [];
  const ps = name.includes("-") || ["del", "erase", "rd", "ri", "sc", "ac"].includes(name);
  const ops = [];
  const args = argv.slice(1);
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === "--") {
      ops.push(...args.slice(i + 1).map(String));
      break;
    }
    // PowerShell named path parameters: -Path x, -LiteralPath x, -Destination x.
    if (ps && /^-(?:path|literalpath|destination|filepath)$/i.test(a)) {
      if (args[i + 1] != null) ops.push(String(args[++i]));
      continue;
    }
    if (ps && isOpt(a)) {
      // -Value "text" carries content, not a path.
      if (/^-(?:value|encoding|itemtype|name)$/i.test(a)) i++;
      continue;
    }
    if (isOpt(a) || (os === "windows" && /^\/[A-Za-z?]{1,3}$/.test(a))) continue;
    ops.push(a);
  }
  if (!ops.length) return [];
  if (mode === "last") return [ops[ops.length - 1]];
  if (mode === "rest") return ops.slice(1); // chmod MODE file…
  return ops;
}

function targetHit(entry, argv, os) {
  const fold = (s) => String(s).toLowerCase();
  const prog = fold(programName(String(argv[0] ?? "")));
  const programs = (entry.programs ?? DEPLOY_PROGRAMS).map(fold);
  if (!programs.includes(prog)) return false;
  const values = entry.values.map(fold);
  for (const raw of argv.slice(1)) {
    const a = fold(raw);
    if (values.includes(a)) return true;
    const eq = a.indexOf("=");
    if (eq > 0 && values.includes(a.slice(eq + 1))) return true;
    // kubectl --context=arn:…/prod-eu, gcloud …/projects/production
    const tail = a.split(/[/:]/).pop();
    if (tail && tail !== a && values.includes(tail)) return true;
  }
  return false;
}

function pathHit(entry, rels, os) {
  for (const rel of rels) if (globsMatch(entry.globs, rel, { os }) && !(entry.except?.length && globsMatch(entry.except, rel, { os }))) return rel;
  return null;
}

/**
 * Judge one call against an accepted policy.
 * @param {{entries:object[]}} policy
 * @param {{tool:string, input:object, os?:string, cwd?:string, project_root?:string}} call
 * @returns {null|{decision:"ask"|"deny", hits:{origin:string, effect:string, what:string, reason?:string}[]}}
 *   null: the policy says nothing (an allow entry clears the command or path it covers).
 */
export function evaluatePolicy(policy, call) {
  const entries = Array.isArray(policy?.entries) ? policy.entries : [];
  if (!entries.length) return null;
  const tool = String(call?.tool ?? "").toLowerCase();
  const os = call?.os ?? "linux";
  const shell = SHELL_TOOLS.has(tool);
  const commands = shell && commandOf(call.input) != null ? commandsIn(commandOf(call.input), { dialect: dialectOf(call), os }) : [];
  const root = call.project_root ?? call.cwd;
  const rel = (p) => projectRelative(p, { cwd: call.cwd ?? root, root, os });
  const writes = [...writeTargets(call), ...commands.flatMap((c) => shellWritePaths(c.argv, os))].map(rel).filter((r) => r !== null);
  // An allow entry cancels the policy only for the command or path it covers: in
  // `kubectl get pods && terraform destroy` the allowed get doesn't clear the destroy.
  const allows = entries.filter((e) => e.effect === "allow");
  const cmdAllowed = (x) => allows.some((a) => a.kind === "command" && argvMatches(a, x.argv, { os, dialect: x.dialect }));
  const pathAllowed = (p) => allows.some((a) => a.kind === "write" && globsMatch(a.globs, p, { os }));
  const liveCommands = commands.filter((x) => !cmdAllowed(x));
  const liveWrites = writes.filter((p) => !pathAllowed(p));
  const hits = [];
  for (const e of entries) {
    if (e.effect === "allow") continue;
    let what = null;
    if (e.kind === "write") {
      const p = pathHit(e, liveWrites, os);
      if (p) what = `writes ${p}`;
    } else if (e.kind === "command") {
      const c = liveCommands.find((x) => argvMatches(e, x.argv, { os, dialect: x.dialect }));
      if (c) {
        const sub = firstNonOption(c.argv.slice(1), { program: e.program });
        what = `runs ${programName(String(c.argv[0]))}${sub ? " " + sub : ""}`;
      }
    } else if (e.kind === "target") {
      if (liveCommands.some((x) => targetHit(e, x.argv, os))) what = `targets ${e.name}`;
    }
    if (what) hits.push({ origin: e.origin, effect: e.effect, what, ...(e.reason ? { reason: e.reason } : {}) });
  }
  if (!hits.length) return null;
  return { decision: hits.some((h) => h.effect === "deny") ? "deny" : "ask", hits };
}
