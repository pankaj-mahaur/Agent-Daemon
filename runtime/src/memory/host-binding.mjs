// Project binding per host (G1.1, spike S-BIND in docs/memory/host-binding.md):
// which of the signals a host gives a stdio MCP server may name the user's
// project. scope.mjs asks here before it trusts the working folder.
//
// What the hosts document (S-BIND):
//   vscode         ${workspaceFolder} in args; `cwd` defaults to the workspace
//                  folder (editor-managed mcp.json): the working folder counts.
//   cursor         ${workspaceFolder} in args (the plugin passes --project with
//                  it); no documented cwd: the working folder counts only when
//                  it isn't a plugin's own folder.
//   kiro           only approved ${ENV} references, no workspace variable and no
//                  documented cwd: --project (an absolute path) or nothing.
//   agent-plugins  ${PLUGIN_ROOT} only; the server may start in the plugin's
//                  folder: --project or nothing.
// On every host, a working folder inside a plugin root the host announced
// (PLUGIN_ROOT, CLAUDE_PLUGIN_ROOT, CURSOR_PLUGIN_ROOT) is never the project:
// a marketplace clone is a git repo too.

import path from "node:path";
import { PRODUCT } from "../product.mjs";

/** Hosts whose working folder is never a project signal. */
export const CWD_NEVER = Object.freeze(["agent-plugins", "kiro"]);

export const PLUGIN_ROOT_VARS = Object.freeze(["PLUGIN_ROOT", "CLAUDE_PLUGIN_ROOT", "CURSOR_PLUGIN_ROOT"]);

const norm = (p, platform) => {
  const r = path.resolve(p).replace(/[\\/]+$/, "") || path.resolve(p);
  return platform === "win32" ? r.toLowerCase() : r;
};

/** The plugin root the host announced that holds `cwd`, or null. */
export function pluginRootOf(cwd, { env = process.env, platform = process.platform } = {}) {
  if (!cwd) return null;
  const c = norm(cwd, platform);
  for (const name of PLUGIN_ROOT_VARS) {
    // A copied env is case-sensitive; Windows names aren't.
    const key = env[name] !== undefined || platform !== "win32" ? name : Object.keys(env).find((k) => k.toUpperCase() === name);
    const v = key === undefined ? undefined : env[key];
    if (!v || !path.isAbsolute(v) || v.includes("${")) continue;
    const r = norm(v, platform);
    if (c === r || c.startsWith(r + path.sep)) return name;
  }
  return null;
}

/** May the working folder bind this host's server? */
export function cwdMayBind(host, cwd, opts = {}) {
  if (CWD_NEVER.includes(host)) return false;
  return pluginRootOf(cwd, opts) === null;
}

/** A value the host left unexpanded, e.g. "${workspaceFolder}" with no folder open. */
export const unexpandedVar = (value) => (typeof value === "string" && /\$\{[^}]*\}/.test(value) ? value.match(/\$\{[^}]*\}/)[0] : null);

const HOW = {
  vscode: "open a folder, or pass --project ${workspaceFolder} in mcp.json",
  cursor: "open a folder (the server's --project is ${workspaceFolder})",
  kiro: "pass --project <absolute project path> in the workspace's .kiro/settings/mcp.json",
  "agent-plugins": `this host gives plugins no project folder; install with npx ${PRODUCT.package} install, or pass --project`,
};

/** The unbound reply: the reason, plus how to bind on this host. */
export function unboundText(host) {
  const how = HOW[host] ?? "open a project folder, or pass --project";
  return `This memory server isn't bound to a project (the host didn't say which folder is open), so it shows nothing. To bind it: ${how}.`;
}
