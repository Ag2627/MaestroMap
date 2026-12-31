import Joi from "joi";
import { getEvents } from "../agents/Events.js";
import { getMaps } from "../agents/MapAgent.js";
import { getWeather } from "../agents/Weather.js";
import { readEnv, readTripPlannerExecution } from "../config/env.js";
import { intSetting } from "../config/protection.js";
import { comparisonRequestSchema, comparisonTrip, sameDestination } from "../domain/trip/comparison.js";
import { readProviders, routingModes } from "../config/providers.js";
import { ApiError } from "../utils/apiError.js";
import { providerDeadline } from "../utils/providerHttp.js";
import { compareEvidence } from "./comparisonEvidence.js";
import { geocodingSignal, resolveLocation } from "./location.js";
import { planTripContext } from "./planTrip.js";

const maxActive = 3;

function providerGate() {
  let active = 0;
  const pending = [];
  function drain() {
    while (active < maxActive && pending.length) pending.shift()();
  }
  return (operation, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    function abort() {
      const index = pending.indexOf(start);
      if (index < 0) return;
      pending.splice(index, 1);
      reject(signal.reason);
    }
    function start() {
      signal?.removeEventListener("abort", abort);
      active++;
      Promise.resolve().then(() => {
        signal?.throwIfAborted();
        return operation();
      }).then(resolve, reject).finally(() => {
        active--;
        drain();
      });
    }
    pending.push(start);
    signal?.addEventListener("abort", abort, { once: true });
    drain();
  });
}

const unavailableResolution = { status: "failure", sources: [],
  reason: { code: "comparison_location_unavailable", message: "Location resolution was unavailable." } };

export async function compareTrip(input, {
  ownerId, signal: callerSignal, plan = planTripContext, resolve = resolveLocation,
  maps = getMaps, weather = getWeather, events = getEvents,
} = {}) {
  const request = Joi.attempt(input, comparisonRequestSchema, { convert: false });
  const mode = readTripPlannerExecution();
  const budget = intSetting("COMPARISON_TIMEOUT_MS", providerDeadline(), 50, 30000);
  const deadline = AbortSignal.timeout(budget);
  const signal = callerSignal ? AbortSignal.any([deadline, callerSignal]) : deadline;
  const gate = providerGate();
  const cached = new Map();
  const { routing } = readProviders();
  const availableModes = routingModes(routing);
  const useRouting = (routing !== "openrouteservice" || readEnv("ORS_API_KEY")) &&
    request.transportModes.some((mode) => availableModes.includes(mode));
  function lookup(location) {
    const key = JSON.stringify([location.name.toLowerCase(), location.coordinates?.latitude, location.coordinates?.longitude]);
    if (!cached.has(key)) {
      cached.set(key, gate(() => resolve(location, { signal: geocodingSignal(signal, Math.min(budget, providerDeadline())) }), signal).catch(() => unavailableResolution));
    }
    return cached.get(key);
  }

  const [originLookup, ...destinations] = await Promise.all([
    useRouting || request.origin.coordinates ? lookup(request.origin) : null,
    ...request.destinations.map(({ location }) => lookup(location)),
  ]);
  if (destinations.every(({ status }) => status === "resolved")
    && sameDestination(destinations[0].location, destinations[1].location)) {
    throw new ApiError(400, "identical_destinations", "The two destinations resolve to the same location.");
  }

  const origin = originLookup?.status === "resolved"
    ? { name: request.origin.name, coordinates: originLookup.location.coordinates } : request.origin;
  const guarded = (service) => (args, options) => gate(() => service(args, options), options.signal);
  const settled = await Promise.allSettled(request.destinations.map(async (side, index) => {
    const resolved = destinations[index];
    const routingDestination = resolved.status === "resolved"
      ? { name: side.location.name, coordinates: resolved.location.coordinates } : undefined;
    return plan(comparisonTrip(request, side, origin), {
      ownerId, signal, routingDestination, originResolution: originLookup, resolve: async () => resolved,
      weather: guarded(weather), maps: guarded(maps), events: guarded(events),
    });
  }));
  const contexts = settled.map((item) => item.status === "fulfilled" ? item.value : null);
  const comparison = compareEvidence(contexts, request);
  return {
    scope: "dated_destination_comparison",
    shared: {
      origin, originResolution: originLookup?.status ?? "not_needed",
      originSource: originLookup?.location?.source ?? null,
      startDate: request.startDate, endDate: request.endDate, travellerCount: request.travellerCount,
      currency: request.currency, transportModes: request.transportModes, journeyDirection: request.journeyDirection ?? null,
      totalBudget: request.totalBudget ?? null, priority: request.priority, weatherPreference: request.weatherPreference ?? null,
    },
    execution: { mode, timedOut: deadline.aborted, mcpInvocations: contexts.reduce((sum, c) => sum + (c?.execution?.invokedTools.length ?? 0), 0) },
    ...comparison,
  };
}
