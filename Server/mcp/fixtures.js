import { getWeather } from "../agents/Weather.js";
import { getMaps } from "../agents/MapAgent.js";
import { getEvents } from "../agents/Events.js";
import { resolveLocation } from "../services/location.js";

export const fixtureDate = "2030-01-03";
const collectedAt = "2030-01-02T12:00:00.000Z";
const fixtureKey = () => "offline-fixture";

const http = {
  async get(url, { params, signal }) {
    signal.throwIfAborted();
    if (url.endsWith("/direct")) return { data: [{ name: params.q, lat: 0, lon: 0 }] };
    if (url.endsWith("/forecast/daily")) return { data: { cod: "200", list: [{
      dt: Date.parse(fixtureDate + "T12:00:00Z") / 1000,
      temp: { min: 10, max: 20 }, weather: [{ description: "Fixture clear skies" }],
    }] } };
    if (url.endsWith("/climate/month")) return { data: { list: [] } };
    if (url.endsWith("/events.json")) return { data: { _embedded: { events: [{
      id: "fixture-event", name: "Fixture museum tour",
      dates: { start: { localDate: fixtureDate, localTime: "14:00:00" } },
      _embedded: { venues: [{ name: "Fixture museum" }] },
    }] } } };
    throw new Error("Unexpected fixture request.");
  },
  async post(_url, _request, { signal }) {
    signal.throwIfAborted();
    return { data: { routes: [
      { distanceMeters: 1300, duration: "200s", polyline: { encodedPolyline: "????" } },
      { distanceMeters: 1800, duration: "310s" },
    ] } };
  },
};

function labelFixture(value) {
  if (Array.isArray(value)) return value.map(labelFixture);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key,
    key === "collectedAt" ? collectedAt
      : (key === "provider" && entry !== "user") || key === "attribution" ? "MaestroMap offline fixture" : labelFixture(entry),
  ]));
}

const resolve = (location, options) => resolveLocation(location, { ...options, getKey: fixtureKey });
const fixture = (service, options = {}) => async (input, { signal }) => {
  const result = labelFixture(await service(input, { signal, http, getKey: fixtureKey, resolve, ...options }));
  return { ...result, warnings: [...(result.warnings ?? []), "Offline fixture data. No live provider was queried."] };
};

export const fixtureServices = {
  itinerary: async (input, options) => (await import("./itineraryFixture.js")).fixtureItinerary(input, options),
  weather: fixture(getWeather, { now: () => Date.parse(collectedAt) }),
  maps: fixture(getMaps),
  events: fixture(getEvents, { findLocal: async () => [] }),
};
