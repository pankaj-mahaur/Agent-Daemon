// Small summarisers shared by the flows F0 spike scenarios.
export const sysText = (body) => (typeof body?.system === "string" ? body.system : (body?.system ?? []).map((b) => b.text ?? "").join("\n"));
export const toolNames = (body) => (body?.tools ?? []).map((t) => t.name ?? t.type);

export function reqLines(ctx, { all = false } = {}) {
  return ctx.requests
    .filter((r) => all || r.reply.rule)
    .map((r) => {
      const b = r.body ?? {};
      const results = (b.messages?.at(-1)?.content ?? []).filter?.((c) => c.type === "tool_result") ?? [];
      const res = results.map((c) => `${c.is_error ? "ERR " : ""}${JSON.stringify(c.content).slice(0, 140)}`).join(" | ");
      return `req rule=${r.reply.rule} step=${r.reply.step} model=${b.model} effort=${JSON.stringify(b.output_config ?? b.thinking ?? null)} tools=${toolNames(b).length} sys=${sysText(b).length}${r.reply.missing?.length ? " MISSING=" + r.reply.missing : ""}${res ? " result=" + res : ""}`;
    });
}

export function hookLines(ctx, labels) {
  return ctx.hooks
    .filter((h) => !labels || labels.includes(h.label))
    .map((h) => {
      const p = h.payload ?? {};
      const extra = p.tool_name ? ` tool=${p.tool_name} ${JSON.stringify(p.tool_input ?? {}).slice(0, 100)}` : p.prompt != null ? ` prompt=${JSON.stringify(p.prompt).slice(0, 100)}` : "";
      return `hook ${h.label} agent_id=${p.agent_id ?? "-"} agent_type=${p.agent_type ?? "-"} cwd=${p.cwd ?? "-"} perm=${p.permission_mode ?? "-"}${extra}`;
    });
}

export const hasToolUse = (r) => (r.reply.blocks ?? []).some((b) => b.type === "tool_use");
