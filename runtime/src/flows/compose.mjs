// Block composition for the flows layer: `{{> name}}` on a line of its own includes a shared
// part (flows/parts/<name>.md), and `{{name}}` is a variable. Pure; an unknown include or
// variable, a cycle or a depth over 4 throws, so a typo never ships as literal braces.

const INCLUDE = /^\{\{>\s*([a-z][a-z0-9-]*)\s*\}\}$/;
const VAR = /\{\{\s*([a-z][a-z0-9:-]*)\s*\}\}/g;

/**
 * @param {string} text
 * @param {{parts: Record<string,string>, vars: Record<string,string>}} env
 */
export function compose(text, env, stack = []) {
  if (stack.length > 4) throw new Error(`include depth over 4: ${stack.join(" > ")}`);
  const lines = String(text).split("\n");
  const out = [];
  for (const line of lines) {
    const m = INCLUDE.exec(line.trim());
    if (!m) {
      out.push(line);
      continue;
    }
    const name = m[1];
    if (stack.includes(name)) throw new Error(`include cycle: ${[...stack, name].join(" > ")}`);
    if (!(name in env.parts)) throw new Error(`unknown include {{> ${name}}}`);
    out.push(compose(env.parts[name].replace(/\n+$/, ""), env, [...stack, name]));
  }
  const joined = out.join("\n");
  if (stack.length) return joined;
  return joined.replace(VAR, (whole, name) => {
    if (!(name in env.vars)) throw new Error(`unknown variable ${whole}`);
    return env.vars[name];
  });
}
