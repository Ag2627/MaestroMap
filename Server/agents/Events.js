import { readProviders } from "../config/providers.js";
import { ApiError } from "../utils/apiError.js";
import { agentFailure, providerDeadline, providerHttp, upstreamFailure, upstreamTimeout } from "../utils/providerHttp.js";
import { readEnv } from "../config/env.js";
import { calendar, shiftDate } from "../domain/trip/calendar.js";
import { date as dateSchema } from "../domain/trip/primitives.js";
import { collectedSource } from "../domain/trip/results.js";
import { normalizeEvents } from "../domain/trip/providerResults.js";
import { toLegacyEvents } from "../domain/trip/legacyPlan.js";
import { findEvents } from "../models/findEvents.js";
import { geocodingSignal, namedLocation, resolveLocation } from "../services/location.js";

const MAX_EVENTS = 50;
const TICKETMASTER_LOOKBACK_DAYS = 7;
const instant = (value) => value instanceof Date ? value.getTime()
  : typeof value === "string" && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const iso = (time) => Number.isFinite(time) ? new Date(time).toISOString() : undefined;
const queryInstant = (time) => iso(time).replace(".000Z", "Z");
const validDate = (value) => typeof value === "string" && !dateSchema.validate(value).error;
const normalized = (value) => typeof value === "string" ? value.trim().toLowerCase() : "";
const countryNames = new Intl.DisplayNames("en", { type: "region" });

function overlapDates(start, end, { startDate, endDate }) {
  return start <= endDate && (end && end >= start ? end : start) >= startDate;
}

function mapListing(entry, input, source, local = false) {
  const dates = entry?.dates;
  const start = local ? instant(entry?.startDate) : instant(dates?.start?.dateTime);
  const candidateEnd = local ? instant(entry?.endDate) : instant(dates?.end?.dateTime);
  const end = Number.isFinite(start) && candidateEnd > start ? candidateEnd : NaN;
  const venue = local ? entry?.venue : entry?._embedded?.venues?.[0];
  const clock = calendar(local ? input.timeZone : dates?.timezone ?? input.timeZone);
  const localDate = dates?.start?.localDate;
  const date = validDate(localDate) ? localDate : Number.isFinite(start) ? clock.dateAt(start) : undefined;
  if (typeof entry?.name !== "string" || !entry.name.trim() || !date || dates?.start?.dateTBD || dates?.start?.dateTBA) {
    return { invalid: true };
  }

  const dateEnd = dates?.end?.localDate;
  const endDate = Number.isFinite(end) ? clock.dateAt(end - 1) : validDate(dateEnd) ? dateEnd : undefined;
  const tripClock = calendar(input.timeZone);
  const compareStart = input.timeZone && Number.isFinite(start) ? tripClock.dateAt(start) : date;
  const compareEnd = input.timeZone && Number.isFinite(end) ? tripClock.dateAt(end - 1) : endDate;
  if (!overlapDates(compareStart, compareEnd, input)) return {};

  return {
    event: {
      id: local ? entry._id?.toString() : entry.id,
      name: entry.name, date, startsAt: iso(start), endsAt: iso(end),
      time: local ? entry.description?.split?.(" at ")[1] : dates?.start?.localTime,
      description: local ? entry.description : entry.info,
      venue: venue?.name, city: local ? venue?.city : venue?.city?.name,
      country: local ? venue?.country : venue?.country?.name,
      url: entry.url, source: local ? entry.source : "Ticketmaster",
      venueCoordinates: local ? venue : venue?.location, collectionSource: source,
    },
  };
}

function localMatch(entry, location, qualifiers) {
  const country = normalized(entry?.venue?.country);
  const code = location?.countryCode;
  if (country && code && country !== normalized(code) && country !== normalized(countryNames.of(code))) return false;
  const { lat, lon } = entry?.venue ?? {};
  if (!location || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    const storedRegion = normalized(entry?.venue?.state);
    const countryLabel = /^[a-z]{2}$/.test(country) ? normalized(countryNames.of(country.toUpperCase())) : country;
    const labels = [country, countryLabel, normalized(code), storedRegion];
    if (code) labels.push(normalized(countryNames.of(code)));
    return qualifiers.every((value) => labels.includes(value)
      || (/^[a-z]{2}$/.test(value) && countryLabel === normalized(countryNames.of(value.toUpperCase()))));
  }
  const radians = Math.PI / 180;
  const { latitude, longitude } = location.coordinates;
  const nearby = Math.sin((lat - latitude) * radians / 2) ** 2
    + Math.cos(latitude * radians) * Math.cos(lat * radians) * Math.sin((lon - longitude) * radians / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(nearby))) <= 81;
}

function uniqueEvents(rows) {
  const seen = new Set();
  return rows.filter((event) => {
    const occurrence = event.startsAt ?? `${event.date} ${event.time ?? ""}`;
    const keys = [];
    if (event.id) keys.push(JSON.stringify([event.collectionSource.provider, event.id, occurrence]));
    if ((event.collectionSource.provider === "MaestroMap" || !event.id) && event.url && event.startsAt && event.venue) {
      keys.push(JSON.stringify([event.url, normalized(event.name), normalized(event.venue), event.startsAt]));
    }
    if (keys.some((key) => seen.has(key))) return false;
    keys.forEach((key) => seen.add(key));
    return true;
  });
}

function appendMatches(records, input, source, metadata, local = false, location, qualifiers = []) {
  const events = [];
  for (const entry of records.slice(0, MAX_EVENTS)) {
    if (local && !localMatch(entry, location, qualifiers)) continue;
    const { event, invalid } = mapListing(entry, input, source, local);
    if (invalid) metadata.invalidRows++;
    if (event) events.push(event);
  }
  return uniqueEvents(events);
}

async function ticketmasterEvents(input, location, key, http, signal, metadata) {
  const clock = calendar(input.timeZone);
  const padding = input.timeZone ? 0 : 1;
  const { latitude, longitude } = location.coordinates;
  const { data } = await http.get("https://app.ticketmaster.com/discovery/v2/events.json", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, Math.floor(providerDeadline() / 3)))]),
    params: {
      apikey: key, latlong: `${latitude},${longitude}`, radius: 50, unit: "miles", size: MAX_EVENTS,
      startDateTime: queryInstant(clock.startOfDay(shiftDate(input.startDate, -TICKETMASTER_LOOKBACK_DAYS - padding))),
      endDateTime: queryInstant(clock.startOfDay(shiftDate(input.endDate, 1 + padding)) - 1000),
    },
  });
  const source = collectedSource("Ticketmaster", "discovery");
  metadata.sources.push(source);
  if (!data || typeof data !== "object" || Array.isArray(data) || data.errors) throw upstreamFailure();
  const records = data._embedded?.events ?? [];
  if (!Array.isArray(records)) throw upstreamFailure();
  metadata.ticketmasterTruncated = records.length >= MAX_EVENTS || data.page?.totalElements > MAX_EVENTS;
  return appendMatches(records, input, source, metadata);
}

export const ticketmasterKey = () => readEnv("TICKETMASTER_API_KEY");

export async function getEvents(input, {
  signal = AbortSignal.timeout(providerDeadline()), resolution,
  resolve = resolveLocation, http = providerHttp, findLocal = findEvents,
  originalCoordinates = namedLocation(input.destination).coordinates,
  getKey = ticketmasterKey,
} = {}) {
  const destination = namedLocation(input.destination);
  const key = getKey();
  const metadata = { sources: [], invalidRows: 0 };
  let events = [];
  let ticketmasterFailure;
  let location;
  const failure = (error) => normalizeEvents({ ...agentFailure("EventAgent", error), metadata });

  if (!key && !findLocal) {
    return failure(new ApiError(503, "configuration_missing", "Missing configuration: TICKETMASTER_API_KEY."));
  }
  if (!findLocal) metadata.localUnavailable = "The local event inventory is disabled for this connection.";

  if (key || resolution || readProviders().zeroCost) {
    try {
      const lookup = await (resolution ?? resolve(destination, { signal: geocodingSignal(signal), http }));
      metadata.sources.push(...lookup.sources);
      metadata.warnings = lookup.warnings;
      if (lookup.status === "ambiguous") return failure(new ApiError(502, lookup.reason.code, lookup.reason.message));
      if (lookup.status === "resolved") location = lookup.location;
      if (!key) {
        metadata.ticketmasterUnavailable = "Ticketmaster is not configured. Only the local inventory was searched.";
      } else if (location) {
        metadata.location = {
          name: location.name, country: location.countryCode, coordinates: location.coordinates, source: location.source,
        };
        events = await ticketmasterEvents(input, location, key, http, signal, metadata);
      } else if (!findLocal || (lookup.status === "failure" && lookup.reason.code !== "configuration_missing")) {
        throw new ApiError(502, lookup.reason.code, lookup.reason.message);
      } else {
        metadata.ticketmasterUnavailable = `Ticketmaster location lookup unavailable. ${lookup.reason.message}`;
      }
    } catch (error) {
      if (key) {
        ticketmasterFailure = error;
        metadata.ticketmasterFailure = agentFailure("EventAgent", error);
      } else {
        metadata.ticketmasterUnavailable = "Ticketmaster is not configured. The local city search has limited location evidence.";
      }
    }
  } else {
    metadata.ticketmasterUnavailable = "Ticketmaster is not configured. Only the local inventory was searched.";
    if (originalCoordinates) location = { coordinates: originalCoordinates };
  }

  if (!events.length && findLocal) {
    if (readProviders().zeroCost && !location && !destination.name.includes(",")) {
      return failure(ticketmasterFailure ?? new ApiError(502, "location_not_found",
        "The local event inventory requires resolved coordinates or a qualified city name."));
    }
    try {
      const clock = calendar(input.timeZone);
      const [city, ...qualifiers] = destination.name.split(",");
      const records = await findLocal({
        city: city.trim(), exactCity: true,
        startsAfter: new Date(clock.startOfDay(input.startDate)),
        endsBefore: new Date(clock.startOfDay(shiftDate(input.endDate, 1))),
        limit: MAX_EVENTS, signal,
      });
      const source = collectedSource("MaestroMap", "local_events");
      metadata.sources.push(source);
      metadata.localTruncated = records.length >= MAX_EVENTS;
      events = appendMatches(records, input, source, metadata, true, location, qualifiers.map(normalized).filter(Boolean));
    } catch (error) {
      return failure(ticketmasterFailure ?? (signal.aborted || error?.code === 50 ? upstreamTimeout() : upstreamFailure()));
    }
  }

  if (!events.length && ticketmasterFailure) return failure(ticketmasterFailure);
  return normalizeEvents({ status: "success", data: { events }, metadata });
}

export default async function eventAgent(destination, startDate, endDate, signal, timeZone) {
  return toLegacyEvents(await getEvents({ destination, startDate, endDate, timeZone }, { signal }));
}
