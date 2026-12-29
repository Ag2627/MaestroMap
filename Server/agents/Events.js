import { providerHttp, agentFailure, upstreamFailure, upstreamTimeout } from "../utils/providerHttp.js";
import { readEnv } from "../config/env.js";
import { collectedSource } from "../domain/trip/results.js";
import { findEvents } from "../models/findEvents.js";

const dateTime = (date) => date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;

export async function collectEvents(destination, startDate, endDate, signal) {
  const place = typeof destination === "string" ? { name: destination } : destination;
  const ticketmasterKey = readEnv("TICKETMASTER_API_KEY");
  const geocodingKey = readEnv("OPENWEATHER_API_KEY");
  const metadata = { sources: [] };
  let eventData = [];
  let ticketmasterFailure;

  if (ticketmasterKey && (place.coordinates || geocodingKey)) {
    try {
      let coordinates = place.coordinates;
      if (!coordinates) {
        const geo = await providerHttp.get("https://api.openweathermap.org/geo/1.0/direct", {
          params: { q: place.name, limit: 1, appid: geocodingKey }, signal,
        });
        const source = collectedSource("OpenWeatherMap", "geocoding");
        metadata.sources.push(source);
        if (!Array.isArray(geo.data)) throw upstreamFailure();
        if (geo.data.length) {
          const { lat, lon, name, country } = geo.data[0] ?? {};
          if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) {
            throw upstreamFailure();
          }
          coordinates = { latitude: lat, longitude: lon };
          metadata.location = { name: name || place.name, country, coordinates, source };
        }
      }
      if (coordinates) {
        metadata.location ??= { name: place.name, coordinates, source: collectedSource("user", "supplied_coordinates") };
        const response = await providerHttp.get("https://app.ticketmaster.com/discovery/v2/events.json", {
          signal,
          params: {
            apikey: ticketmasterKey,
            latlong: `${coordinates.latitude},${coordinates.longitude}`,
            radius: 50,
            startDateTime: `${startDate}T00:00:00Z`,
            endDateTime: `${endDate}T23:59:59Z`,
          },
        });
        const source = collectedSource("Ticketmaster", "discovery");
        metadata.sources.push(source);
        if (!response.data || typeof response.data !== "object" || Array.isArray(response.data) || response.data.errors) {
          throw upstreamFailure();
        }
        const events = response.data._embedded?.events ?? [];
        if (!Array.isArray(events)) throw upstreamFailure();
        eventData = events.map((event) => {
          const start = event?.dates?.start;
          const venue = event?._embedded?.venues?.[0];
          return {
            id: event?.id, name: event?.name, date: start?.localDate, time: start?.localTime || "Not specified",
            venue: venue?.name || "Unknown Venue", city: venue?.city?.name || "",
            country: venue?.country?.name || "", url: event?.url, source: "Ticketmaster",
            startsAt: start?.dateTime, venueCoordinates: venue?.location, collectionSource: source,
          };
        });
      } else {
        metadata.ticketmasterUnavailable = "Ticketmaster location could not be resolved.";
      }
    } catch (error) {
      ticketmasterFailure = error;
      metadata.ticketmasterFailure = agentFailure("EventAgent", error);
    }
  } else {
    metadata.ticketmasterUnavailable = "Ticketmaster or its required geocoding is not configured.";
  }

  if (eventData.length === 0) {
    try {
      const events = await findEvents({ city: place.name, startDate, endDate, signal });
      const source = collectedSource("MaestroMap", "local_events");
      metadata.sources.push(source);
      eventData = events.flatMap((event) => {
        const startsAt = dateTime(event.startDate);
        if (!startsAt) return [];
        return [{
          id: event._id?.toString(), name: event.name, description: event.description, date: startsAt.slice(0, 10), time: event.description?.split(" at ")[1] || "Not specified",
          venue: event.venue?.name || "Unknown Venue", city: event.venue?.city || "",
          country: event.venue?.country || "India", url: event.url, source: event.source,
          startsAt, endsAt: dateTime(event.endDate), venueCoordinates: event.venue, collectionSource: source,
        }];
      });
      metadata.invalidRows = events.length - eventData.length;
    } catch (error) {
      const failure = signal?.aborted || error?.code === 50 ? upstreamTimeout() : upstreamFailure();
      return { ...agentFailure("EventAgent", ticketmasterFailure ?? failure), metadata };
    }
  }

  if (eventData.length === 0 && ticketmasterFailure) {
    return { ...agentFailure("EventAgent", ticketmasterFailure), metadata };
  }
  return {
    agent: "EventAgent", status: "success", data: { events: eventData }, metadata,
    ...(eventData.length === 0 && { message: "No events found for this location/date range." }),
  };
}

// The standalone endpoint returns only its original event fields.
export default async function eventAgent(destination, startDate, endDate, signal) {
  const { metadata, ...result } = await collectEvents(destination, startDate, endDate, signal);
  if (result.data) {
    result.data.events = result.data.events.filter((event) => event.name && event.date)
      .map(({ id, description, startsAt, endsAt, venueCoordinates, collectionSource, ...event }) => event);
  }
  return result;
}
