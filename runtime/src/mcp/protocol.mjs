// The MCP protocol layer of ad's memory server (P5.1), pure: no I/O.
//
// Two eras, both answered by one process:
//   legacy (2024-11-05 … 2025-11-25): the client sends initialize first; this
//     process then answers with the legacy result shapes;
//   2026-07-28: no initialize; every request carries _meta with
//     io.modelcontextprotocol/protocolVersion and clientCapabilities; results
//     carry resultType (and list results ttlMs/cacheScope). The engine (0.163) opens
//     with server/discover in that mode (spike S-MCP); its client (rmcp 3.5.1)
//     rejects a discover result without ttlMs and cacheScope.
//
//   negotiateLegacy(v) → the version to answer initialize with
//   createSession() → {legacyVersion, cancelled, inFlight}
//   handle(session, msg, {listTools, callTool, serverInfo, instructions}) → response | null
//     msg {parseError: true} stands for a line that wasn't JSON.
//     callTool(name, args, extras) → text or {text, structuredContent}; a throw becomes isError content.
//     send(msg) (optional) writes a server-to-client message (progress, elicitation).

export const MODERN = ["2026-07-28"];
export const LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_CAPS = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER = "io.modelcontextprotocol/serverInfo";
const TTL_MS = 3600000;

export const NO_ERA_TEXT = "Send initialize (MCP 2025-11-25 or earlier) or include _meta (2026-07-28).";

/** The legacy version to answer with: the client's when it is one we speak, else the newest legacy one. */
export function negotiateLegacy(requested) {
  return LEGACY.includes(requested) ? requested : LEGACY[0];
}

export function createSession() {
  return { legacyVersion: null, clientInfo: null, clientCaps: {}, cancelled: new Set(), inFlight: new Map(), outbound: new Map(), nextOutId: 1 };
}

// H4 (Phase D): protocol breadth, each part behind negotiation with a fallback.
//   structuredContent (H4a): sent, always next to the text content, only to clients on
//     2025-06-18 or later (both eras) whose host is verified to still show the text
//     (STRUCTURED_HOSTS). One real host shows structuredContent in place of the text, so
//     every unverified host gets the text alone.
//   resources (H4a): read-only, listed only when a pack serves some; tools stay the path.
//   elicitation (H4d, C-ELICIT): server-to-client elicitation/create, legacy era only,
//     only for Claude Code with the form capability. Elsewhere elicit() answers null
//     and the caller keeps its review path. The answer comes from the host, never from
//     tool arguments, so the model cannot answer it.
//   progress (H4e): notifications/progress when the request carries a progressToken;
//     Tasks are not offered, so every call has a synchronous result.
//   completions (H4b) and subscriptions (H4c): parked (spike: no host uses them).
const STRUCTURED_SINCE = "2025-06-18";
const ELICIT_HOSTS = ["claude-code"];
// Hosts verified to show the text next to structuredContent. None yet: add a host only
// after a real-host check (a real-engine test caught one host showing structuredContent alone).
export const STRUCTURED_HOSTS = Object.freeze([]);

/** The per-host profile of what this server will use with a client. */
export function hostProfile({ era, version, clientInfo, capabilities, structuredHosts = STRUCTURED_HOSTS } = {}) {
  const host = typeof clientInfo?.name === "string" ? clientInfo.name : "unknown";
  const elicitCap = capabilities?.elicitation;
  const form = !!elicitCap && typeof elicitCap === "object" && (Object.keys(elicitCap).length === 0 || "form" in elicitCap);
  return {
    host,
    structuredContent: structuredHosts.includes(host) && (era === "modern" || (typeof version === "string" && version >= STRUCTURED_SINCE)),
    elicitation: era === "legacy" && form && ELICIT_HOSTS.includes(host),
    progress: true,
    tasks: false,
    completions: false,
    subscriptions: false,
  };
}

/** A response from the client to one of our requests: resolve it. */
function takeResponse(session, msg) {
  const waiter = session.outbound.get(msg.id);
  if (!waiter) return;
  session.outbound.delete(msg.id);
  if (msg.error) waiter.resolve(null);
  else waiter.resolve(msg.result ?? null);
}

const ELICIT_TIMEOUT_MS = 600000;

function extrasFor(session, reqId, params, profile, send) {
  const token = params?._meta?.progressToken;
  const progress = (value, total, message) => {
    if (!send || (typeof token !== "string" && typeof token !== "number")) return;
    send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: value, ...(total === undefined ? {} : { total }), ...(message ? { message } : {}) } });
  };
  const elicit = async ({ message, requestedSchema }) => {
    if (!send || !profile.elicitation) return null;
    const id = `ad-elicit-${session.nextOutId++}`;
    const reply = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        session.outbound.delete(id);
        resolve(null);
      }, ELICIT_TIMEOUT_MS);
      timer.unref?.();
      session.outbound.set(id, { resolve: (v) => (clearTimeout(timer), resolve(v)), requestId: reqId });
      // mode exists from 2025-11-25; older sessions get the plain form request.
      const withMode = (session.legacyVersion ?? "") >= "2025-11-25";
      send({ jsonrpc: "2.0", id, method: "elicitation/create", params: { ...(withMode ? { mode: "form" } : {}), message, requestedSchema } });
    });
    if (reply?.requestCancelled) return { action: "cancel", requestCancelled: true };
    const action = reply?.action;
    if (action !== "accept" && action !== "decline" && action !== "cancel") return { action: "cancel" };
    return action === "accept" ? { action, content: reply.content && typeof reply.content === "object" ? reply.content : {} } : { action };
  };
  // elicit is there only when the host profile allows it: callers test for it, so the
  // fallback path adds no await.
  return { progress, ...(send && profile.elicitation ? { elicit } : {}), host: profile.host };
}

const ok = (id, result) => ({ jsonrpc: "2.0", id, result });
const fail = (id, code, message, data) => ({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } });

async function runTool(session, id, params, { listTools, callTool, send }, profile) {
  const name = params?.name;
  if (typeof name !== "string" || !listTools().some((t) => t.name === name)) return { error: [-32602, `Unknown tool: ${name}`] };
  session.inFlight.set(id, true);
  try {
    const out = await callTool(name, params?.arguments && typeof params.arguments === "object" ? params.arguments : {}, extrasFor(session, id, params, profile, send));
    // A pack answers text, or {text, structuredContent}: the text is always sent.
    if (out && typeof out === "object" && "text" in out) {
      const sc = out.structuredContent;
      const withSc = profile.structuredContent && sc && typeof sc === "object" && !Array.isArray(sc);
      return { result: { content: [{ type: "text", text: String(out.text) }], ...(withSc ? { structuredContent: sc } : {}) } };
    }
    return { result: { content: [{ type: "text", text: String(out) }] } };
  } catch (err) {
    // A tool's failure is the tool's answer (MCP: isError), never a protocol error.
    return { result: { content: [{ type: "text", text: String(err?.message ?? err) }], isError: true } };
  } finally {
    session.inFlight.delete(id);
  }
}

const hasResources = (ctx) => typeof ctx.listResources === "function" && ctx.listResources().length > 0;
// Read-only resources: no subscribe, no listChanged (H4c parked).
const resourceCaps = (ctx) => (hasResources(ctx) ? { resources: {} } : {});

async function readResource(ctx, params) {
  const uri = params?.uri;
  const entry = typeof uri === "string" ? ctx.listResources().find((r) => r.uri === uri) : undefined;
  if (!entry) return { error: [-32002, `Resource not found: ${uri}`] };
  try {
    const text = await ctx.readResource(uri);
    return { result: { contents: [{ uri, mimeType: entry.mimeType ?? "text/plain", text: String(text) }] } };
  } catch (err) {
    return { error: [-32603, String(err?.message ?? err)] };
  }
}

export async function handle(session, msg, ctx) {
  const { listTools, serverInfo, instructions } = ctx;
  if (msg?.parseError) return fail(null, -32700, "Parse error");
  if (Array.isArray(msg)) return fail(null, -32600, "Invalid request: batches aren't supported");
  const id = msg && typeof msg === "object" && "id" in msg ? msg.id : undefined;
  if (msg && typeof msg === "object" && msg.jsonrpc === "2.0" && msg.method === undefined && id !== undefined && ("result" in msg || "error" in msg)) {
    takeResponse(session, msg);
    return null;
  }
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(id ?? null, -32600, "Invalid request");
  const { method, params } = msg;

  // Notifications: never answered.
  if (id === undefined) {
    // Only a request still running can be cancelled: a late cancel for a finished id
    // must not swallow the reply to a later request that reuses that id.
    if (method === "notifications/cancelled" && params && session.inFlight.has(params.requestId)) {
      session.cancelled.add(params.requestId);
      // Withdraw any question that call has open in the host; the tool sees requestCancelled.
      for (const [outId, w] of session.outbound) {
        if (w.requestId !== params.requestId) continue;
        session.outbound.delete(outId);
        ctx.send?.({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: outId, reason: "request cancelled" } });
        w.resolve({ requestCancelled: true });
      }
    }
    return null;
  }
  const answer = async (fn) => {
    const r = await fn();
    // A request the client cancelled meanwhile gets no reply at all.
    if (session.cancelled.delete(id)) return null;
    return r;
  };

  if (method === "initialize") {
    session.legacyVersion = negotiateLegacy(params?.protocolVersion);
    session.clientInfo = params?.clientInfo && typeof params.clientInfo === "object" ? params.clientInfo : null;
    session.clientCaps = params?.capabilities && typeof params.capabilities === "object" ? params.capabilities : {};
    return ok(id, { protocolVersion: session.legacyVersion, capabilities: { tools: { listChanged: false }, ...resourceCaps(ctx) }, serverInfo, instructions });
  }

  const meta = params?._meta;
  if (meta && typeof meta === "object" && META_VERSION in meta) {
    const requested = meta[META_VERSION];
    if (!MODERN.includes(requested)) return fail(id, -32022, "Unsupported protocol version. Clients on 2025-11-25 or earlier: send initialize.", { supported: [...MODERN], requested });
    if (!meta[META_CAPS] || typeof meta[META_CAPS] !== "object") return fail(id, -32602, `Missing _meta["${META_CAPS}"]`);
    const stamp = { _meta: { [META_SERVER]: serverInfo } };
    switch (method) {
      case "server/discover":
        return ok(id, { resultType: "complete", supportedVersions: [...MODERN], capabilities: { tools: {}, ...resourceCaps(ctx) }, instructions, ttlMs: TTL_MS, cacheScope: "private", ...stamp });
      case "tools/list":
        return ok(id, { resultType: "complete", tools: listTools(), ttlMs: TTL_MS, cacheScope: "private", ...stamp });
      case "tools/call":
        return answer(async () => {
          const profile = hostProfile({ era: "modern", version: requested, clientInfo: meta["io.modelcontextprotocol/clientInfo"], capabilities: meta[META_CAPS], ...(ctx.structuredHosts ? { structuredHosts: ctx.structuredHosts } : {}) });
          const r = await runTool(session, id, params, ctx, profile);
          return r.error ? fail(id, ...r.error) : ok(id, { resultType: "complete", ...r.result, ...stamp });
        });
      case "resources/list":
        if (!hasResources(ctx)) return fail(id, -32601, `Method not found: ${method}`);
        return ok(id, { resultType: "complete", resources: ctx.listResources(), ttlMs: TTL_MS, cacheScope: "private", ...stamp });
      case "resources/read": {
        if (!hasResources(ctx)) return fail(id, -32601, `Method not found: ${method}`);
        const r = await readResource(ctx, params);
        return r.error ? fail(id, ...r.error) : ok(id, { resultType: "complete", ...r.result, ...stamp });
      }
      default:
        return fail(id, -32601, `Method not found: ${method}`);
    }
  }

  if (method === "ping") return ok(id, {});
  if (!session.legacyVersion) return fail(id, -32602, NO_ERA_TEXT);
  switch (method) {
    case "tools/list":
      return ok(id, { tools: listTools() });
    case "tools/call":
      return answer(async () => {
        const profile = hostProfile({ era: "legacy", version: session.legacyVersion, clientInfo: session.clientInfo, capabilities: session.clientCaps, ...(ctx.structuredHosts ? { structuredHosts: ctx.structuredHosts } : {}) });
        const r = await runTool(session, id, params, ctx, profile);
        return r.error ? fail(id, ...r.error) : ok(id, r.result);
      });
    case "resources/list":
      if (!hasResources(ctx)) return fail(id, -32601, `Method not found: ${method}`);
      return ok(id, { resources: ctx.listResources() });
    case "resources/read": {
      if (!hasResources(ctx)) return fail(id, -32601, `Method not found: ${method}`);
      const r = await readResource(ctx, params);
      return r.error ? fail(id, ...r.error) : ok(id, r.result);
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}
