import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { planTripContext } from "../services/planTrip.js";
import { resolveLocation } from "../services/location.js";
import Event from "../models/Event.js";
import { setEnv } from "../test-support/http.js";

const today = () => new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const source = { provider: "Fixture", dataset: "test", collectedAt: "2030-01-02T00:00:00.000Z" };

function local(t, records = []) {
  const query = { sort: () => query, limit: () => query, maxTimeMS: () => query, setOptions: async () => records };
  return t.mock.method(Event, "find", () => query);
}

test("location lookup uses supplied coordinates, deduplicates identical candidates and reports ambiguity", async () => {
  const unneeded = () => assert.fail("Lookup is unnecessary");
  const user = await resolveLocation({ name: "User label", coordinates: { latitude: 0, longitude: 0 } }, {
    getKey: unneeded, http: { get: unneeded },
  });
  assert.deepEqual(user.location.coordinates, { latitude: 0, longitude: 0 });
  assert.equal(user.location.source.provider, "user");

  const match = { name: "Provider label", lat: 0, lon: 0, country: "IN" };
  let rows = [match, match];
  const options = { getKey: () => "fixture-key", http: { get: async (_url, { params }) => {
    assert.equal(params.limit, 5);
    return { data: rows };
  } } };
  const resolved = await resolveLocation({ name: "User label" }, options);
  assert.equal(resolved.location.name, "Provider label");
  assert.equal(resolved.warnings.length, 1);
  rows = [match, { ...match, country: "FR" }];
  assert.equal((await resolveLocation("City", options)).status, "ambiguous");
  rows = [match, { ...match, lon: 1 }];
  assert.equal((await resolveLocation("City", options)).reason.code, "location_ambiguous");
  rows = [];
  assert.equal((await resolveLocation("City", options)).status, "unavailable");
});

test("planning makes one geocode and shares the coordinates while keeping Maps address-based", async (t) => {
  setEnv(t, { OPENWEATHER_API_KEY: "fixture-weather", TICKETMASTER_API_KEY: "fixture-events", GOOGLE_MAPS_API_KEY: "fixture-maps" });
  const day = today();
  let searches = 0;
  const get = t.mock.method(axios, "get", async (url, { params }) => {
    if (url.includes("/geo/")) {
      searches++;
      assert.equal(params.q, "City");
      return { data: [{ name: "City", lat: 0, lon: 0, country: "IN" }] };
    }
    if (url.endsWith("/forecast/daily")) {
      assert.deepEqual([params.lat, params.lon], [0, 0]);
      return { data: { list: [{ dt: Date.parse(day) / 1000, temp: { min: 10, max: 20 }, weather: [{ description: "Clear" }] }] } };
    }
    assert.ok(url.endsWith("/events.json"));
    assert.equal(params.latlong, "0,0");
    return { data: { _embedded: { events: [{ id: "show", name: "Show", dates: { start: { localDate: day } } }] } } };
  });
  const find = local(t);
  const post = t.mock.method(axios, "post", async (_url, options) => {
    assert.deepEqual(options.destination, { address: "City" });
    return { data: { routes: [{ distanceMeters: 100, duration: "60s" }] } };
  });
  const context = await planTripContext({ origin: "Origin", destination: "City", date: day });
  assert.equal(context.locationResolution.destination, "resolved");
  assert.equal(context.locations.destination.source.dataset, "geocoding");
  assert.deepEqual(context.results.weather.resolvedDestination, context.results.events.resolvedDestination);
  assert.equal(context.results.events.data.events[0].name, "Show");
  assert.equal(context.results.maps.data.alternatives[0].distanceMeters, 100);
  assert.equal(searches, 1);
  assert.equal(get.mock.callCount(), 3);
  assert.equal(post.mock.callCount(), 1);
  assert.equal(find.mock.callCount(), 0);
});

test("geocoder failure leaves independent routes and a usable local fallback available", async (t) => {
  setEnv(t, { OPENWEATHER_API_KEY: "fixture-weather", TICKETMASTER_API_KEY: "fixture-events", GOOGLE_MAPS_API_KEY: "fixture-maps" });
  const day = today();
  const find = local(t, [{ name: "Local show", startDate: new Date(day) }]);
  const get = t.mock.method(axios, "get", async (url) => {
    assert.ok(url.includes("/geo/"));
    throw new Error("private upstream diagnostic");
  });
  t.mock.method(axios, "post", async () => ({ data: { routes: [{ distanceMeters: 1234, duration: "60s" }] } }));
  const context = await planTripContext({ origin: "Origin", destination: "City", date: day });
  assert.equal(context.locationResolution.destination, "failure");
  assert.equal(context.results.weather.status, "failure");
  assert.equal(context.results.events.status, "partial");
  assert.equal(context.results.events.data.events[0].name, "Local show");
  assert.equal(context.results.maps.status, "success");
  assert.equal(get.mock.callCount(), 1);
  assert.equal(find.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify(context), /private upstream diagnostic/);
});

test("injected services share one resolution and results for conflicting coordinates are rejected", async () => {
  const target = { name: "City", coordinates: { latitude: 0, longitude: 0 }, source };
  let resolutions = 0;
  const atTarget = { status: "resolved", location: target, sources: [source] };
  const empty = { status: "empty", collectedAt: source.collectedAt, sources: [source], reason: { code: "no_data", message: "No data in fixture." } };
  const context = await planTripContext({ destination: "City", date: today() }, {
    resolve: async () => { resolutions++; return atTarget; },
    weather: async (_input, { resolution }) => {
      assert.equal(await resolution, atTarget);
      return { ...empty, agent: "weather", data: { days: [] }, resolvedDestination: target };
    },
    events: async (_input, { resolution }) => {
      assert.equal(await resolution, atTarget);
      return { ...empty, agent: "events", data: { events: [] }, resolvedDestination: { ...target, coordinates: { latitude: 1, longitude: 0 } } };
    },
    maps: () => assert.fail("No origin was supplied"),
  });
  assert.equal(resolutions, 1);
  assert.equal(context.results.events.reason.code, "location_conflict");
  assert.equal(context.results.weather.status, "empty");
  assert.equal(context.locations.destination.coordinates.latitude, 0);
});
