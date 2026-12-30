import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import axios from "axios";
import Joi from "joi";
import { createApp } from "../app.js";
import { comparisonRequestSchema } from "../domain/trip/comparison.js";
import { consumeMongoBucket } from "../middlewares/rateLimit.js";
import Event from "../models/Event.js";
import RateBucket from "../models/RateBucket.js";
import { compareTrip } from "../services/compareTrip.js";
import { compareEvidence } from "../services/comparisonEvidence.js";
import { bearer, listen, post, setEnv, signingFixture } from "../test-support/http.js";

const dates = [1, 2].map((offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10));
const [startDate, endDate] = dates;
const places = { Origin: [0, 10], Seaside: [0, 0], Hillside: [10, 10] };
const place = (name) => ({ name, coordinates: { latitude: places[name][0], longitude: places[name][1] } });
const request = {
  origin: { name: "Origin" }, destinations: [{ location: { name: "Seaside" } }, { location: { name: "Hillside" } }],
  startDate, endDate, travellerCount: 2, currency: "INR", transportModes: ["DRIVE"], journeyDirection: "one_way",
  totalBudget: { amountMinor: 150000 }, preferences: { interests: ["museum"] }, priority: "lower_cost",
};
const source = (provider, dataset) => ({ provider, dataset, collectedAt: "2026-06-01T12:00:00.000Z" });
const fare = (amountMinor, currency = "INR") => ({ currency, amountMinor, scope: "party" });
const priced = {
  ...request, destinations: request.destinations.map((side, index) => ({
    ...side, priceEvidence: {
      transport: [{ id: "fare", label: "Fixture party transport", mode: "DRIVE", direction: "one_way", departureDate: startDate, price: fare(index ? 180000 : 100000) }],
      lodgingNotNeeded: true,
      expenses: ["local_transport", "food", "activities", "other"].map((category) => ({ category, price: fare(0) })),
    },
  })),
};
const toolNames = ["get_events", "get_routes", "get_weather", "optimise_budget"];

function settings(t, overrides = {}) {
  setEnv(t, {
    JWT_SECRET: signingFixture, TRIP_PLANNER_EXECUTION: "direct", PROVIDER_TIMEOUT_MS: 5000, COMPARISON_TIMEOUT_MS: undefined,
    OPENWEATHER_API_KEY: "fixture-weather", GOOGLE_MAPS_API_KEY: "fixture-maps", TICKETMASTER_API_KEY: "fixture-events",
    GEMINI_API_KEY: undefined, RATE_LIMIT_PROVIDER_MAX: 20, ...overrides,
  });
}

function mockProviders(t, { failHillside = false, delayWeather, alias } = {}) {
  let active = 0;
  let peak = 0;
  const calls = [];
  async function respond(name, target, signal, result) {
    calls.push([name, target]);
    peak = Math.max(peak, ++active);
    try {
      await delay(name === "weather" && delayWeather ? delayWeather : 25, undefined, { signal });
      return { data: result };
    } finally {
      active--;
    }
  }

  t.mock.method(axios, "get", (url, { params, signal }) => {
    if (url.endsWith("/direct")) {
      const [lat, lon] = places[alias && params.q === "Hillside" ? "Seaside" : params.q];
      return respond("geocode", params.q, signal, [{ name: params.q, lat, lon, country: "IN" }]);
    }
    if (url.endsWith("/forecast/daily")) {
      if (failHillside && params.lat === 10) throw new Error("private-provider-details");
      return respond("weather", params.lat, signal, { list: dates.map((date) => ({
        dt: Date.parse(date + "T12:00:00Z") / 1000,
        temp: { min: 10, max: params.lat ? 18 : 22 },
        weather: [{ description: params.lat ? "clear sky" : "moderate rain" }],
      })) });
    }
    assert.ok(url.endsWith("/events.json"), "Unexpected request");
    if (failHillside && params.latlong === "10,10") throw new Error("private-provider-details");
    return respond("events", params.latlong, signal, { _embedded: { events: params.latlong === "0,0" ? [{
      id: "museum", name: "Museum evening", dates: { start: { localDate: startDate, localTime: "18:00:00" } },
      _embedded: { venues: [{ name: "Fixture hall" }] },
    }] : [] } });
  });

  t.mock.method(axios, "post", (url, body, { signal }) => {
    assert.ok(url.endsWith('/directions/v2:computeRoutes'));
    assert.deepEqual(body.origin.location.latLng, place("Origin").coordinates);
    const lat = body.destination.location.latLng.latitude;
    if (failHillside && lat === 10) throw new Error("private-provider-details");
    return respond("maps", lat, signal, { routes: [{
      distanceMeters: lat ? 120000 : 60000, duration: lat ? "7200s" : "3600s",
    }] });
  });

  const query = { sort: () => query, limit: () => query, maxTimeMS: () => query, setOptions: async () => [] };
  t.mock.method(Event, "find", () => query);
  return { calls, get peak() { return peak; }, get active() { return active; } };
}

function clean(value) {
  return JSON.parse(JSON.stringify(value, (key, item) =>
    ["execution", "collectedAt", "observedAt"].includes(key) ? undefined : item));
}

test("comparison contract requires consistent shared inputs and accepts zero coordinates and explicit prices", () => {
  const validate = (body) => Joi.attempt(body, comparisonRequestSchema, { convert: false });
  assert.equal(validate({ ...priced, destinations: [{ ...priced.destinations[0], location: place("Seaside") }, priced.destinations[1]] })
    .destinations[0].location.coordinates.latitude, 0);
  for (const change of [
    { origin: undefined }, { travellerCount: undefined }, { travellerCount: "2" }, { travellerCount: 0 },
    { currency: "invalid" }, { startDate: "2026-02-30" }, { endDate: "2024-01-01" }, { endDate: "2040-01-01" },
    { totalBudget: { amountMinor: -1 } }, { totalBudget: { amountMinor: 1.01 } }, { transportModes: ["ROCKET"] },
    { destinations: [...request.destinations, request.destinations[0]] },
    { destinations: [...request.destinations.slice(0, 1), { location: { name: "seaside" } }] },
    { destinations: [{ location: { name: "A", coordinates: { latitude: 0, longitude: 180 } } },
      { location: { name: "B", coordinates: { latitude: 0, longitude: -180 } } }] },
    { destinations: [{ location: { name: "A", coordinates: { latitude: 90.1, longitude: 0 } } }, request.destinations[1]] },
    { destinations: [{ ...request.destinations[0], priceEvidence: { additionalMinorPerVehicleJourney: 1000 } }, request.destinations[1]] },
  ]) assert.throws(() => validate({ ...request, ...change }), { name: "ValidationError" });
  const [side, other] = priced.destinations;
  const transport = [{ ...side.priceEvidence.transport[0], source: source("fake", "quote") }];
  assert.throws(() => validate({ ...priced, destinations: [{ ...side, priceEvidence: { transport } }, other] }), { name: "ValidationError" });
});

test("authenticated direct and MCP comparisons use equivalent isolated evidence, one origin lookup and eight real MCP calls", { timeout: 20000 }, async (t) => {
  settings(t);
  const fixture = mockProviders(t);
  const admissions = [];
  const api = await listen(t, createApp({ rateStore: async (bucket) => { admissions.push(bucket.weight); return bucket.weight; } }));
  async function run(mode) {
    process.env.TRIP_PLANNER_EXECUTION = mode;
    fixture.calls.length = 0;
    const response = await post(api, "/trip/compare", priced, bearer());
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.comparison.shared.originResolution, "resolved");
    assert.deepEqual(fixture.calls.filter(([name]) => name === "geocode").map(([, city]) => city).sort(), ["Hillside", "Origin", "Seaside"]);
    for (const [provider, targets] of [["weather", [0, 10]], ["maps", [0, 10]], ["events", ["0,0", "10,10"]]]) {
      assert.deepEqual(fixture.calls.filter(([name]) => name === provider).map(([, target]) => target).sort(), targets);
    }
    assert.equal(fixture.active, 0);
    return result.comparison;
  }

  const direct = await run("direct");
  const mcp = await run("mcp");
  assert.equal(direct.execution.mcpInvocations, 0);
  assert.deepEqual(mcp.execution, { mode: "mcp", mcpInvocations: 8, timedOut: false });
  assert.notEqual(mcp.destinations[0].execution.runId, mcp.destinations[1].execution.runId);
  for (const side of mcp.destinations) {
    assert.equal(side.execution.protocolVersion, "2026-07-28");
    assert.deepEqual(side.execution.invokedTools.toSorted(), toolNames);
  }
  assert.deepEqual(clean(mcp), clean(direct));
  assert.equal(mcp.destinations[0].events.events[0].venue.name, "Fixture hall");
  assert.equal(mcp.destinations[1].events.status, "empty");
  assert.equal(mcp.destinations[0].budget.selected.remainingMinor, 50000);
  assert.equal(mcp.destinations[1].budget.selected.amountOverMinor, 30000);
  assert.equal(mcp.differences.costs.totalDeltaMinor, 80000);
  assert.equal(mcp.differences.routes[0].durationDeltaSeconds, 3600);
  assert.deepEqual(mcp.differences.weather.rainDays, { a: 2, b: 0 });
  assert.equal(mcp.recommendation.destinationId, "a");
  assert.deepEqual(admissions, [2, 2]);
  assert.equal(fixture.peak, 3);
});

test("JWT, invalid bodies and weighted quota rejection all stop provider work before comparison", async (t) => {
  settings(t, { RATE_LIMIT_PROVIDER_MAX: 3 });
  const fixture = mockProviders(t);
  const buckets = new Map();
  const weights = [];
  const api = await listen(t, createApp({ rateStore: async ({ key, limit, weight }) => {
    weights.push(weight);
    const next = (buckets.get(key) ?? 0) + weight;
    if (next <= limit) buckets.set(key, next);
    return next;
  } }));
  assert.equal((await post(api, "/trip/compare", request)).status, 401);
  assert.equal((await post(api, "/trip/compare", { ...request, origin: undefined }, bearer())).status, 400);
  assert.deepEqual(weights, []);
  assert.equal(fixture.calls.length, 0);
  assert.equal((await post(api, "/trip/compare", request, bearer())).status, 200);
  fixture.calls.length = 0;
  const rejected = await post(api, "/trip/compare", request, bearer());
  assert.equal(rejected.status, 429);
  assert.ok(Number(rejected.headers.get("Retry-After")) > 0);
  assert.equal(fixture.calls.length, 0);
  assert.deepEqual(weights, [2, 2]);
  assert.deepEqual([...buckets.values()], [2]);
});

test("Mongo weighted consumption atomically checks the full increment against the bucket limit", async (t) => {
  t.mock.method(RateBucket, "init", async () => {});
  const expiresAt = new Date("2026-06-01T12:00:00.000Z");
  const update = t.mock.method(RateBucket.collection, "findOneAndUpdate", async (filter, pipeline, options) => {
    assert.deepEqual(filter, { _id: "fixture" });
    const previous = { $ifNull: ["$count", 0] };
    const next = { $add: [previous, 2] };
    assert.deepEqual(pipeline, [{ $set: { expiresAt, count: { $cond: [{ $lte: [next, 3] }, next, previous] } } }]);
    assert.equal(options.returnDocument, "before");
    return { count: 2 };
  });
  assert.equal(await consumeMongoBucket({ key: "fixture", expiresAt, limit: 3, weight: 2 }), 4);
  assert.equal(update.mock.callCount(), 1);
});

test("destination aliases resolving to the same point are rejected before running the agent tools", async (t) => {
  settings(t, { TRIP_PLANNER_EXECUTION: "mcp" });
  const fixture = mockProviders(t, { alias: true });
  await assert.rejects(compareTrip(request), { code: "identical_destinations" });
  assert.ok(fixture.calls.every(([name]) => name === "geocode"));
});

test("supplied locations avoid geocoding and a failed destination preserves independent evidence in MCP mode", async (t) => {
  settings(t, { TRIP_PLANNER_EXECUTION: "mcp" });
  const fixture = mockProviders(t, { failHillside: true });
  const result = await compareTrip({
    ...request, origin: place("Origin"), destinations: [{ location: place("Seaside") }, { location: place("Hillside") }],
  }, { ownerId: "trusted-fixture-user" });
  assert.equal(result.execution.mcpInvocations, 8);
  assert.ok(fixture.calls.every(([name]) => name !== "geocode"));
  const [a, b] = result.destinations;
  assert.equal(a.weather.status, "success");
  assert.equal(a.events.events.length, 1);
  assert.equal(b.weather.status, "failure");
  assert.equal(b.events.status, "failure");
  assert.deepEqual(b.routes.alternatives, []);
  assert.equal(result.availability, "partial");
  assert.equal(result.recommendation.status, "no_clear_winner");
  assert.doesNotMatch(JSON.stringify(result), /private-provider-details|fixture-(?:weather|maps|events)/);
});

test("a weather deadline cancels provider work and retains completed routes and events", { timeout: 7000 }, async (t) => {
  settings(t, { COMPARISON_TIMEOUT_MS: 550 });
  const fixture = mockProviders(t, { delayWeather: 4000 });
  const result = await compareTrip(request);
  assert.equal(result.execution.timedOut, true);
  assert.equal(fixture.active, 0);
  assert.ok(result.destinations.every(({ routes, weather }) => routes.alternatives.length && weather.status === "failure"));
});

test("caller cancellation aborts in-progress comparison work and skips queued work", { timeout: 7000 }, async (t) => {
  settings(t);
  const fixture = mockProviders(t, { delayWeather: 4000 });
  const client = new AbortController();
  const task = compareTrip(request, { signal: client.signal });
  while (!fixture.calls.some(([name]) => name === "weather")) await delay(5);
  client.abort();
  const result = await task;
  assert.equal(fixture.active, 0);
  assert.equal(result.execution.timedOut, false);
  assert.ok(result.destinations.some(({ weather }) => weather.status === "failure"));
});

test("cost comparison declines incompatible journey scopes, currencies, and partial total pricing", () => {
  function budget(direction, currency, coverage, amount) {
    const complete = coverage === "complete";
    return { status: "success", data: { details: {
      currency, travellerCount: 2, candidates: [{ id: "fixture", direction, nights: 1, pricingCoverage: coverage,
        totalMinor: complete ? amount : null, knownSubtotalMinor: amount, feasibility: complete ? "budget_not_set" : "unknown",
        breakdown: [{ category: "intercity_transport", amountMinor: amount, complete: true, priceType: "user_provided" }],
      }],
    } } };
  }
  const result = (first, second) => compareEvidence([{ results: { budget: first } }, { results: { budget: second } }], request);
  const left = budget("one_way", "INR", "complete", 0);
  const partial = result(left, budget("one_way", "INR", "partial", 55000));
  assert.equal(partial.destinations[0].budget.selected.totalMinor, 0);
  assert.equal(partial.destinations[1].budget.selected.totalMinor, null);
  assert.equal(partial.differences.costs.components[0].deltaMinor, 55000);
  assert.equal(partial.differences.costs.totalDeltaMinor, null);
  assert.equal(partial.recommendation.status, "no_clear_winner");
  for (const right of [budget("return", "INR", "complete", 100), budget("one_way", "USD", "complete", 100)]) {
    assert.equal(result(left, right).differences.costs.totalDeltaMinor, null);
    assert.deepEqual(result(left, right).differences.costs.components, []);
  }
});

test("weather preferences apply only to matching dated forecasts, never to climate or missing dates", () => {
  const weather = (entries) => ({ status: "partial", data: { days: entries.map(([date, kind, description]) =>
    ({ date, kind, description, temperatureMinC: 10, temperatureMaxC: 20 })) } });
  const rainy = dates.map((date) => [date, "forecast", "heavy rain"]);
  const clear = dates.map((date) => [date, "forecast", "clear sky"]);
  const result = (entries) => compareEvidence([{ results: { weather: weather(rainy) } }, { results: { weather: weather(entries) } }],
    { ...request, priority: "weather", weatherPreference: "less_rain" });
  const unequal = result([clear[0], [endDate, "climate_estimate", "clear sky"]]);
  assert.deepEqual(unequal.differences.weather.matchedForecastDates, [startDate]);
  assert.deepEqual(unequal.destinations[1].weather.missingForecastDates, [endDate]);
  assert.equal(unequal.destinations[1].weather.days[1].rainIndicator, null);
  assert.equal(unequal.recommendation.destinationId, null);
  assert.equal(result(clear).recommendation.destinationId, "b");
});

test("event recommendations require comparable successful inventories and an explicit interest match", () => {
  const inventory = source("Ticketmaster", "discovery");
  const a = { status: "success", sources: [inventory], data: { events: [{ name: "Museum evening", date: startDate, source: inventory }] } };
  function result(status, sources, interests = request.preferences.interests) {
    return compareEvidence([{ results: { events: a } }, { results: { events: { status, sources } } }],
      { ...request, priority: "events", preferences: { interests } });
  }
  assert.equal(result("empty", [inventory]).recommendation.destinationId, "a");
  assert.equal(result("empty", [inventory], ["jazz"]).recommendation.destinationId, null);
  assert.equal(result("failure", [inventory]).differences.events.equivalent, false);
  assert.equal(result("empty", [source("MaestroMap", "local_events")]).recommendation.destinationId, null);
});

test("the legacy comparison API retains its attraction fields without requesting a Gemini model", async (t) => {
  settings(t);
  const placesApi = t.mock.method(axios, "get", async (url) => {
    assert.match(url, /nearbysearch/);
    return { data: { status: "OK", results: [{ place_id: "fixture-place", name: "Fixture landmark", rating: 4.8, user_ratings_total: 121 }] } };
  });
  t.mock.method(axios, "post", () => assert.fail("Unexpected provider POST"));
  const api = await listen(t, createApp({ rateStore: async () => 1 }));
  const legacy = {
    destination1: { name: "Seaside", lat: 0, lon: 0 }, destination2: { name: "Hillside", lat: 10, lon: 10 }, travelType: "family",
  };
  const response = await post(api, "/trip/plan-trip", legacy, bearer());
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(result.scope, "attractions_only");
  assert.equal(result.plan.destination1_analysis.attractions[0].name, "Fixture landmark");
  assert.equal(result.plan.recommendation.recommended_destination, "No recommendation");
  assert.equal(placesApi.mock.callCount(), 6);
});
