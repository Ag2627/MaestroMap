import axios from "axios";
import { readEnv } from "../config/env.js";
import { findEvents } from "../models/findEvents.js";

export default async function eventAgent(destination, startDate, endDate) {
  const ticketmasterKey = readEnv("TICKETMASTER_API_KEY");
  const geocodingKey = readEnv("OPENWEATHER_API_KEY");
  destination = destination ? destination.trim() : "";
  startDate = startDate ? startDate.trim() : "";
  endDate = endDate ? endDate.trim() : "";
  let eventData = [];
  let ticketmasterFailed = false;

  if (ticketmasterKey && geocodingKey) {
    try {
      const geo = await axios.get("https://api.openweathermap.org/geo/1.0/direct", {
        params: { q: destination, limit: 1, appid: geocodingKey },
      });
      if (!geo.data?.length) throw new Error("Destination not found");
      const { lat, lon } = geo.data[0];

      const response = await axios.get("https://app.ticketmaster.com/discovery/v2/events.json", {
        params: {
          apikey: ticketmasterKey,
          latlong: `${lat},${lon}`,
          radius: 50,
          startDateTime: `${startDate}T00:00:00Z`,
          endDateTime: `${endDate}T23:59:59Z`,
        },
      });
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
    } catch {
      ticketmasterFailed = true;
      console.error("Ticketmaster event lookup failed.");
    }
  }

  if (eventData.length === 0) {
    try {
      const events = await findEvents({ city: destination, startDate, endDate });
      eventData = events.map((event) => ({
        name: event.name,
        date: event.startDate.toISOString().split("T")[0],
        time: event.description?.split(" at ")[1] || "Not specified",
        venue: event.venue?.name || "Unknown Venue",
        city: event.venue?.city || "",
        country: event.venue?.country || "India",
        url: event.url,
        source: event.source,
      }));
    } catch {
      return { agent: "EventAgent", status: "error", error_message: "Local event lookup unavailable." };
    }
  }

  if (eventData.length === 0 && ticketmasterFailed) {
    return { agent: "EventAgent", status: "error", error_message: "Ticketmaster event lookup unavailable." };
  }
  return {
    agent: "EventAgent",
    status: "success",
    data: { events: eventData },
    ...(eventData.length === 0 && { message: "No events found for this location/date range." }),
  };
}
