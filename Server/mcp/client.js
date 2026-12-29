import { Client, ProtocolError, SdkErrorCode } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { fileURLToPath } from "node:url";
import { tools, validateToolResult } from "./contracts.js";
import { PROVIDER_ENV_KEYS } from "./config.js";

const stdioEntry = fileURLToPath(new URL("./stdio.js", import.meta.url));

export class TravelMcpError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "TravelMcpError";
    this.code = code;
  }
}

export function createTravelStdioTransport({ live = false, environment = process.env } = {}) {
  const env = live ? Object.fromEntries(PROVIDER_ENV_KEYS
    .filter((key) => typeof environment[key] === "string").map((key) => [key, environment[key]])) : {};
  return new StdioClientTransport({
    command: process.execPath, args: [stdioEntry, live ? "--live" : "--fixtures"],
    env, stderr: "ignore", maxBufferSize: 1024 * 1024,
  });
}

function boundedTimeout(value) {
  if (!Number.isInteger(value) || value < 1 || value > 35_000) {
    throw new RangeError("MCP request timeout must be between 1 and 35000 milliseconds.");
  }
  return value;
}

export async function connectTravelClient({
  transport = createTravelStdioTransport(), timeoutMs = 10_000, signal,
} = {}) {
  boundedTimeout(timeoutMs);
  const client = new Client({ name: "maestromap-local-client", version: "1.0.0" }, {
    versionNegotiation: { mode: "auto" },
  });
  let closed = false;
  client.onclose = () => { closed = true; };

  async function request(send, { timeout = timeoutMs, signal: caller } = {}) {
    const deadline = AbortSignal.timeout(boundedTimeout(timeout));
    const requestSignal = caller ? AbortSignal.any([caller, deadline]) : deadline;
    try {
      requestSignal.throwIfAborted();
      if (closed) throw new TravelMcpError("connection_closed", "The MCP connection is closed.");
      return await send({ timeout, signal: requestSignal });
    } catch (error) {
      if (caller?.aborted) throw new TravelMcpError("cancelled", "The MCP request was cancelled.");
      if (deadline.aborted || error?.code === SdkErrorCode.RequestTimeout) {
        throw new TravelMcpError("timeout", "The MCP request exceeded its deadline.");
      }
      if (error instanceof TravelMcpError) throw error;
      if (closed || error?.code === SdkErrorCode.ConnectionClosed) {
        throw new TravelMcpError("connection_closed", "The MCP connection is closed.");
      }
      if (error?.code === SdkErrorCode.InvalidResult) {
        throw new TravelMcpError("invalid_result", "The MCP server returned an invalid result.");
      }
      if (error instanceof ProtocolError) throw new TravelMcpError("protocol_error", "The MCP server rejected the protocol request.");
      throw new TravelMcpError("connection_error", "The MCP connection could not complete the request.");
    }
  }

  try {
    await request((options) => client.connect(transport, options), { signal });
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }

  return {
    get protocolVersion() { return client.getNegotiatedProtocolVersion(); },
    get protocolEra() { return client.getProtocolEra(); },
    get capabilities() { return client.getServerCapabilities(); },
    listTools: (options) => request((settings) => client.listTools(undefined, settings), options),
    async callTool(name, args, options) {
      const result = await request((settings) => client.callTool({ name, arguments: args }, settings), options);
      if (result.isError && result.structuredContent === undefined) {
        throw new TravelMcpError("tool_error", "The MCP tool rejected the request.");
      }
      try {
        const typed = validateToolResult(Object.hasOwn(tools, name) ? tools[name].agent : undefined, result.structuredContent);
        const failed = typed.status === "failure" || typed.status === "skipped";
        if (Boolean(result.isError) !== failed) throw new TypeError("Inconsistent MCP tool error status.");
        return { isError: failed, result: typed };
      } catch {
        throw new TravelMcpError("invalid_result", "The MCP server returned an invalid travel result.");
      }
    },
    async close() {
      if (!closed) {
        closed = true;
        await client.close();
      }
    },
  };
}
