// The user's-own-terminal gate for flows' write verbs (F1s), shared by the host verbs (setup,
// uninstall, allow --write): refused from the agent's shell (the AD_TOOL_SHELL marker, or no
// terminal), refused while the plugin and memory differ in version, then the review token that
// proves a person at a terminal. → null when allowed, else the one line to print.

import { PRODUCT } from "../product.mjs";

export async function userGate(o, { out, env, isTTY, root, home }) {
  if (env.AD_TOOL_SHELL === "1" || !isTTY()) return "flows changes are made by the user, in their own terminal. Nothing changed.";
  const { versionsGate } = await import("./cli.mjs");
  const v = versionsGate({ root, home, env });
  if (v) return `the flows plugin (${v.plugin}) and ${PRODUCT.package} (${v.memory}) differ in version: run \`${v.fix}\` first. Nothing changed.`;
  const rs = await import("../memory/review-service.mjs");
  const isToken = o.isToken ?? rs.isReviewToken;
  const askLine = o.ask ?? (async (q) => {
    const rl = (await import("node:readline")).createInterface({ input: process.stdin, output: process.stdout });
    return new Promise((r) => rl.question(q, (a) => (rl.close(), r(a))));
  });
  const t = await (o.token ?? (() => rs.reviewToken({ ask: askLine, out, env, isTTY, ...(o.ancestry ? { ancestry: o.ancestry } : {}), ...(o.dialog ? { dialog: o.dialog } : {}) })))();
  if (!t?.token || !isToken(t.token)) return `nothing changed: this needs your own terminal (${t?.refused ?? "not your own terminal"}).`;
  return null;
}
