import { readProviders } from "../../config/providers.js";
import { readEnv } from "../../config/env.js";

export function plannerCapabilities() {
  return {
    aiAssistance: readEnv("ITINERARY_AI_MODE") === "assisted" && Boolean(readEnv("GEMINI_API_KEY")),
    placesDiscovery: readEnv("ITINERARY_PLACES_DISCOVERY") === "enabled" &&
      Boolean(readEnv(readProviders().zeroCost ? "OPENTRIP_API_KEY" : "GOOGLE_MAPS_API_KEY")),
  };
}

function eventLink(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    return url.origin + url.pathname;
  } catch {
    return null;
  }
}

const tools = {
  weather: "get_weather", maps: "get_routes", events: "get_events",
  budget: "optimise_budget", itinerary: "generate_itinerary",
};

export function plannerTravelEvidence({ weather, maps, events }) {
  return {
    weather,
    maps: maps?.data ? { ...maps, data: { alternatives: maps.data.alternatives.slice(0, 12)
      .map(({ geometry, segments, ...route }) => route) } } : maps,
    events: events?.data ? { ...events, data: { events: events.data.events.slice(0, 50)
      .map(({ url, description, ...event }) => event) } } : events,
  };
}

export function createPlannerView(context) {
  const { execution, results } = context;
  const { invokedTools, protocolVersion, mode } = execution;
  const agents = Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name, {
    status: results[name]?.status ?? "not_requested",
    mcpInvoked: mode === "mcp" && invokedTools.includes(tool),
  }]));
  return {
    agents,
    execution: {
      runId: context.runId, mode, protocolVersion,
      mcpInvocations: Object.values(agents).filter(({ mcpInvoked }) => mcpInvoked).length,
    },
    routeGeometry: (results.maps?.data?.alternatives ?? []).slice(0, 12)
      .filter(({ geometry }) => geometry?.value.length <= 32000).slice(0, 4).map(({ id, geometry }) => ({ id, geometry })),
    eventLinks: (results.events?.data?.events ?? []).slice(0, 50).map(({ url }) => eventLink(url)),
  };
}
