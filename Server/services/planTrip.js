import { getWeather } from "../agents/Weather.js";
import { getEvents } from "../agents/Events.js";
import { getMaps } from "../agents/MapAgent.js";
import { createTripContext, incorporateAgentResult } from "../domain/trip/context.js";
import { mapsModes } from "../domain/trip/primitives.js";
import { skippedMaps } from "../domain/trip/providerResults.js";
import { agentFailure, providerDeadline } from "../utils/providerHttp.js";
import { geocodingSignal, resolveLocation } from "./location.js";

function distinctCoordinates(a, b) {
  return a && b && (a.latitude !== b.latitude || a.longitude !== b.longitude);
}

function locationConflict(result) {
  return {
    agent: result.agent, status: "failure", collectedAt: result.collectedAt, sources: result.sources,
    reason: { code: "location_conflict", message: "The service returned results for a different destination." },
  };
}

export async function planTripContext(validatedInput, {
  resolve = resolveLocation, weather = getWeather, events = getEvents, maps = getMaps,
  signal: callerSignal,
} = {}) {
  const context = createTripContext(validatedInput);
  const { destination, origin, startDate, endDate, transportModes, timeZone } = context.request;
  const transportMode = transportModes.find((mode) => mapsModes.includes(mode));
  if (transportModes.length > 1) context.limitations.push("Routing queries at most one supported preferred mode in request order.");
  if (origin && transportMode && !destination.coordinates) {
    context.limitations.push("Maps resolves the supplied address independently. The route endpoint may differ from the shared weather and event location.");
  }

  const budget = providerDeadline();
  const deadline = AbortSignal.timeout(budget);
  const signal = callerSignal ? AbortSignal.any([deadline, callerSignal]) : deadline;
  const resolution = Promise.resolve().then(() => resolve(destination, { signal: geocodingSignal(signal, budget) }))
    .catch((error) => {
      const failure = agentFailure("Geocoder", error);
      return { status: "failure", sources: [], reason: { code: failure.code, message: failure.error_message } };
    });
  const input = { destination, startDate, endDate, timeZone };
  const [lookup, weatherResult, eventResult, mapsResult] = await Promise.all([
    resolution,
    weather(input, { signal, resolution }),
    events(input, { signal, resolution }),
    origin && transportMode
      ? maps({ origin, destination, transportMode }, { signal })
      : origin ? skippedMaps("transport_mode_unavailable", "No requested transport mode is available in the route planner.")
        : skippedMaps("origin_required", "Origin is required to fetch routes."),
  ]);
  const authoritative = lookup.location?.coordinates ?? destination.coordinates;
  const forecastPlace = weatherResult.resolvedDestination?.coordinates;
  const eventPlace = eventResult.resolvedDestination?.coordinates;
  const collidingResults = !authoritative && distinctCoordinates(forecastPlace, eventPlace);
  const weatherChecked = collidingResults || distinctCoordinates(authoritative, forecastPlace) ? locationConflict(weatherResult) : weatherResult;
  const eventsChecked = collidingResults || distinctCoordinates(authoritative, eventPlace) ? locationConflict(eventResult) : eventResult;
  if (weatherChecked !== weatherResult || eventsChecked !== eventResult) {
    context.warnings.push("Results with conflicting destination coordinates were excluded.");
  }
  const completed = [weatherChecked, eventsChecked, mapsResult].reduce(incorporateAgentResult, context);
  if (lookup.status === "resolved") completed.locations.destination = lookup.location;
  if (lookup.warnings?.length) completed.warnings.push(...lookup.warnings);
  return { ...completed, locationResolution: { destination: lookup.status, ...(lookup.reason && { reason: lookup.reason }) },
    completedAt: new Date().toISOString() };
}
