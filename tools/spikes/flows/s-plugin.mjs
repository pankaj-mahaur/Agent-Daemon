// S-PLUGIN: what a flows-shaped plugin adds to every request (typed-only skills,
// two model-invocable skills, roles, workflows), whether `/build` resolves without the
// prefix, and what wins a name clash with a built-in (`/verify`, `/run`) or another plugin.
import { sysText } from "./lib.mjs";

const LONG = "This preset plans, builds and checks a change in its own workspace, then shows the diff for Apply. ".repeat(3);
const typed = (n) => `---\nname: ${n}\ndescription: ${LONG}\ndisable-model-invocation: true\n---\nTYPED-BODY-${n}: you ran the ${n} preset. $ARGUMENTS\n`;
const invocable = (n) => `---\nname: ${n}\ndescription: Use when the user asks what to do next in a flows run; one line. (${n})\n---\nINVOCABLE-BODY-${n}\n`;
const role = (n) => `---\nname: ${n}\ndescription: Only for /flow presets: the ${n} role.\ntools: Read\n---\nRole ${n}.\n`;
const wf = (n) => `export const meta = { name: '${n}-run', description: 'Runs the ${n} preset steps; only for /flow presets.' }\nreturn 1\n`;
const PRESETS = ["build", "iterate", "critique", "parallel", "fix", "project", "apply", "undo", "status"];
const ROLES = ["planner", "implementer", "implementer-skills", "tester", "reviewer", "integrator", "researcher", "critic", "scout"];

function flowPlugin(name = "flow") {
  const f = { ".claude-plugin/plugin.json": { name, version: "0.0.1", description: "flows spike" } };
  for (const p of PRESETS) f[`skills/${p}/SKILL.md`] = typed(p);
  for (const p of ["next", "verify"]) f[`skills/${p}/SKILL.md`] = invocable(p);
  for (const r of ROLES) f[`agents/${r}.md`] = role(r);
  for (const w of ["build", "iterate", "critique", "parallel"]) f[`workflows/${w}-run.js`] = wf(w);
  return f;
}

// Sizes of what every main-thread request carries.
function sizes(ctx) {
  const r = ctx.requests.find((x) => x.reply.rule?.startsWith("MAIN")) ?? ctx.requests[0];
  const b = r.body;
  const first = (b.messages.find((m) => m.role === "user")?.content ?? []);
  const firstText = (Array.isArray(first) ? first : [{ text: first }]).map((c) => c.text ?? "").join("\n");
  const tools = JSON.stringify(b.tools ?? []);
  const descOf = (n) => (b.tools ?? []).find((t) => t.name === n)?.description ?? "";
  const mention = (s, w) => (s.match(new RegExp(w, "g")) ?? []).length;
  return { system: sysText(b).length, tools: tools.length, firstUser: firstText.length, agentDesc: descOf("Agent").length, workflowDesc: descOf("Workflow").length, skillDesc: descOf("Skill").length,
    flowMentions: { system: mention(sysText(b), "flow:"), tools: mention(tools, "flow:"), firstUser: mention(firstText, "flow:") }, firstText, toolsList: b.tools };
}

export const scenarios = {
  "plugin-baseline": { prompt: "MAIN-P go", hookEvents: [], rules: [], check: (ctx) => { const s = sizes(ctx); return [JSON.stringify({ ...s, firstText: undefined, toolsList: undefined })]; } },
  "plugin-flow": { prompt: "MAIN-P go", hookEvents: [], pluginFiles: flowPlugin(), rules: [],
    check: (ctx) => {
      const s = sizes(ctx);
      const lines = s.firstText.split("\n").filter((l) => /flow:|TYPED|INVOCABLE/.test(l)).map((l) => "listing: " + l.slice(0, 200));
      const toolLines = (s.toolsList ?? []).flatMap((t) => (t.description ?? "").split("\n").filter((l) => /flow:/.test(l)).map((l) => `${t.name}: ${l.slice(0, 160)}`));
      return [JSON.stringify({ ...s, firstText: undefined, toolsList: undefined }), ...lines, ...toolLines];
    } },
  // Bare and prefixed typed commands, and clashes with built-ins.
  ...Object.fromEntries(["/build add a test", "/flow:build add a test", "/verify", "/flow:verify", "/run", "/flow:next", "/next"].map((p, i) => [`plugin-cmd-${i}`, {
    prompt: p, hookEvents: ["UserPromptSubmit", "UserPromptExpansion"], pluginFiles: { ...flowPlugin(), "skills/run/SKILL.md": typed("run") }, rules: [],
    check: (ctx) => {
      const r = ctx.requests.find((x) => (x.body.messages ?? []).length) ?? {};
      const all = JSON.stringify(r.body?.messages ?? []);
      const hit = /TYPED-BODY-[\w-]+|INVOCABLE-BODY-[\w-]+/.exec(all)?.[0] ?? null;
      const result = ctx.events.find((e) => e.type === "result");
      const exp = ctx.hooks.filter((h) => h.label === "UserPromptExpansion").map((h) => JSON.stringify({ name: h.payload.command_name ?? h.payload.skill_name, src: h.payload.command_source ?? h.payload.source }));
      return [`prompt ${JSON.stringify(p)} → body=${hit} requests=${ctx.requests.length} result=${JSON.stringify(result?.result ?? "").slice(0, 120)} expansion=${exp.join(" ")}`];
    },
  }])),
};

// Two plugins with the same typed name, and workflow meta keys that might keep a
// workflow out of the model's listing.
const other = { ".claude-plugin/plugin.json": { name: "other", version: "0.0.1", description: "clash" }, "skills/build/SKILL.md": typed("build").replace("TYPED-BODY-build", "OTHER-BODY-build") };
const hidden = {
  ".claude-plugin/plugin.json": { name: "flow", version: "0.0.1", description: "flows spike" },
  "workflows/a-run.js": "export const meta = { name: 'a-run', description: 'WF-A plain' }\nreturn 1\n",
  "workflows/b-run.js": "export const meta = { name: 'b-run', description: 'WF-B dmi', disableModelInvocation: true }\nreturn 1\n",
  "workflows/c-run.js": "export const meta = { name: 'c-run', description: 'WF-C dmi-kebab', 'disable-model-invocation': true }\nreturn 1\n",
  "workflows/d-run.js": "export const meta = { name: 'd-run', description: 'WF-D user-invocable', userInvocable: false }\nreturn 1\n",
};
const listed = (ctx) => {
  const r = ctx.requests[0];
  const s = JSON.stringify(r?.body?.messages ?? []);
  return ["WF-A", "WF-B", "WF-C", "WF-D", "OTHER-BODY", "TYPED-BODY"].map((m) => `${m}: ${s.includes(m) ? "present" : "absent"}`);
};
scenarios["plugin-clash-two"] = { prompt: "/build x", hookEvents: ["UserPromptExpansion"], rules: [], pluginFiles: flowPlugin(), before: (ctx) => {}, args: (ctx) => ["--plugin-dir", ctx.dir + "/other"],
  check: (ctx) => [...listed(ctx), ...ctx.hooks.map((h) => "expansion " + JSON.stringify({ name: h.payload.command_name, src: h.payload.command_source })), "result " + JSON.stringify(ctx.events.find((e) => e.type === "result")?.result ?? "").slice(0, 200)] };
scenarios["plugin-clash-two"].before = async (ctx) => { const { mkdirSync, writeFileSync } = await import("node:fs"); for (const [rel, body] of Object.entries(other)) { const p = `${ctx.dir}/other/${rel}`; mkdirSync(p.replace(/\/[^/]+$/, ""), { recursive: true }); writeFileSync(p, typeof body === "string" ? body : JSON.stringify(body)); } };
scenarios["plugin-wf-hidden"] = { prompt: "MAIN-H go", hookEvents: [], rules: [], pluginFiles: hidden, check: listed };
