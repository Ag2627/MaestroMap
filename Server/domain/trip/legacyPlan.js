// In the existing API, successful empty and partial provider data use the success label.
const usable = (result) => result && ["success", "partial", "empty"].includes(result.status);

function legacyAgentStatus(result) {
  if (result.status === "failure") {
    return { status: "error", code: result.reason.code, message: result.reason.message };
  }
  if (result.status === "skipped") return { status: "skipped", message: result.reason.message };
  return { status: "success" };
}

function legacyWeather(day) {
  return day ? {
    date: day.date, tempMin: day.temperatureMinC, tempMax: day.temperatureMaxC, description: day.description,
  } : null;
}

export function legacyEvent(event, standalone = false) {
  return {
    name: event.name, date: event.date, time: event.localTime ?? event.timeLabel ?? "Not specified",
    venue: event.venue?.name ?? "Unknown Venue", city: event.venue?.city ?? "",
    country: event.venue?.country ?? (standalone && event.source.dataset === "local_events" ? "India" : ""),
    url: event.url, source: event.attribution,
  };
}

export function toLegacyWeather(result) {
  if (result.status === "failure" || result.status === "skipped") {
    return { agent: "WeatherAgent", status: "error", code: result.reason.code, error_message: result.reason.message };
  }
  const location = result.resolvedDestination;
  return {
    agent: "WeatherAgent", status: "success",
    ...(result.sources.some(({ provider }) => provider === "Open-Meteo") && {
      warnings: result.warnings, ...(result.status !== "success" && { message: result.reason.message }),
    }),
    data: {
      location: location ? {
        name: location.name, lat: location.coordinates.latitude, lon: location.coordinates.longitude,
        ...(location.countryCode && { country: location.countryCode }),
      } : null,
      forecast: result.data.days.map(legacyWeather),
    },
  };
}

export function toLegacyEvents(result) {
  if (result.status === "failure" || result.status === "skipped") {
    return { agent: "EventAgent", status: "error", code: result.reason.code, error_message: result.reason.message };
  }
  return {
    agent: "EventAgent", status: "success", data: { events: result.data.events.map((event) => legacyEvent(event, true)) },
    ...(result.status === "empty" && { message: result.reason.message }),
  };
}

export function toLegacyRoutes(result) {
  return { routes: result.data.alternatives.map((route) => ({
    ...(route.distanceMeters !== null && { distanceMeters: route.distanceMeters }),
    ...(route.durationSeconds !== null && { duration: `${route.durationSeconds}s` }),
    ...(route.geometry && { polyline: { encodedPolyline: route.geometry.value } }),
    ...(route.description && { description: route.description }),
  })) };
}

function formatRoute(route) {
  return {
    distance: route.distanceMeters === null ? "N/A" : `${Math.round(route.distanceMeters / 1000)} km`,
    duration: route.durationSeconds === null ? "N/A" : `${Math.round(route.durationSeconds / 60)} min`,
  };
}

// Existing INR driving heuristic, expressed in minor units before projecting into the legacy API.
function legacyDrivingEstimate(route, currency) {
  if (currency !== "INR" || route?.source.provider === "openrouteservice" || route?.transportMode !== "DRIVE" || route.distanceMeters === null) return null;
  const amountMinor = Math.round(route.distanceMeters / 1000 * 12) * 100;
  if (!Number.isSafeInteger(amountMinor)) return null;
  return { amountMinor, currency, priceType: "estimate", scope: "party" };
}

export function toLegacyPlan(context) {
  const { weather, events, maps } = context.results;
  const agents = { weather, events, map: maps };
  const results = Object.values(agents);
  const agentStatuses = Object.fromEntries(Object.entries(agents).map(([key, result]) => [key, legacyAgentStatus(result)]));
  if (!results.some(usable)) {
    const failures = results.filter((result) => result.status === "failure");
    const codes = failures.map(({ reason }) => reason.code);
    const code = codes.includes("provider_quota_exhausted") ? "provider_quota_exhausted"
      : codes.includes("provider_quota_unavailable") ? "provider_quota_unavailable"
      : codes.every((code) => code === "configuration_missing") ? "configuration_missing"
      : codes.includes("provider_timeout") ? "provider_timeout" : "provider_failure";
    return { success: false, code, agentStatuses,
      ...(context.results.budget && { budget: context.results.budget }),
      ...(context.results.itinerary && { itinerary: context.results.itinerary }),
    };
  }

  const { origin, destination, startDate, endDate, currency } = context.request;
  const alternatives = maps.data?.alternatives ?? [];
  const cost = legacyDrivingEstimate(alternatives[0], currency);
  const estimatedCost = cost ? cost.amountMinor / 100 : null;
  const firstWeather = legacyWeather(weather.data?.days[0]);
  const eventList = events.data?.events.map((event) => legacyEvent(event)) ?? [];
  const summary = [
    estimatedCost === null ? "Estimated cost unavailable" : `Estimated Cost: \u20b9${estimatedCost}`,
    `Weather: ${agentStatuses.weather.message ?? firstWeather?.description ?? "No forecast for these dates"}`,
    `Events: ${agentStatuses.events.message ?? `${eventList.length} found`}`,
    `Routes: ${agentStatuses.map.message ?? alternatives.length}`,
  ].join(" \u2022 ");
  return {
    success: true,
    partial: results.some((result) => !usable(result)),
    tripPlan: {
      origin: origin?.name, destination: destination.name, startDate, endDate, summary, estimatedCost,
      agents: { weather: firstWeather, events: eventList, map: alternatives.map(formatRoute) },
      agentStatuses,
      ...(context.results.budget && { budget: context.results.budget }),
      ...(context.results.itinerary && { itinerary: context.results.itinerary }),
      createdAt: context.completedAt,
    },
  };
}
