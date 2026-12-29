import { collectWeather } from "../agents/Weather.js";
import { collectEvents } from "../agents/Events.js";
import { mapAgent } from "../agents/MapAgent.js";
import { createTripContext, incorporateAgentResult } from "../domain/trip/context.js";
import { mapsModes } from "../domain/trip/primitives.js";
import { normalizeEvents, normalizeMaps, normalizeWeather, skippedMaps } from "../domain/trip/providerResults.js";
import { providerDeadline } from "../utils/providerHttp.js";

export async function planTripContext(validatedInput) {
  const context = createTripContext(validatedInput);
  const { destination, origin, startDate, endDate, transportModes, timeZone } = context.request;
  const transportMode = transportModes.find((mode) => mapsModes.includes(mode));

  if (timeZone) context.limitations.push("Existing provider date windows use UTC. The requested time zone is retained as context.");
  if (transportModes.length > 1) context.limitations.push("Routing queries at most one supported preferred mode in request order.");

  const signal = AbortSignal.timeout(providerDeadline());
  const [weather, events, maps] = await Promise.all([
    collectWeather(destination, startDate, endDate, signal)
      .then((result) => normalizeWeather(result, context.durationDays, context.locations.destination)),
    collectEvents(destination, startDate, endDate, signal).then(normalizeEvents),
    origin && transportMode
      ? mapAgent(origin, destination, transportMode, signal).then((result) => normalizeMaps(result, transportMode))
      : null,
  ]);
  const mapsResult = maps
    ?? (origin ? skippedMaps("transport_mode_unavailable", "No requested transport mode is available in the route planner.")
    : skippedMaps("origin_required", "Origin is required to fetch routes."));
  const results = [weather, events, mapsResult];
  return { ...results.reduce(incorporateAgentResult, context), completedAt: new Date().toISOString() };
}
