// `flows setup|uninstall --host codex` (plugin-skills-workflows F1e, 03 §2.2): writes the Codex
// rendering into the user's own Codex CLI — $CODEX_HOME/skills/flow-<name>/ (with flows' marker
// .flows-skill.json) and $CODEX_HOME/agents/flow-<role>.toml (marker on the first line) — and
// records each as an item in flows' own ledger file (<ad root>/flows/ledger.json: ledger v2's
// code, kinds skill-dir and agent-file; D31 extension). Memory's ledger never holds these, so a
// memory uninstall leaves them. Uninstall removes an item only when it still carries the marker
// and nobody changed it; a folder or file of that name that isn't flows' is never written.
// The saved profile picks the role efforts, so re-running setup after `flows profile set`
// re-renders the skill folders.

import fs from "node:fs";
import path from "node:path";
import { codexHome } from "../memory-install/setup-codex.mjs";
import { filesSha, readFolder } from "../memory-install/codex-skills.mjs";
import { dropItem, openLedger2ForWrite, removalDecision, upsertItem, writeLedger2 } from "../memory-install/ledger2.mjs";
import { launcherFile } from "../memory/launch/dists.mjs";
import { readConfig, PROFILES } from "./cli.mjs";
import DATA from "./codex-sources-data.mjs";
import { renderCodex } from "./render-codex.mjs";
import { PRODUCT } from "../product.mjs";

/** The hosts `flows context --host` and the host verbs know. */
export const HOSTS = Object.freeze(["claude-code", "codex"]);
export const FLOWS_SKILL_MARKER = ".flows-skill.json";
export const AGENT_MARKER = `# Written by ${PRODUCT.bin} flows setup; uninstall removes it unless you change it.`;

export const flowsLedgerPath = (root) => path.join(root, "flows", "ledger.json");
// Under the flows ledger lock (allow-write.mjs), like every other writer of that ledger.
const locked = (fn) => async (ctx, o) => (await import("./allow-write.mjs")).withFlowsLedgerLock(ctx.root, () => fn(ctx, o));
export const setupCodex = locked((ctx, o) => setupCodexLocked(ctx, o));
export const uninstallCodex = locked((ctx, o) => uninstallCodexLocked(ctx, o));
const skillsRoot = (ctx) => path.join(codexHome(ctx), "skills");
const agentsRoot = (ctx) => path.join(codexHome(ctx), "agents");

const textFilesSha = (files) => filesSha(files.map((f) => ({ path: f.path, text: f.text })));

function readMarker(dir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, FLOWS_SKILL_MARKER), "utf8"));
    return m && typeof m === "object" ? m : null;
  } catch {
    return null;
  }
}

/** A flows skill folder or agent file as uninstall weighs it: { sha256, marker } or undefined. */
export function liveItem(kind, file, name) {
  if (!fs.existsSync(file)) return undefined;
  if (kind === "skill-dir") return { sha256: filesSha(readFolder(file, FLOWS_SKILL_MARKER)), marker: readMarker(file)?.name === name };
  const text = fs.readFileSync(file, "utf8");
  return { sha256: filesSha([{ path: path.basename(file), text }]), marker: text.startsWith(AGENT_MARKER + "\n") };
}

/** What setup would do with each rendered item → [{ kind, name, file, action, why?, files?, sha256 }]. */
export function planCodex(ctx, { profile }) {
  const cli = `node "${launcherFile(ctx.root).replace(/\\/g, "/")}" flows`;
  const tree = renderCodex(ctx.sources ?? DATA.sources, { profile, server: cli, codexParts: ctx.codexParts ?? DATA.codexParts });
  const skills = new Map();
  const agents = [];
  for (const [p, text] of Object.entries(tree)) {
    const m = /^skills\/([^/]+)\/(.+)$/.exec(p);
    if (m) {
      if (!skills.has(m[1])) skills.set(m[1], []);
      skills.get(m[1]).push({ path: m[2], text });
    } else agents.push({ name: path.basename(p, ".toml"), text: `${AGENT_MARKER}\n${text}` });
  }
  const plan = [];
  for (const [name, files] of skills) {
    const file = path.join(skillsRoot(ctx), name);
    const sha256 = textFilesSha(files);
    plan.push({ kind: "skill-dir", name, file, files, sha256, ...decide(file, sha256, () => readMarker(file)?.name === name && readMarker(file)?.sha256 === filesSha(readFolder(file, FLOWS_SKILL_MARKER))) });
  }
  for (const a of agents) {
    const file = path.join(agentsRoot(ctx), `${a.name}.toml`);
    const sha256 = filesSha([{ path: path.basename(file), text: a.text }]);
    const ours = () => {
      const live = liveItem("agent-file", file, a.name);
      const rec = ctx.ledger?.items.find((i) => i.kind === "agent-file" && i.locator?.name === a.name);
      return live.marker && rec?.value?.sha256 === live.sha256;
    };
    plan.push({ kind: "agent-file", name: a.name, file, text: a.text, sha256, ...decide(file, sha256, ours, () => liveItem("agent-file", file, a.name).sha256) });
  }
  return plan;
}

function decide(file, sha256, ours, liveSha = () => filesSha(readFolder(file, FLOWS_SKILL_MARKER))) {
  if (!fs.existsSync(file)) return { action: "add" };
  if (!ours()) return { action: "keep", why: "it isn't flows', or you changed it; left as it is" };
  return liveSha() === sha256 ? { action: "same" } : { action: "update" };
}

function writeSkill(p, now, version) {
  fs.rmSync(p.file, { recursive: true, force: true });
  for (const f of p.files) {
    const dest = path.join(p.file, ...f.path.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, f.text);
  }
  fs.writeFileSync(path.join(p.file, FLOWS_SKILL_MARKER), JSON.stringify({ name: p.name, version, sha256: p.sha256, publishedAt: now.toISOString() }, null, 2) + "\n");
}

/** → { code, lines } */
async function setupCodexLocked(ctx, { now = new Date() } = {}) {
  const lines = [];
  const file = flowsLedgerPath(ctx.root);
  const opened = openLedger2ForWrite(ctx.root, { now, file });
  if (opened.refuse) return { code: 2, lines: [opened.refuse] };
  if (opened.note) lines.push(opened.note);
  const ledger = opened.ledger;
  const cfg = readConfig(ctx.root);
  const profile = cfg.state === "ok" && PROFILES.includes(cfg.value?.profile?.value) ? cfg.value.profile.value : "default";
  const plan = planCodex({ ...ctx, ledger }, { profile });
  const created = [codexHome(ctx), skillsRoot(ctx), agentsRoot(ctx)].filter((d) => !fs.existsSync(d));
  const prevCreated = ledger.items.filter((i) => i.host === "codex" && (i.kind === "skill-dir" || i.kind === "agent-file")).flatMap((i) => i.created ?? []);
  const createdAll = [...new Set([...prevCreated, ...created])];
  let wrote = 0;
  for (const p of plan) {
    if (p.action === "keep") {
      lines.push(`kept ${ctx.display(p.file)}: ${p.why}`);
      continue;
    }
    if (p.action !== "same") {
      if (p.kind === "skill-dir") writeSkill(p, now, ctx.version);
      else {
        fs.mkdirSync(path.dirname(p.file), { recursive: true });
        fs.writeFileSync(p.file, p.text);
      }
      wrote++;
    }
    upsertItem(ledger, { host: "codex", kind: p.kind, file: p.file, locator: { name: p.name }, value: { sha256: p.sha256 }, version: ctx.version, created: createdAll, now });
  }
  await writeLedger2(ctx.root, ledger, { file });
  lines.push(`flows for Codex: ${wrote} written, ${plan.filter((p) => p.action === "same").length} already current, ${plan.filter((p) => p.action === "keep").length} kept (profile ${profile}).`);
  const presets = plan.filter((p) => p.kind === "skill-dir" && p.action !== "keep").map((p) => `$${p.name}`);
  lines.push(`Presets: ${presets.join(", ")}. Workspaces on Codex are unguarded (no hook screens the agents' edits); the leak check and per-file undo still apply.`);
  return { code: 0, lines };
}

/** → { code, lines } */
async function uninstallCodexLocked(ctx, { now = new Date() } = {}) {
  const file = flowsLedgerPath(ctx.root);
  const opened = openLedger2ForWrite(ctx.root, { now, file });
  if (opened.refuse) return { code: 2, lines: [opened.refuse] };
  const ledger = opened.ledger;
  const lines = [];
  const roots = [skillsRoot(ctx), agentsRoot(ctx)];
  const created = new Set();
  let removed = 0;
  for (const item of ledger.items.filter((i) => i.host === "codex" && (i.kind === "skill-dir" || i.kind === "agent-file"))) {
    for (const d of item.created ?? []) created.add(d);
    let d;
    try {
      d = removalDecision(item, liveItem(item.kind, item.file, item.locator?.name), { skillRoots: roots });
    } catch (e) {
      d = { action: "keep", why: `it couldn't be read (${e.code ?? e.message})` };
    }
    if (d.action === "keep") {
      lines.push(`kept ${ctx.display(item.file)}: ${d.why}`);
    } else if (d.action === "remove") {
      fs.rmSync(item.file, { recursive: true, force: true, maxRetries: 3 });
      removed++;
    }
    dropItem(ledger, item.id);
  }
  // Deepest first, so the Codex home goes only after its emptied skills/ and agents/.
  for (const d of [...created].sort((a, b) => b.length - a.length)) {
    try {
      if (fs.readdirSync(d).length === 0) fs.rmdirSync(d);
    } catch {}
  }
  if (ledger.items.length) await writeLedger2(ctx.root, ledger, { file });
  else fs.rmSync(file, { force: true });
  lines.unshift(`flows for Codex: ${removed} removed.`);
  return { code: 0, lines };
}

const HOST_USAGE = `flows setup --host codex            install the presets into your Codex CLI (skill folders, agent files)
flows uninstall --host codex        remove what flows setup wrote into your Codex CLI (yours is kept; allow rules stay)
flows uninstall                     the same, and take back the allow rules flows allow --write wrote
flows allow --write [--mode acceptEdits] [--project <dir>]   write the allow rules into .claude/settings.local.json
flows allow --remove [--project <dir>]                       take back exactly those rules`;

/** setup | uninstall | allow: the user's verbs, gated like the other set verbs (F1s). → exit code */
export async function hostVerbs(verb, rest, o) {
  const { out, env, home, root, cwd, now } = o;
  const opt = (n) => (rest.includes(n) ? rest[rest.indexOf(n) + 1] : undefined);
  const host = opt("--host");
  let run;
  if (verb === "setup" && host === "codex" && rest.length === 2) run = () => setupCodex(ctxOf(o), { now });
  else if (verb === "uninstall" && (rest.length === 0 || (host === "codex" && rest.length === 2)))
    run = async () => {
      const a = await uninstallCodex(ctxOf(o), { now });
      // --host codex removes only the Codex items; a bare uninstall also takes back the allow rules.
      if (host === "codex") return a;
      const { removeAllowRules } = await import("./allow-write.mjs");
      const b = await removeAllowRules({ root, now });
      // F3: and the opt-in skills index (03 §6).
      const { removeIndex } = await import("./user-skills.mjs");
      const c = removeIndex(root) ? ["flows skills index: removed."] : [];
      // FD33 (O15): and the Workflow|Agent matcher `flows enforce on` wired, put back exactly.
      const d = await (await import("./enforce-hook.mjs")).unwireEnforce({ home, env, root, now });
      return { code: Math.max(a.code, b.code, d.code), lines: [...a.lines, ...b.lines, ...c, ...d.lines] };
    };
  else if (verb === "allow" && (rest[0] === "--write" || rest[0] === "--remove")) {
    const mode = opt("--mode") ?? "default";
    const known = rest.slice(1).every((a, i, all) => (i % 2 === 0 ? ["--mode", "--project"].includes(a) && typeof all[i + 1] === "string" : true)) && rest.length % 2 === 1;
    if (!known || !["default", "acceptEdits"].includes(mode) || (rest[0] === "--remove" && opt("--mode"))) {
      out(HOST_USAGE);
      return 1;
    }
    const pv = opt("--project");
    if (pv !== undefined && pv.startsWith("--")) {
      out(HOST_USAGE);
      return 1;
    }
    const project = path.resolve(cwd, pv ?? ".");
    if (!fs.existsSync(project) || !fs.statSync(project).isDirectory()) {
      out(`${project} isn't a folder. Nothing changed.`);
      return 1;
    }
    const aw = await import("./allow-write.mjs");
    run = () => (rest[0] === "--write" ? aw.writeAllowRules({ project, root, mode, now }) : aw.removeAllowRules({ root, project, now }));
  }
  if (!run) {
    out(HOST_USAGE);
    return 1;
  }
  const { userGate } = await import("./gate.mjs");
  const refused = await userGate(o, { out, env, isTTY: o.isTTY, root, home });
  if (refused) {
    out(refused);
    return 1;
  }
  const r = await run();
  for (const l of r.lines) out(l);
  return r.code;
}

const ctxOf = (o) => ({ home: o.home, env: o.env, root: o.root, version: o.version ?? null, display: (p) => p, ...(o.sources ? { sources: o.sources } : {}) });
