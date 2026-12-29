import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { createApp } from "../app.js";
import { toLegacyPlan } from "../domain/trip/legacyPlan.js";
import Event from "../models/Event.js";
import { planTripContext } from "../services/planTrip.js";
import { bearer, listen, post, setEnv, signingFixture } from "../test-support/http.js";

function dateAfter(days) {
  const now = new Date();
  now.setUTCDate(now.getUTCDate() + days);
  return now.toISOString().slice(0, 10);
}

function stubEvents(t, events) {
  const query = { sort: () => query, limit: () => query, maxTimeMS: () => query, setOptions: async () => events };
  return t.mock.method(Event, "find", () => query);
}

const rawRoutes = { routes: [
  { distanceMeters: 12500, duration: "61.5s", polyline: { encodedPolyline: "_route?" }, marker: "private-route-payload" },
  { distanceMeters: 18900, duration: "100s" },
] };
const forecastDay = (date) => ({ dt: Date.parse(date) / 1000, temp: { min: 20, max: 25 }, weather: [{ description: "Clear" }] });
const sayWeather = "fixture-weather";
const sayMap = "fixture-maps";

test("legacy dashboard request preserves the response contract and makes no additional provider requests", async (t) => {
  setEnv(t, {
    JWT_SECRET: signingFixture, GOOGLE_MAPS_API_KEY: sayMap, OPENWEATHER_API_KEY: sayWeather, TICKETMASTER_API_KEY: undefined,
  });
  const first = dateAfter(1);
  const last = dateAfter(2);
  const db = stubEvents(t, [{ name: "Local event", startDate: new Date(first), venue: { city: "B" }, source: "manual" }]);
  const get = t.mock.method(axios, "get", async (url, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    if (url.includes("/geo/")) return { data: [{ name: "B resolved", lat: 0, lon: 1, country: "IN" }] };
    assert.ok(url.endsWith("/forecast/daily"));
    return { data: { list: [forecastDay(first), forecastDay(last)], marker: "private-weather-payload" } };
  });
  const send = t.mock.method(axios, "post", async (_url, body) => {
    assert.equal(body.travelMode, "DRIVE");
    assert.deepEqual(body.origin, { address: "A" });
    assert.deepEqual(body.destination, { address: "B" });
    return { data: rawRoutes };
  });
  const app = createApp({ rateStore: async () => 1 });
  const base = await listen(t, app);
  const response = await post(base, "/trip/plan", { origin: "A", destination: "B", startDate: first, endDate: last }, bearer());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.partial, false);
  assert.equal(body.tripPlan.origin, "A");
  assert.equal(body.tripPlan.destination, "B");
  assert.equal(body.tripPlan.startDate, first);
  assert.equal(body.tripPlan.endDate, last);
  assert.deepEqual(body.tripPlan.agents.weather, { date: first, tempMin: 20, tempMax: 25, description: "Clear" });
  assert.deepEqual(body.tripPlan.agents.map, [{ distance: "13 km", duration: "1 min" }, { distance: "19 km", duration: "2 min" }]);
  assert.equal(body.tripPlan.estimatedCost, 150);
  assert.equal(body.tripPlan.agents.events[0].name, "Local event");
  assert.equal(body.tripPlan.agentStatuses.map.status, "success");
  assert.doesNotMatch(JSON.stringify(body), /runId|distanceMeters|geometry|private-\w+-payload|fixture-(?:maps|weather)/);
  assert.equal(get.mock.callCount(), 2);
  assert.equal(send.mock.callCount(), 1);
  assert.equal(db.mock.callCount(), 1);
});

test("explicit coordinates avoid geocoding and the context keeps all available forecast days and route alternatives", async (t) => {
  setEnv(t, {
    GOOGLE_MAPS_API_KEY: sayMap, OPENWEATHER_API_KEY: sayWeather, TICKETMASTER_API_KEY: "fixture-events",
  });
  const first = dateAfter(1);
  const endDate = dateAfter(3);
  const db = stubEvents(t, []);
  const get = t.mock.method(axios, "get", async (url, options) => {
    if (url.endsWith("/forecast/daily")) {
      assert.equal(options.params.lat, 0);
      assert.equal(options.params.lon, 0);
      return { data: { list: [forecastDay(first), forecastDay(endDate)] } };
    }
    assert.ok(url.endsWith("/events.json"));
    assert.equal(options.params.latlong, "0,0");
    return { data: { _embedded: { events: [{
      id: "event-example", name: "Concert", dates: { start: { localDate: first, localTime: "19:30:00", dateTime: first + "T14:00:00Z" } },
      url: "https://example.com/events/concert",
    }] } } };
  });
  const send = t.mock.method(axios, "post", async (_url, body) => {
    assert.deepEqual(body.origin, { location: { latLng: { latitude: 0, longitude: -180 } } });
    assert.deepEqual(body.destination, { location: { latLng: { latitude: 0, longitude: 0 } } });
    assert.equal(body.travelMode, "DRIVE");
    return { data: rawRoutes };
  });
  const context = await planTripContext({
    origin: { name: "A", coordinates: { latitude: 0, longitude: -180 } },
    destination: { name: "B", coordinates: { latitude: 0, longitude: 0 } },
    startDate: first, endDate, currency: "USD", transportModes: ["FLIGHT", "DRIVE"],
  });
  assert.equal(context.results.weather.status, "partial");
  assert.equal(context.results.weather.reason.code, "incomplete_weather");
  assert.deepEqual(context.results.weather.data.days.map((day) => day.date), [first, endDate]);
  assert.ok(context.results.weather.data.days.every((day) => day.kind === "forecast"));
  assert.equal(context.results.weather.data.days[0].forecastForAt, first + "T00:00:00.000Z");
  assert.equal(context.results.maps.data.alternatives[0].durationSeconds, 61.5);
  assert.equal(context.results.maps.data.alternatives[0].geometry.value, "_route?");
  assert.equal(context.results.events.data.events[0].startsAt, first + "T14:00:00.000Z");
  assert.equal(context.locations.destination.source.provider, "user");
  assert.equal(context.agentStatuses.budget, "not_run");
  assert.equal(context.results.itinerary, null);
  assert.deepEqual(JSON.parse(JSON.stringify(context)), context);
  assert.equal(toLegacyPlan(context).tripPlan.estimatedCost, null);
  assert.equal(get.mock.callCount(), 2);
  assert.equal(send.mock.callCount(), 1);
  assert.equal(db.mock.callCount(), 0);
});

test("monthly climate estimates use their own source and never masquerade as forecasts", async (t) => {
  setEnv(t, { OPENWEATHER_API_KEY: sayWeather, TICKETMASTER_API_KEY: undefined });
  const first = dateAfter(45);
  const last = dateAfter(46);
  const list = Array.from({ length: 12 }, () => ({ temp: { average_min: 20, average_max: 25 } }));
  stubEvents(t, []);
  const get = t.mock.method(axios, "get", async (url) => {
    if (url.includes("/geo/")) return { data: [{ name: "Provider city", lat: 1, lon: 0, country: "IN" }] };
    assert.ok(url.endsWith("/climate/month"));
    return { data: { list } };
  });
  const context = await planTripContext({ destination: { name: "City" }, startDate: first, endDate: last });
  const { weather, maps } = context.results;
  assert.equal(weather.status, "partial");
  assert.equal(weather.reason.code, "climate_estimate_only");
  assert.deepEqual(weather.data.days.map(({ kind, date }) => [kind, date]), [["climate_estimate", first], ["climate_estimate", last]]);
  assert.equal(weather.data.days[0].forecastForAt, undefined);
  assert.equal(weather.sources.at(-1).dataset, "monthly_climate");
  assert.equal(context.locations.destination.name, "Provider city");
  assert.deepEqual(context.locations.destination.coordinates, { latitude: 1, longitude: 0 });
  assert.equal(maps.status, "skipped");
  assert.equal(get.mock.callCount(), 2);
});

test("event inventory success is distinct from upstream failure and a usable fallback is partial", async (t) => {
  setEnv(t, { OPENWEATHER_API_KEY: undefined, TICKETMASTER_API_KEY: "fixture-events" });
  const day = dateAfter(1);
  const input = { destination: { name: "B", coordinates: { latitude: 0, longitude: 0 } }, startDate: day, endDate: day };
  let rows = [];
  const query = { sort: () => query, limit: () => query, maxTimeMS: () => query, setOptions: async () => rows };
  const db = t.mock.method(Event, "find", () => query);
  let fails = false;
  const get = t.mock.method(axios, "get", async (url) => {
    assert.ok(url.endsWith("/events.json"));
    if (fails) throw new Error("private provider error");
    return { data: {} };
  });
  const empty = await planTripContext(input);
  assert.equal(empty.results.events.status, "empty");
  assert.deepEqual(empty.results.events.data.events, []);
  fails = true;
  const failed = await planTripContext(input);
  assert.equal(failed.results.events.status, "failure");
  assert.equal(failed.results.events.data, undefined);
  assert.equal(toLegacyPlan(failed).code, "provider_failure");
  rows = [{ name: "Local listing", startDate: new Date(day), venue: { lat: 0, lon: 0 } }];
  const fallback = await planTripContext(input);
  assert.equal(fallback.results.events.status, "partial");
  assert.deepEqual(fallback.results.events.data.events[0].venue.coordinates, { latitude: 0, longitude: 0 });
  assert.equal(fallback.results.events.data.events[0].source.dataset, "local_events");
  assert.equal(get.mock.callCount(), 3);
  assert.equal(db.mock.callCount(), 3);
});

test("canonical and legacy requests share JWT protection and provider rate limits", async (t) => {
  setEnv(t, { JWT_SECRET: signingFixture, RATE_LIMIT_PROVIDER_MAX: 1, GOOGLE_MAPS_API_KEY: undefined, OPENWEATHER_API_KEY: undefined, TICKETMASTER_API_KEY: undefined });
  stubEvents(t, []);
  let calls = 0;
  const base = await listen(t, createApp({ rateStore: async () => ++calls, rateClock: () => 1000 }));
  const canonical = { destination: { name: "B", coordinates: { latitude: 0, longitude: 0 } }, date: dateAfter(1), transportModes: ["FLIGHT"] };
  assert.equal((await post(base, "/trip/plan", canonical)).status, 401);
  assert.equal(calls, 0);
  const first = await post(base, "/trip/plan", canonical, bearer());
  assert.equal(first.status, 200);
  assert.equal((await first.json()).tripPlan.agentStatuses.map.status, "skipped");
  const limited = await post(base, "/trip/plan", { destination: "B", date: canonical.date }, bearer());
  assert.equal(limited.status, 429);
  assert.ok(limited.headers.get("Retry-After"));
});

test("a successful geocode lives in the context even if the following weather request fails", async (t) => {
  setEnv(t, { OPENWEATHER_API_KEY: sayWeather, TICKETMASTER_API_KEY: undefined });
  stubEvents(t, []);
  const day = dateAfter(1);
  const get = t.mock.method(axios, "get", async (url) => {
    if (url.includes("/geo/")) return { data: [{ name: "Resolved city", lat: 0, lon: 0, country: "IN" }] };
    throw new Error("private weather provider details");
  });
  const context = await planTripContext({ destination: "City", date: day });
  assert.equal(context.results.weather.status, "failure");
  assert.equal(context.results.weather.data, undefined);
  assert.equal(context.locations.destination.name, "Resolved city");
  assert.deepEqual(context.locations.destination.coordinates, { latitude: 0, longitude: 0 });
  assert.equal(context.locations.destination.source.dataset, "geocoding");
  assert.equal(toLegacyPlan(context).partial, true);
  assert.doesNotMatch(JSON.stringify(context), /private weather provider details/);
  assert.equal(get.mock.callCount(), 2);
});

test("standalone weather, event and route APIs keep their existing DTO shapes", async (t) => {
  setEnv(t, {
    JWT_SECRET: signingFixture, GOOGLE_MAPS_API_KEY: sayMap, OPENWEATHER_API_KEY: sayWeather, TICKETMASTER_API_KEY: undefined,
  });
  const day = dateAfter(1);
  stubEvents(t, [{ _id: "stored-event", name: "Museum event", startDate: new Date(day), venue: { name: "Museum" }, source: "manual" }]);
  const get = t.mock.method(axios, "get", async (url) => url.includes("/geo/")
    ? { data: [{ name: "City", lat: 1, lon: 0, country: "IN" }] }
    : { data: { list: [forecastDay(day)] } });
  const send = t.mock.method(axios, "post", async () => ({ data: rawRoutes }));
  const base = await listen(t, createApp({ rateStore: async () => 1 }));
  const dates = { destination: "B", startDate: day, endDate: day };
  const weather = await post(base, "/trip/weather", dates, bearer());
  assert.equal(weather.status, 200);
  const { tripPlan: { weather: legacyWeather } } = await weather.json();
  assert.deepEqual(legacyWeather.data.forecast, [{ date: day, tempMin: 20, tempMax: 25, description: "Clear" }]);
  assert.deepEqual(legacyWeather.data.location, { lat: 1, lon: 0, name: "City", country: "IN" });
  assert.equal(legacyWeather.metadata, undefined);

  const events = await post(base, "/trip/events", dates, bearer());
  assert.equal(events.status, 200);
  const { tripPlan: { event } } = await events.json();
  assert.deepEqual(event.data.events, [{
    name: "Museum event", date: day, time: "Not specified", venue: "Museum", city: "", country: "India", source: "manual",
  }]);
  assert.equal(event.metadata, undefined);

  const route = await post(base, "/trip/find", { origin: "A", destination: "B", travelMode: "DRIVE" }, bearer());
  assert.equal(route.status, 200);
  const { routes } = await route.json();
  assert.equal(routes[0].distanceMeters, 12500);
  assert.equal(routes[0].duration, "61.5s");
  assert.equal(routes[0].polyline.encodedPolyline, "_route?");
  assert.equal(get.mock.callCount(), 2);
  assert.equal(send.mock.callCount(), 1);
});


test("standalone weather and events optionally accept coordinates and timezone and retain their destination label", async (t) => {
  setEnv(t, { JWT_SECRET: signingFixture, OPENWEATHER_API_KEY: sayWeather, TICKETMASTER_API_KEY: undefined });
  const day = dateAfter(1);
  stubEvents(t, [{ name: "Early local event", startDate: new Date(Date.parse(day) - 2 * 3600 * 1000) }]);
  const get = t.mock.method(axios, "get", async (url, { params }) => {
    assert.ok(url.endsWith("/forecast/daily"));
    assert.deepEqual([params.lat, params.lon], [0, 0]);
    return { data: { list: [forecastDay(day)] } };
  });
  const base = await listen(t, createApp({ rateStore: async () => 1 }));
  const input = { destination: { name: "City", coordinates: { latitude: 0, longitude: 0 } }, startDate: day, endDate: day, timeZone: "Asia/Kolkata" };
  const weather = await post(base, "/trip/weather", input, bearer());
  assert.equal(weather.status, 200);
  const { tripPlan: weatherPlan } = await weather.json();
  assert.equal(weatherPlan.destination, "City");
  assert.equal(weatherPlan.weather.data.forecast[0].date, day);
  const events = await post(base, "/trip/events", input, bearer());
  assert.equal(events.status, 200);
  const { tripPlan: eventPlan } = await events.json();
  assert.equal(eventPlan.destination, "City");
  assert.equal(eventPlan.event.data.events[0].name, "Early local event");
  assert.equal(get.mock.callCount(), 1);
});
