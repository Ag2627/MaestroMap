import { McpServer } from "@modelcontextprotocol/server";
import { PROVIDER_CREDENTIALS } from "./config.js";
import { inputContract, outputContract, tools, validateToolResult } from "./contracts.js";

const MAX_CONCURRENT = 4;
const MAX_CALLS_PER_CONNECTION = 100;
const MAX_RESULT_BYTES = 960 * 1024;

const defaultServices = {
  weather: async (input, options) => (await import("../agents/Weather.js")).getWeather(input, options),
  maps: async (input, options) => (await import("../agents/MapAgent.js")).getMaps(input, options),
  itinerary: async (input, options) => (await import("../agents/ItineraryPlanner.js")).getItinerary(input, options),
  budget: async (input, options) => (await import("../agents/Budget.js")).getBudget(input, options),
  events: async (input, options) => (await import("../agents/Events.js")).getEvents(input, { ...options, findLocal: null }),
};

function failure(agent, code, message) {
  return { agent, status: "failure", collectedAt: new Date().toISOString(), sources: [], reason: { code, message } };
}

function toolResult(result) {
  return {
    structuredContent: result,
    content: [{ type: "text", text: JSON.stringify(result) }],
    isError: result.status === "failure" || result.status === "skipped",
  };
}

export function createTravelServer({ services = {}, timeoutMs = 8_000, secretValues = [] } = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    throw new RangeError("Travel tool deadline must be between 1 and 30000 milliseconds.");
  }
  const server = new McpServer({ name: "maestromap-travel", version: "1.0.0" });
  const invoke = { ...defaultServices, ...services };
  const configuredSecrets = [...PROVIDER_CREDENTIALS, "GEMINI_API_KEY", "MONGO_URI", "JWT_SECRET"].map((key) => process.env[key]?.trim());
  const secrets = [...new Set([...secretValues, ...configuredSecrets])]
    .filter((value) => typeof value === "string" && value.length > 0)
    .flatMap((value) => [JSON.stringify(value).slice(1, -1), encodeURIComponent(value.toWellFormed())]);
  let calls = 0;
  let active = 0;

  for (const [name, { agent, description, input }] of Object.entries(tools)) {
    server.registerTool(name, {
      description, inputSchema: inputContract(input), outputSchema: outputContract(agent),
      annotations: { readOnlyHint: true, openWorldHint: true },
    }, async (args, { mcpReq }) => {
      if (active >= MAX_CONCURRENT || calls >= MAX_CALLS_PER_CONNECTION) {
        return toolResult(failure(agent, "tool_limit", "The local tool call limit was reached."));
      }
      active++;
      calls++;
      try {
        const signal = AbortSignal.any([mcpReq.signal, AbortSignal.timeout(timeoutMs)]);
        let output;
        try {
          signal.throwIfAborted();
          output = await invoke[agent](args, { signal });
          signal.throwIfAborted();
        } catch {
          return toolResult(signal.aborted
            ? failure(agent, "provider_timeout", "The travel tool was cancelled or timed out.")
            : failure(agent, "provider_failure", "The travel service could not complete the request."));
        }
        try {
          const result = validateToolResult(agent, output);
          const response = toolResult(result);
          if (Buffer.byteLength(JSON.stringify(response)) > MAX_RESULT_BYTES ||
              secrets.some((secret) => response.content[0].text.includes(secret))) {
            throw new Error("Unsafe travel result.");
          }
          return response;
        } catch {
          return toolResult(failure(agent, "invalid_service_result", "The travel service returned an unusable result."));
        }
      } finally {
        active--;
      }
    });
  }
  return server;
}
