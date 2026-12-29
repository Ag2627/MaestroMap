import { collectedSource, eventSchema, resolvedLocationSchema, weatherDaySchema } from "./results.js";

const observedIso = (value) => {
  if (typeof value !== "string" || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
};
const clean = (value, max) => typeof value === "string" ? value.trim().slice(0, max) || undefined : undefined;
const reason = (code, message) => ({ code, message });
const defined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
const number = (value) => typeof value === "string" && value.trim() ? Number(value) : value;

function coordinates(latitude, longitude) {
  const lat = number(latitude);
  const lon = number(longitude);
  if (Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180) {
    return { latitude: lat, longitude: lon };
  }
}

function resolvedPlace({ name, country, coordinates: point, source }) {
  if (!point || !source) return undefined;
  const candidate = {
    name: clean(name, 160), coordinates: point, source,
    ...(/^[A-Z]{2}$/.test(country ?? "") && { countryCode: country }),
  };
  return resolvedLocationSchema.validate(candidate, { convert: false }).error ? undefined : candidate;
}

const resultBase = (agent, sources) => ({ agent, sources, collectedAt: new Date().toISOString() });
const failure = (base, result) => ({
  ...base, status: "failure",
  reason: reason(result?.code ?? "provider_failure", result?.error_message ?? "Travel provider returned unusable data."),
});

export function normalizeWeather(result, durationDays, suppliedLocation) {
  const meta = result.metadata;
  const raw = meta.location;
  const resolvedDestination = suppliedLocation ?? (raw && resolvedPlace({
    name: raw.name, country: raw.country, coordinates: coordinates(raw.lat, raw.lon), source: meta.locationSource,
  }));
  const base = { ...resultBase("weather", meta.sources), ...(resolvedDestination && { resolvedDestination }),
    ...(meta.warnings?.length && { warnings: meta.warnings }) };
  if (result.status === "error") return failure(base, result);

  const { forecast } = result.data;
  const available = new Map();
  for (const day of forecast) {
    const item = {
      date: day.date, kind: meta.kind, temperatureMinC: day.tempMin, temperatureMaxC: day.tempMax,
      description: clean(day.description, 400),
      ...(meta.kind === "forecast" ? { forecastForAt: day.forecastForAt } : { climateMonth: day.climateMonth }),
    };
    if (!weatherDaySchema.validate(item, { convert: false }).error && !available.has(item.date)) {
      available.set(item.date, item);
    }
  }
  const days = [...available.values()].sort((a, b) => a.date.localeCompare(b.date));
  if (forecast.length && !days.length) return failure(base);
  const data = { days,
    ...(meta.requestedDates && { missingDates: meta.requestedDates.filter((date) => !available.has(date)) }),
    ...(meta.dayBoundary && { dayBoundary: meta.dayBoundary }),
  };
  if (!days.length) return {
    ...base, status: "empty", data,
    reason: meta.emptyReason ?? reason("no_weather_for_dates", "No weather data is available for those dates."),
  };

  const limitations = [];
  if (days.length < durationDays) limitations.push("Weather data covers only some requested dates.");
  if (meta.kind === "climate_estimate") limitations.push("Monthly climate averages are estimates, not date-specific forecasts.");
  if (available.size < forecast.length || meta.invalidDates) limitations.push("Invalid or duplicate weather rows were omitted.");
  return limitations.length
    ? { ...base, status: "partial", data, limitations, reason: meta.kind === "climate_estimate"
      ? reason("climate_estimate_only", "Only climate estimates were available.")
      : reason("incomplete_weather", "Weather data is incomplete.") }
    : { ...base, status: "success", data };
}

function publicEventUrl(value) {
  if (typeof value !== "string" || value.length > 2048 || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return undefined;
  for (const name of url.searchParams.keys()) {
    if (/^(api[_-]?key|key|token|appid|access[_-]?token|client[_-]?secret|authorization|password)$/i.test(name)) {
      return undefined;
    }
  }
  return url.href;
}

export function normalizeEvents(result) {
  const meta = result.metadata;
  const resolvedDestination = meta.location && resolvedPlace(meta.location);
  const base = { ...resultBase("events", meta.sources), ...(resolvedDestination && { resolvedDestination }),
    ...(meta.warnings?.length && { warnings: meta.warnings }) };
  if (result.status === "error") return failure(base, result);

  const events = [];
  for (const row of result.data.events) {
    const coordinatesOfVenue = coordinates(row.venueCoordinates?.latitude ?? row.venueCoordinates?.lat,
      row.venueCoordinates?.longitude ?? row.venueCoordinates?.lon);
    const venue = defined({
      name: row.venue === "Unknown Venue" ? undefined : clean(row.venue, 240),
      city: clean(row.city, 160), country: clean(row.country, 160), coordinates: coordinatesOfVenue,
    });
    const locationTime = typeof row.time === "string" && /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(row.time);
    const item = defined({
      id: clean(row.id, 160), description: clean(row.description, 600), name: clean(row.name, 400), date: row.date, venue,
      ...(locationTime ? { localTime: row.time } : { timeLabel: row.time === "Not specified" ? undefined : clean(row.time, 200) }),
      startsAt: observedIso(row.startsAt), endsAt: observedIso(row.endsAt), url: publicEventUrl(row.url),
      source: row.collectionSource, attribution: clean(row.source, 160),
    });
    if (!eventSchema.validate(item, { convert: false }).error) events.push(item);
  }
  if (!events.length && (result.data.events.length || meta.invalidRows)) return failure(base);
  const data = { events };
  const limitations = [meta.ticketmasterUnavailable, meta.localUnavailable].filter(Boolean);
  if (meta.ticketmasterTruncated || meta.localTruncated) limitations.push("Search results reached or may exceed the result cap.");
  if (!events.length) return {
    ...base, status: "empty", data, limitations,
    reason: reason("no_events", "No events found for this location and date range."),
  };
  const incomplete = events.length < result.data.events.length || meta.invalidRows;
  if (incomplete) limitations.push("Some event records lacked usable dates or names.");
  if (meta.ticketmasterFailure) limitations.push("The local inventory was available, but Ticketmaster failed.");
  return incomplete || meta.ticketmasterFailure || meta.ticketmasterTruncated || meta.localTruncated
    ? { ...base, status: "partial", data, limitations, reason: reason("incomplete_events", "Event coverage is incomplete.") }
    : { ...base, status: "success", data, limitations };
}

function parseDuration(value) {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?s$/.test(value)) return null;
  const seconds = Number(value.slice(0, -1));
  return Number.isFinite(seconds) && seconds <= Number.MAX_SAFE_INTEGER ? seconds : null;
}

export function normalizeMaps(result, transportMode) {
  if (result.status === "error") return failure(resultBase("maps", []), result);
  const source = collectedSource("Google Maps", "routes");
  const base = resultBase("maps", [source]);
  const alternatives = result.data.routes.map((route, index) => {
    const distance = route?.distanceMeters;
    const distanceMeters = Number.isSafeInteger(distance) && distance >= 0 ? distance : null;
    const durationSeconds = parseDuration(route?.duration);
    const value = route?.polyline?.encodedPolyline;
    const geometry = typeof value === "string" && value.length <= 250000 && /^[\x3f-\x7e]+$/.test(value)
      ? { encoding: "google_encoded_polyline", value } : undefined;
    const description = clean(route?.description, 400);
    const missing = Number(distanceMeters === null) + Number(durationSeconds === null);
    return {
      id: clean(route?.id, 80) ?? `route-${index + 1}`, transportMode, distanceMeters, durationSeconds, source,
      ...(description && { description }), ...(geometry && { geometry }), availability: ["available", "partial", "unavailable"][missing],
    };
  });
  const data = { alternatives };
  if (!alternatives.length) return { ...base, status: "empty", data, reason: reason("no_routes", "No routes were returned.") };
  if (alternatives.every((route) => route.availability === "unavailable" && !route.geometry)) return failure(base);
  if (alternatives.some((route) => route.availability !== "available")) return {
    ...base, status: "partial", data, reason: reason("incomplete_routes", "Some routes lack distance or duration."),
    limitations: ["Unavailable route measurements are null."],
  };
  return { ...base, status: "success", data };
}

export function skippedMaps(code, message) {
  return { ...resultBase("maps", []), status: "skipped", reason: reason(code, message) };
}
