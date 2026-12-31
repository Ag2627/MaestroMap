import { getItinerary, itineraryInputForTrip, selectedBudgetCandidate } from "../agents/ItineraryPlanner.js";
import { discoverActivityCandidates } from "./activityCandidates.js";
import { budgetInputForTrip, getBudget } from "../agents/Budget.js";
import { getWeather } from "../agents/Weather.js";
import { getEvents, ticketmasterKey } from "../agents/Events.js";
import { getMaps } from "../agents/MapAgent.js";
import { readEnv, readTripPlannerExecution } from "../config/env.js";
import { createTripContext, incorporateAgentResult } from "../domain/trip/context.js";
import { readProviders, routingModes } from "../config/providers.js";
import { skippedMaps } from "../domain/trip/providerResults.js";
import { validateAgentResult } from "../domain/trip/results.js";
import { agentFailure, providerDeadline } from "../utils/providerHttp.js";
import { geocodingSignal, resolveLocation } from "./location.js";

const errorMessages = {
  mcp_connection_failed: "The private MCP planner could not connect.",
  mcp_discovery_failed: "The private MCP planner could not discover its tools.",
  mcp_tool_missing: "A required travel tool was not discovered.",
  mcp_admission_required: "MCP planning requires an admitted request.",
  mcp_tool_failed: "The private MCP tool could not complete the request.",
  invalid_service_result: "The travel service returned an unusable result.",
  provider_failure: "Travel provider unavailable.",
  provider_quota_exhausted: "The provider is temporarily at its shared request limit.",
  provider_quota_unavailable: "Provider usage protection is temporarily unavailable.",
  provider_timeout: "Travel provider timed out.",
  tool_limit: "The planning run reached its tool limit.",
};

const safeTraceCodes = new Set([
  ...Object.keys(errorMessages), "configuration_missing", "weather_access_denied", "weather_product_unsupported",
  "location_not_found", "location_ambiguous", "location_conflict", "incomplete_weather", "climate_estimate_only",
  "no_weather_for_dates", "outside_forecast_horizon", "location_invalid", "provider_disabled", "no_routes", "incomplete_routes", "transport_mode_unavailable", "origin_required",
  "no_events", "incomplete_events", "incomplete_budget", "incomplete_itinerary",
]);

function failed(agent, code) {
  return {
    agent, status: "failure", collectedAt: new Date().toISOString(), sources: [],
    reason: { code, message: errorMessages[code] },
  };
}

function errorCode(error, signal, mode) {
  if (signal.aborted || error?.code === "timeout") return "provider_timeout";
  if (Object.hasOwn(errorMessages, error?.code)) return error.code;
  if (error?.code === "invalid_result") return "invalid_service_result";
  return mode === "mcp" ? "mcp_tool_failed" : "provider_failure";
}

function distinctCoordinates(a, b) {
  return a && b && (a.latitude !== b.latitude || a.longitude !== b.longitude);
}

function locationConflict(result) {
  return {
    agent: result.agent, status: "failure", collectedAt: result.collectedAt, sources: result.sources,
    reason: { code: "location_conflict", message: "The service returned results for a different destination." },
  };
}

const openPrivateMcp = async (options) => (await import("../mcp/planExecution.js")).openMcpPlan(options);

export async function planTripContext(validatedInput, {
  resolve = resolveLocation, weather = getWeather, events = getEvents, maps = getMaps, budgetAgent = getBudget,
  itineraryAgent = getItinerary, discoverCandidates = discoverActivityCandidates,
  signal: callerSignal, ownerId, routingDestination, originResolution, openMcp = openPrivateMcp,
} = {}) {
  const mode = readTripPlannerExecution();
  const context = createTripContext(validatedInput);
  const { destination, origin, startDate, endDate, transportModes, timeZone } = context.request;
  const routingProvider = readProviders().routing;
  const availableModes = routingModes(routingProvider);
  const transportMode = transportModes.find((mode) => availableModes.includes(mode));
  if (transportMode && transportMode !== transportModes[0]) {
    context.limitations.push("The first transport preference is unavailable. Showing an explicitly requested alternative.");
  }
  if (transportModes.length > 1) context.limitations.push("Routing queries at most one supported preferred mode in request order.");
  if (routingProvider === "google" && origin && transportMode && !(routingDestination ?? destination).coordinates) {
    context.limitations.push("Maps resolves the supplied address independently. The route endpoint may differ from the shared weather and event location.");
  }

  const budget = providerDeadline();
  const deadline = AbortSignal.timeout(budget);
  const signal = callerSignal ? AbortSignal.any([deadline, callerSignal]) : deadline;
  const trace = {
    runId: context.runId, mode, protocolVersion: null,
    discoveryStatus: mode === "mcp" ? "pending" : "not_applicable",
    discoveredTools: [], invokedTools: [], calls: [],
  };
  const input = { destination, startDate, endDate, timeZone };
  const specs = [
    { agent: "weather", tool: "get_weather", input, needsLocation: true },
    { agent: "events", tool: "get_events", input, needsLocation: Boolean(ticketmasterKey()) || readProviders().zeroCost },
    { agent: "maps", tool: "get_routes", input: { origin, destination: routingDestination ?? destination, transportMode }, skip: !origin || !transportMode },
  ];
  let mapsForBudget;
  const budgetService = (args, options) => budgetAgent(args, { ...options, mapsResult: mapsForBudget });
  let itineraryEvidence;
  const itineraryService = (args, options) => itineraryAgent(args, { ...options, ...itineraryEvidence });
  const routeService = (args, options) => maps(args, routingProvider === "openrouteservice"
    ? { ...options, resolution, originResolution, resolve } : options);
  const services = { weather, events, maps: routeService, budget: budgetService, itinerary: itineraryService };
  let resolution;
  let executor;
  let setupError;

  if (mode === "mcp") {
    try {
      executor = await openMcp({
        ownerId, timeoutMs: budget, signal, trace,
        services: {
          weather: (args, options) => weather(args, { ...options, resolution }),
          events: (args, options) => events(args, { ...options, resolution, originalCoordinates: destination.coordinates ?? null }),
          maps: routeService, budget: budgetService, itinerary: itineraryService,
        },
      });
    } catch (error) {
      setupError = Object.hasOwn(errorMessages, error?.code) ? error.code : "mcp_connection_failed";
      trace.discoveryStatus = "failure";
      trace.discoveryCode ??= setupError;
    }
  } else {
    executor = { execute: (_tool, args, agent) => services[agent](args, agent === "maps" ? { signal } : { signal, resolution }) };
  }

  if (executor) {
    resolution = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return resolve(destination, { signal: geocodingSignal(signal, budget) });
    }).catch((error) => {
      const failure = agentFailure("Geocoder", error);
      const code = signal.aborted ? "provider_timeout" : failure.code;
      return { status: "failure", sources: [], reason: { code, message: errorMessages[code] ?? failure.error_message } };
    });
  }

  async function attempt(spec, entry) {
    const { agent, tool, input: args, skip } = spec;
    entry.startedAt = new Date().toISOString();
    const started = performance.now();
    try {
      if (skip) return origin ? skippedMaps("transport_mode_unavailable", "No requested transport mode is available in the route planner.")
        : skippedMaps("origin_required", "Origin is required to fetch routes.");
      signal.throwIfAborted();
      if (!executor) return failed(agent, setupError);
      let toolInput = args;
      if (mode === "mcp" && spec.needsLocation) {
        const lookup = await resolution;
        if (lookup.location?.coordinates) {
          toolInput = { ...args, destination: { name: destination.name, coordinates: lookup.location.coordinates } };
        }
      }
      signal.throwIfAborted();
      const result = await executor.execute(tool, toolInput, agent);
      try {
        if (result?.agent !== agent) return failed(agent, "invalid_service_result");
        return validateAgentResult(result);
      } catch {
        return failed(agent, "invalid_service_result");
      }
    } catch (error) {
      return failed(agent, errorCode(error, signal, mode));
    } finally {
      entry.completedAt = new Date().toISOString();
      entry.durationMs = Math.round(performance.now() - started);
    }
  }

  trace.calls = specs.map(({ tool }) => ({ tool }));
  try {
    const [lookup, weatherResult, eventResult, mapsResult] = await Promise.all([
      resolution ?? { status: "skipped", reason: { code: setupError, message: errorMessages[setupError] } },
      ...specs.map((spec, index) => attempt(spec, trace.calls[index])),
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
    const results = [weatherChecked, eventsChecked, mapsResult];
    function record(result, entry) {
      entry.status = result.status;
      entry.mcpInvoked = trace.invokedTools.includes(entry.tool);
      if (result.reason) entry.code = safeTraceCodes.has(result.reason.code) ? result.reason.code : "provider_failure";
    }
    results.forEach((result, index) => record(result, trace.calls[index]));
    const hasData = results.some(({ status }) => status === "success" || status === "partial");
    const hasEmpty = results.some(({ status }) => status === "empty");
    trace.dataAvailability = hasData ? "available" : hasEmpty ? "empty" : "unavailable";
    let completed = results.reduce(incorporateAgentResult, context);
    if (context.request.budgetOptions || context.request.totalBudget) {
      mapsForBudget = completed.results.maps;
      const spec = { agent: "budget", tool: "optimise_budget", input: budgetInputForTrip(context.request) };
      const entry = { tool: spec.tool };
      trace.calls.push(entry);
      const result = await attempt(spec, entry);
      record(result, entry);
      completed = incorporateAgentResult(completed, result);
    }
    if (lookup.status === "resolved") completed.locations.destination = lookup.location;
    if (lookup.warnings?.length) completed.warnings.push(...lookup.warnings);
    if (context.request.itineraryOptions) {
      const options = context.request.itineraryOptions;
      let evidence = { candidates: [], warnings: [] };
      if (executor && !signal.aborted && options.discoverPlaces) {
        if (readEnv("ITINERARY_PLACES_DISCOVERY") === "enabled") {
          try {
            evidence = await discoverCandidates({
              coordinates: completed.locations.destination?.coordinates, supplied: options.candidates,
              lodgingCovered: Boolean(selectedBudgetCandidate(completed.results.budget)?.accommodationId),
            }, { signal });
          } catch {
            evidence.warnings.push("Places discovery was unavailable.");
          }
        } else {
          evidence.warnings.push("Places discovery is disabled by server policy.");
        }
      }
      itineraryEvidence = {
        results: completed.results, candidates: evidence.candidates, discoveryWarnings: evidence.warnings,
        resolvedDestination: completed.locations.destination, needsJourney: Boolean(origin),
        aiEnabled: readEnv("ITINERARY_AI_MODE") === "assisted",
      };
      const spec = { agent: "itinerary", tool: "generate_itinerary", input: itineraryInputForTrip(context.request) };
      const entry = { tool: spec.tool };
      trace.calls.push(entry);
      const result = await attempt(spec, entry);
      record(result, entry);
      completed = incorporateAgentResult(completed, result);
    }
    return {
      ...completed,
      locationResolution: { destination: lookup.status, ...(lookup.reason && { reason: lookup.reason }) },
      execution: trace, completedAt: new Date().toISOString(),
    };
  } finally {
    if (executor?.close) {
      try {
        await executor.close();
      } catch {
        trace.cleanupCode = "mcp_cleanup_failed";
      }
    }
  }
}
