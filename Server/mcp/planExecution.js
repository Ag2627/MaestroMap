import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { connectTravelClient, TravelMcpError } from "./client.js";
import { tools } from "./contracts.js";
import { createTravelServer } from "./server.js";

const endpoint = "https://maestromap-mcp.invalid/mcp";
const revision = "2026-07-28";
const maxBody = 16 * 1024;
const maxConcurrent = 3;
const maxToolCalls = Object.keys(tools).length;
const methods = new Set(["server/discover", "tools/list", "tools/call", "notifications/cancelled"]);
const discardSdkDiagnostic = () => {};

export async function openMcpPlan({ ownerId, timeoutMs, services, signal, trace, createServer = createTravelServer }) {
  if (!ownerId) throw new TravelMcpError("mcp_admission_required", "The MCP plan requires an admitted request.");
  const lifetime = new AbortController();
  const runSignal = AbortSignal.any([signal, lifetime.signal]);
  // Modern MCP uses a new server per protocol request. The admitted planning
  // run owns the tool budget across all those server instances.
  const dispatched = new Set();
  const entered = new Set();
  const active = new Set();
  const guarded = Object.fromEntries(Object.entries(tools).map(([name, { agent }]) => [agent, async (input, options) => {
    const providerSignal = AbortSignal.any([runSignal, options.signal]);
    providerSignal.throwIfAborted();
    if (!dispatched.has(name) || entered.has(name) || active.size >= maxConcurrent) {
      return {
        agent, status: "failure", collectedAt: new Date().toISOString(), sources: [],
        reason: { code: "tool_limit", message: "The planning run reached its tool limit." },
      };
    }
    entered.add(name);
    const task = Promise.resolve().then(() => services[agent](input, { signal: providerSignal }));
    active.add(task);
    try {
      return await task;
    } finally {
      active.delete(task);
    }
  }]));
  const handler = createMcpHandler(() => createServer({ services: guarded, timeoutMs }), {
    legacy: "reject", maxRequestBodySize: maxBody,
    logger: { debug: discardSdkDiagnostic, info: discardSdkDiagnostic, warn: discardSdkDiagnostic, error: discardSdkDiagnostic },
  });

  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    reconnectionOptions: { maxRetries: 0 },
    fetch: async (url, init) => {
      runSignal.throwIfAborted();
      if (String(url) !== endpoint || init?.method !== "POST" || typeof init.body !== "string") {
        return new Response(null, { status: 405 });
      }
      if (Buffer.byteLength(init.body) > maxBody) return new Response(null, { status: 413 });
      // Inspect the SDK-built envelope without constructing any protocol messages.
      const message = JSON.parse(init.body);
      if (!methods.has(message?.method)) return new Response(null, { status: 400 });
      if (message.method === "tools/call") {
        const name = message.params?.name;
        if (!Object.hasOwn(tools, name)) return new Response(null, { status: 400 });
        if (dispatched.has(name) || dispatched.size >= maxToolCalls) return new Response(null, { status: 429 });
        dispatched.add(name);
        trace.invokedTools.push(name);
      }
      const requestSignal = init.signal ? AbortSignal.any([runSignal, init.signal]) : runSignal;
      return handler.fetch(new Request(endpoint, { ...init, signal: requestSignal }), { parsedBody: message });
    },
  });

  let client;
  let closePromise;
  function close() {
    closePromise ??= (async () => {
      lifetime.abort();
      try {
        await client?.close();
      } finally {
        try {
          await handler.close();
        } finally {
          await Promise.allSettled(active);
        }
      }
      trace.closed = true;
    })();
    return closePromise;
  }

  try {
    client = await connectTravelClient({ transport, timeoutMs, signal: runSignal });
    trace.protocolVersion = client.protocolVersion;
    if (client.protocolVersion !== revision || client.protocolEra !== "modern") {
      throw new TravelMcpError("mcp_connection_failed", "The private connection requires the modern MCP revision.");
    }
    trace.discoveryStatus = "discovering";
    const catalogue = await client.listTools({ signal: runSignal });
    const available = new Set(catalogue.tools.filter(({ name, inputSchema, outputSchema }) =>
      Object.hasOwn(tools, name) && inputSchema?.type === "object" && outputSchema?.type === "object"
    ).map(({ name }) => name));
    trace.discoveredTools = Object.keys(tools).filter((name) => available.has(name));
    trace.discoveryStatus = available.size === maxToolCalls ? "ready" : "partial";
    const attempted = new Set();
    return {
      async execute(name, input) {
        if (!available.has(name)) throw new TravelMcpError("mcp_tool_missing", "A required travel tool was not discovered.");
        if (attempted.has(name)) throw new TravelMcpError("tool_limit", "This travel tool already ran for this plan.");
        attempted.add(name);
        const { result } = await client.callTool(name, input, { signal: runSignal });
        return result;
      },
      close,
    };
  } catch {
    const code = trace.discoveryStatus === "discovering" ? "mcp_discovery_failed" : "mcp_connection_failed";
    trace.discoveryStatus = "failure";
    trace.discoveryCode = code;
    await close().catch(() => {});
    throw new TravelMcpError(code, "The private MCP planner could not discover its travel tools.");
  }
}
