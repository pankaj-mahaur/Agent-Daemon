// `ad memory sessions …` (plan G3.2): the opt-in session search in a terminal.
//   on            start keeping redacted snippets of this project's typed prompts (your own terminal only)
//   off           stop, and wipe every snippet (secure delete)
//   status        on or off, and how many snippets are kept
//   index         read new transcripts of this project now
//   search <words…> [--all-projects] [--json]   this project's snippets; every project only when asked
//   delete        wipe this project's snippets (secure delete); --all-projects wipes all

import path from "node:path";
import { PRODUCT } from "../product.mjs";

const PENDING = ": the database is busy, so the file was not compacted yet; run `ad memory sessions delete --all-projects` again";
const USAGE = "usage: ad memory sessions on|off|status|index|search <words…> [--all-projects] [--json]|delete [--all-projects]";

/**
 * @param {string[]} argv  the words after `sessions`
 * @param {{out?:Function, cwd?:string, handle?:object, token?:Function, allProjects?:boolean,
 *   json?:boolean, now?:Date, env?:object, home?:string, list?:Function, read?:Function}} [o]
 * → exit code
 */
export async function sessionsMain(argv = [], o = {}) {
  const out = o.out ?? ((l) => console.log(l));
  const cwd = path.resolve(o.cwd ?? process.cwd());
  const now = o.now ?? new Date();
  const [verb = "status", ...words] = argv;
  if (!["on", "off", "status", "index", "search", "delete"].includes(verb)) {
    out(USAGE);
    return 1;
  }
  const S = await import("./session-search.mjs");
  const handle = o.handle ?? (await (await import("./episodic.mjs")).db().catch(() => null));
  if (!handle) {
    out(`${PRODUCT.displayName}: the memory store can't be opened (run ad doctor).`);
    return 1;
  }
  const projectId = await projectKey(cwd);
  const ctx = { projectId, cwd, now, env: o.env, home: o.home, list: o.list, read: o.read };

  if (verb === "on") {
    if (!S.sessionSearchEnabled(handle)) {
      // It widens what is kept: the user's own terminal, like the other config verbs.
      const { cliToken } = await import("./memory-cli.mjs");
      const t = await cliToken({ token: o.token, out });
      if (!t.token) {
        out(`${PRODUCT.displayName}: session search stays off: turning it on needs your own terminal (${t.refused}).`);
        return 2;
      }
      S.setSessionSearch(handle, "on", { now });
    }
    const r = await S.indexSessions(handle, ctx);
    out(`Session search is on: the prompts you type in this project's sessions are kept as redacted snippets (secrets masked, home as ~) for ${S.SESSION_RETENTION_DAYS} days; ${r?.added ?? 0} added now. Turn off (wipes them): ad memory sessions off`);
    return 0;
  }
  if (verb === "off") {
    const was = S.sessionStats(handle).all;
    const r = S.setSessionSearch(handle, "off", { now });
    out(`Session search is off: ${was} snippet${was === 1 ? "" : "s"} deleted${r.compacted ? " (secure delete)" : PENDING}. Nothing is read or kept.`);
    return r.compacted ? 0 : 1;
  }
  if (verb === "delete") {
    const r = S.secureDeleteSessions(handle, { projectId: o.allProjects ? null : projectId });
    out(`${r.deleted} snippet${r.deleted === 1 ? "" : "s"} deleted${o.allProjects ? " in every project" : " in this project"}${r.compacted ? " (secure delete)" : PENDING}.`);
    return r.compacted ? 0 : 1;
  }
  if (!S.sessionSearchEnabled(handle)) {
    out(`Session search is off: nothing is kept. Turn on in your own terminal: ad memory sessions on`);
    return verb === "status" ? 0 : 1;
  }
  if (verb === "status") {
    const s = S.sessionStats(handle, { projectId });
    out(`Session search is on: ${s.here} snippet${s.here === 1 ? "" : "s"} in this project, ${s.all} in all, kept ${S.SESSION_RETENTION_DAYS} days. Turn off (wipes them): ad memory sessions off`);
    return 0;
  }
  const r = await S.indexSessions(handle, ctx);
  if (verb === "index") {
    out(`Indexed: ${r.added} new snippet${r.added === 1 ? "" : "s"}${r.skipped ? `, ${r.skipped} left out (looked like a secret)` : ""}.`);
    return 0;
  }
  const query = words.join(" ");
  if (!S.ftsQuery(query)) {
    out(USAGE);
    return 1;
  }
  const rows = S.searchSessions(handle, { query, projectId, allProjects: Boolean(o.allProjects), now });
  if (o.json) {
    out(JSON.stringify(rows));
    return 0;
  }
  if (!rows.length) out(`No match${o.allProjects ? "" : " in this project (every project: --all-projects)"}.`);
  for (const x of rows) out(`${x.at.slice(0, 10)} ${x.host} ${x.session_id ?? "-"}${o.allProjects ? ` [${x.project_id}]` : ""}\n  ${x.text}`);
  return 0;
}

/** The project's id, or its root path when it has none yet. */
async function projectKey(cwd) {
  const { findProject } = await import("../mistakes/history.mjs");
  const root = findProject(cwd).root;
  const { projectIdOf } = await import("./projects.mjs");
  return projectIdOf(root) ?? `path:${root}`;
}
