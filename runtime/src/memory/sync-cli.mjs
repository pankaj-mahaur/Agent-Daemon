// `ad memory sync init|push|pull|status` (MCP platform plan G3.3): personal sync of your
// accepted learnings through a private git repo you name. Runtime only (D2).
//
// init, push and pull need your own terminal (the review token's checks, as `learnings
// export|import` do). Pulled notes wait for your review in `ad review`.

import path from "node:path";
import { PRODUCT } from "../product.mjs";

export const SYNC_VERBS = Object.freeze(["init", "push", "pull", "status"]);

function parseArgs(argv, values) {
  const r = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) r._.push(a);
    else if (values.includes(a)) {
      if (i + 1 >= argv.length) return { error: `${a} needs a value` };
      r[a.slice(2)] = argv[++i];
    } else return { error: `unknown option ${a}` };
  }
  return r;
}

/**
 * Run one sync verb. → exit code.
 * @param {string[]} argv the words after `sync`
 * @param {{out?:Function, cwd?:string, env?:object, handle?:object, token?:Function, ask?:Function,
 *   keys?:string[], home?:string, now?:Date, command?:(v:string)=>string}} [o]
 */
export async function syncMain(argv = [], o = {}) {
  const out = o.out ?? ((l) => console.log(l));
  const command = o.command ?? ((v) => `ad ${v}`);
  const env = o.env ?? process.env;
  const cwd = path.resolve(o.cwd ?? process.cwd());
  const S = await import("./sync.mjs");
  const verb = argv[0];
  const usage = `usage: ${command("memory sync")} init <private repo URL or path> [--branch <name>] · push [--name <name>] · pull [--name <name>] · status`;
  if (!SYNC_VERBS.includes(verb)) {
    out(usage);
    return 1;
  }
  const a = parseArgs(argv.slice(1), verb === "init" ? ["--branch"] : verb === "status" ? [] : ["--name"]);
  if (a.error || a._.length !== (verb === "init" ? 1 : 0)) {
    out(a.error ?? usage);
    return 1;
  }

  if (verb === "status") {
    const cfg = S.readConfig(env);
    if (!cfg) {
      out(`${PRODUCT.displayName}: sync isn't set up. Start: ${command("memory sync init")} <private repo>`);
      return 0;
    }
    out(`Sync: ${S.shownRemote(cfg.remote)} (branch ${cfg.branch}) · this machine ${cfg.machine}`);
    out(`  last push ${cfg.last_push ?? "never"} · last pull ${cfg.last_pull ?? "never"} · this project syncs as "${S.defaultName(cwd)}"`);
    return 0;
  }

  const { cliToken } = await import("./memory-cli.mjs");
  const t = await cliToken({ token: o.token, ...(o.ask ? { ask: o.ask } : {}), out });
  if (!t.token) {
    out(`${PRODUCT.displayName}: Nothing done: sync needs your own terminal (${t.refused}).`);
    return 2;
  }

  if (verb === "init") {
    const r = S.initSync({ remote: a._[0], ...(a.branch ? { branch: a.branch } : {}), env });
    if (r.error) {
      out(`${PRODUCT.displayName}: Nothing set up: ${r.error}.`);
      return 1;
    }
    out(`${PRODUCT.displayName}: sync goes to ${S.shownRemote(r.config.remote)} (branch ${r.config.branch}). Use a private repo: it gets your accepted notes' words.`);
    out(`Send this project's: ${command("memory sync push")} · bring the other machines' in for review: ${command("memory sync pull")}`);
    return 0;
  }

  const n = S.checkName(a.name ?? S.defaultName(cwd));
  if (n.error) {
    out(`${PRODUCT.displayName}: Nothing done: ${n.error}.`);
    return 1;
  }
  if (!S.readConfig(env)) {
    out(`${PRODUCT.displayName}: sync isn't set up. Start: ${command("memory sync init")} <private repo>`);
    return 1;
  }
  const ep = await import("./episodic.mjs");
  const handle = o.handle ?? (await ep.db().catch(() => null));
  if (!handle) {
    out(`${PRODUCT.displayName}: the memory store can't be opened (run ${command("doctor")}).`);
    return 1;
  }
  const keys = o.keys !== undefined ? o.keys : (await import("./scope.mjs")).hookProjectKeys(cwd, { env });
  const now = o.now ?? new Date();

  if (verb === "push") {
    const { screenPrompt } = await import("./prompt-screen.mjs");
    const r = await S.pushSync(handle, { keys, name: n.name, env, now, screen: (x) => screenPrompt(x, { userWords: false }), ...(o.home ? { home: o.home } : {}) });
    if (r.error) {
      out(`${PRODUCT.displayName}: Nothing pushed: ${r.error}.`);
      return 1;
    }
    out(`${PRODUCT.displayName}: ${r.changed ? "Pushed" : "Already up to date:"} ${r.notes} accepted note${r.notes === 1 ? "" : "s"} for "${n.name}".`);
    if (r.skipped) out(`${r.skipped} note${r.skipped === 1 ? " was" : "s were"} left out: still holding a secret-shaped value.`);
    return 0;
  }

  // pull: into this project's review queue, as `learnings import` does.
  const { slugOfKeys, idOfKeys } = await import("./projects.mjs");
  const { folderPaths } = await import("./forget.mjs");
  const { slugCollides } = await import("./safety.mjs");
  if (folderPaths(cwd, { env }).some((p) => slugCollides(handle, ep.projectSlug(p), p))) {
    out(`${PRODUCT.displayName}: Nothing pulled: this folder shares its memory with another folder.`);
    return 1;
  }
  const r = await S.pullSync(handle, { name: n.name, projectSlug: slugOfKeys(keys) ?? ep.projectSlug(cwd), projectId: idOfKeys(keys), env, now });
  if (r.error) {
    out(`${PRODUCT.displayName}: Nothing pulled: ${r.error}.`);
    return 1;
  }
  const skipped = [r.same && `${r.same} you already have`, r.deleted && `${r.deleted} you deleted before`, r.secret && `${r.secret} holding a secret-shaped value`].filter(Boolean);
  out(`${PRODUCT.displayName}: from ${r.machines} other machine${r.machines === 1 ? "" : "s"}, ${r.added + r.flagged} note${r.added + r.flagged === 1 ? "" : "s"} wait for your review${r.flagged ? ` (${r.flagged} held back for a closer look)` : ""}${skipped.length ? `; skipped ${skipped.join(", ")}` : ""}. Review: ${command("review")}`);
  if (r.bad) out(`${r.bad} file${r.bad === 1 ? "" : "s"} in the repo couldn't be read and ${r.bad === 1 ? "was" : "were"} skipped.`);
  for (const b of r.badFiles ?? []) out(`  ${b}`);
  if (r.rulesHeld) out(`${r.rulesHeld} rule${r.rulesHeld === 1 ? " was" : "s were"} held back: accept the notes, then propose their rules in review.`);
  return 0;
}
