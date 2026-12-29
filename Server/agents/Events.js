import { providerHttp, agentFailure, upstreamFailure, upstreamTimeout } from "../utils/providerHttp.js";
import { readEnv } from "../config/env.js";
import { findEvents } from "../models/findEvents.js";

export default async function eventAgent(destination, startDate, endDate, signal) {
  const ticketmasterKey = readEnv("TICKETMASTER_API_KEY");
  const geocodingKey = readEnv("OPENWEATHER_API_KEY");
  let eventData = [];
  let ticketmasterFailure;

  if (ticketmasterKey && geocodingKey) {
    try {
      const geo = await providerHttp.get("https://api.openweathermap.org/geo/1.0/direct", {
        params: { q: destination, limit: 1, appid: geocodingKey }, signal,
      });
      if (!Array.isArray(geo.data)) throw upstreamFailure();
      if (geo.data.length) {
        const { lat, lon } = geo.data[0];

        const response = await providerHttp.get("https://app.ticketmaster.com/discovery/v2/events.json", {
          signal,
          params: {
            apikey: ticketmasterKey,
            latlong: `${lat},${lon}`,
            radius: 50,
            startDateTime: `${startDate}T00:00:00Z`,
            endDateTime: `${endDate}T23:59:59Z`,
          },
        });
        if (!response.data || typeof response.data !== "object" || Array.isArray(response.data) || response.data.errors) {
          throw upstreamFailure();
        }
        const events = response.data._embedded?.events || [];
        eventData = events.map((event) => ({
          name: event.name,
          date: event.dates.start.localDate,
          time: event.dates.start.localTime || "Not specified",
          venue: event._embedded?.venues?.[0]?.name || "Unknown Venue",
          city: event._embedded?.venues?.[0]?.city?.name || "",
          country: event._embedded?.venues?.[0]?.country?.name || "",
          url: event.url,
          source: "Ticketmaster",
        }));
      }
    } catch (error) {
      ticketmasterFailure = error;
    }
  }

  if (eventData.length === 0) {
    try {
      const events = await findEvents({ city: destination, startDate, endDate, signal });
      eventData = events.filter((event) => event.startDate instanceof Date).map((event) => ({
        name: event.name,
        date: event.startDate.toISOString().split("T")[0],
        time: event.description?.split(" at ")[1] || "Not specified",
        venue: event.venue?.name || "Unknown Venue",
        city: event.venue?.city || "",
        country: event.venue?.country || "India",
        url: event.url,
        source: event.source,
      }));
    } catch (error) {
      const failure = signal?.aborted || error?.code === 50 ? upstreamTimeout() : upstreamFailure();
      return agentFailure("EventAgent", ticketmasterFailure ?? failure);
    }
  }

  if (eventData.length === 0 && ticketmasterFailure) {
    return agentFailure("EventAgent", ticketmasterFailure);
  }
  return {
    agent: "EventAgent",
    status: "success",
    data: { events: eventData },
    ...(eventData.length === 0 && { message: "No events found for this location/date range." }),
  };
}
