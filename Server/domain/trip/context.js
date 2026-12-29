import { randomUUID } from "node:crypto";
import { inclusiveTripDays } from "./primitives.js";
import { normalizeTripRequest } from "./request.js";
import { agentNames, collectedSource, validateAgentResult } from "./results.js";

export function createTripContext(validatedInput) {
  const { request, inputSources } = normalizeTripRequest(validatedInput);
  const createdAt = new Date().toISOString();
  const source = collectedSource("user", "supplied_coordinates", createdAt);
  const suppliedLocation = (place) => place?.coordinates ? { ...place, source } : null;
  const assumptions = [];
  if (inputSources.currency === "default") assumptions.push("INR is the default reporting currency.");
  if (inputSources.transportModes === "default") assumptions.push("Driving is the default routing mode.");

  return {
    schemaVersion: 1,
    runId: randomUUID(),
    createdAt,
    request,
    inputSources,
    durationDays: inclusiveTripDays(request.startDate, request.endDate),
    locations: { origin: suppliedLocation(request.origin), destination: suppliedLocation(request.destination) },
    results: Object.fromEntries(agentNames.map((agent) => [agent, null])),
    agentStatuses: { weather: "pending", maps: "pending", events: "pending", budget: "not_run", itinerary: "not_run" },
    assumptions,
    limitations: [],
    warnings: [],
  };
}

export function incorporateAgentResult(context, input) {
  const result = validateAgentResult(input);
  const results = { ...context.results, [result.agent]: result };
  const destination = context.locations.destination?.source.provider === "user"
    ? context.locations.destination
    : results.weather?.resolvedDestination ?? results.events?.resolvedDestination ?? null;

  return {
    ...context,
    locations: { ...context.locations, destination },
    results,
    agentStatuses: { ...context.agentStatuses, [result.agent]: result.status },
  };
}
