import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import axios from "axios";
import { createApp } from "../app.js";
import { getMaps } from "../agents/MapAgent.js";
import { getWeather } from "../agents/Weather.js";
import { getEvents } from "../agents/Events.js";
import { readProviders, readUpstreamLimits } from "../config/providers.js";
import Event from "../models/Event.js";
import Itinerary from "../models/Itinerary.js";
import RateBucket from "../models/RateBucket.js";
import { resolveLocation } from "../services/location.js";
import { searchOpenTripMap } from "../services/openTripMap.js";
import { providerHttp } from "../utils/providerHttp.js";
import { bearer, listen, post, setEnv, signingFixture, userA, userB } from "../test-support/http.js";

const at = "2026-09-01T20:00:00.000Z";
const dates = ["2026-09-02", "2026-09-03", "2026-09-04"];
const [startDate, , endDate] = dates;
const origin = { name: "Origin", coordinates: { latitude: 0, longitude: 0 } };
const destination = { name: "Destination", coordinates: { latitude: 0.2, longitude: 0.1 } };
const now = () => Date.parse(at);

const forecast = (days) => ({ timezone: "Asia/Kolkata", daily: {
  time: days, temperature_2m_min: days.map((_, index) => index === 1 ? null : 19),
  temperature_2m_max: days.map(() => 26), weather_code: days.map(() => 61),
} });
const orsResponse = (distance = 24236.3) => ({
  summary: { distance, duration: 852.4 }, geometry: "??_pR_pR",
});

test("legacy provider configuration is the default, zero-cost configuration is deliberate", () => {
  assert.deepEqual(readProviders({}), { profile: "legacy", zeroCost: false, weather: "open_weather", geocoding: "open_weather", routing: "google" });
  assert.equal(readUpstreamLimits({}), null);
  const profile = { TRAVEL_PROVIDER_PROFILE: "zero_cost", GEOCODING_PROVIDER: "open_weather" };
  assert.deepEqual(readProviders(profile), {
    profile: "zero_cost", zeroCost: true, weather: "open_meteo", geocoding: "open_weather", routing: "openrouteservice",
  });
  assert.deepEqual(readUpstreamLimits({ ...profile, PROVIDER_LIMITS: '{"gemini":[1,2,1]}' }).gemini, [1, 2, 1]);
  assert.throws(() => readProviders({ ...profile, ROUTING_PROVIDER: "google" }), /requires Open-Meteo/);
  assert.throws(() => readUpstreamLimits({ ...profile, PROVIDER_LIMITS: '{"email":[0,1,1]}' }), /PROVIDER_LIMITS/);
});

test("Open-Meteo geocoding preserves zero, bounds coordinates and rejects ambiguous names", async (t) => {
  const rows = [
    { name: "City", country_code: "IN", country: "India", admin1: "Delhi", latitude: 0, longitude: 0 },
    { name: "City", country_code: "US", country: "United States", latitude: 10, longitude: 10 },
  ];
  const get = t.mock.fn(async (_url, { params }) => {
    assert.equal(params.name, "City");
    return { data: { results: rows } };
  });
  const lookup = (place) => resolveLocation(place, { provider: "open_meteo", http: { get } });
  assert.equal((await lookup("City")).status, "ambiguous");
  const qualified = await lookup("City, Delhi, IN");
  assert.equal(qualified.status, "resolved");
  assert.deepEqual(qualified.location.coordinates, { latitude: 0, longitude: 0 });
  assert.match(qualified.location.source.provider, /GeoNames/);
  assert.equal((await lookup(origin)).location.coordinates.longitude, 0);
  assert.equal((await lookup({ ...origin, coordinates: { latitude: 91, longitude: 0 } })).reason.code, "location_invalid");
  assert.equal(get.mock.callCount(), 2);
  const ambiguous = await lookup("City");
  rows[0].latitude = 91;
  assert.equal((await lookup("City, IN")).reason.code, "provider_failure");
  const local = t.mock.fn();
  const events = await getEvents({ destination: "City", startDate, endDate }, {
    resolution: ambiguous,
    getKey: () => "fixture-ticketmaster", findLocal: local,
  });
  assert.equal(events.status, "failure");
  assert.equal(local.mock.callCount(), 0);
});

test("Open-Meteo uses the destination date, skips null days and avoids forecasts outside the horizon", async (t) => {
  const get = t.mock.fn(async (_url, { params }) => {
    assert.equal(params.latitude, 0);
    assert.equal(params.timezone, "Asia/Kolkata");
    return { data: forecast(dates) };
  });
  const options = { provider: "open_meteo", http: { get }, now };
  const input = { destination: origin, startDate, endDate, timeZone: "Asia/Kolkata" };
  const result = await getWeather(input, options);
  assert.equal(result.status, "partial");
  assert.deepEqual(result.data.days.map(({ date, kind }) => [date, kind]), [[startDate, "forecast"], [endDate, "forecast"]]);
  assert.equal(result.data.days[0].forecastForAt, "2026-09-01T18:30:00.000Z");
  assert.match(result.warnings.join(" "), /CC BY 4\.0/);
  const future = await getWeather({ ...input, startDate: "2026-11-01", endDate: "2026-11-10" }, options);
  assert.equal(future.status, "empty");
  assert.equal(future.reason.code, "outside_forecast_horizon");
  assert.equal(get.mock.callCount(), 1);
  const malformed = await getWeather(input, { ...options, http: { get: async () => ({ data: forecast(dates).daily }) } });
  assert.equal(malformed.status, "failure");
});

test("ORS normalizes routes and geometry, distinguishes malformed responses, and never substitutes for transit", async (t) => {
  setEnv(t, { ORS_API_KEY: "fixture-ors" });
  const send = t.mock.fn(async (url, body) => {
    assert.ok(url.endsWith("/driving-car/json"));
    assert.deepEqual(body.coordinates, [[0, 0], [0.1, 0.2]]);
    assert.equal(body.alternative_routes.target_count, 2);
    return { data: { routes: [orsResponse(), { ...orsResponse(32100), geometry: "??_qR_qR" }] } };
  });
  const options = { provider: "openrouteservice", http: { post: send } };
  const args = { origin, destination, transportMode: "DRIVE" };
  const result = await getMaps(args, options);
  assert.deepEqual(result.data.alternatives.map(({ distanceMeters, durationSeconds, geometry }) =>
    [distanceMeters, durationSeconds, geometry.value]), [[24236, 852.4, "??_pR_pR"], [32100, 852.4, "??_qR_qR"]]);
  assert.equal(new Set(result.data.alternatives.map(({ id }) => id)).size, 2);
  assert.match(result.assumptions[0], /OpenStreetMap/);
  const unsupported = await getMaps({ ...args, transportMode: "TRANSIT" }, options);
  assert.equal(unsupported.reason.code, "transport_mode_unavailable");
  assert.equal(send.mock.callCount(), 1);
  const malformed = await getMaps(args, { ...options, http: { post: async () => ({ data: { routes: [orsResponse(-1)] } }) } });
  assert.equal(malformed.status, "failure");
});

function mockQuota(t, shouldReject = () => false) {
  const calls = [];
  t.mock.method(RateBucket, "init", async () => {});
  t.mock.method(RateBucket.collection, "findOneAndUpdate", async ({ _id }, pipeline) => {
    const scope = _id.slice("upstream:".length);
    calls.push(scope);
    if (shouldReject(scope)) return { leases: [] };
    return { leases: pipeline[2].$set.leases.$cond[1].$concatArrays[1] };
  });
  const release = t.mock.method(RateBucket.collection, "updateOne", async () => {});
  return { calls, release };
}

function settings(t, extra = {}) {
  setEnv(t, {
    TRAVEL_PROVIDER_PROFILE: "zero_cost", GEOCODING_PROVIDER: undefined, WEATHER_PROVIDER: undefined,
    ROUTING_PROVIDER: undefined, PROVIDER_LIMITS: undefined, ITINERARY_AI_MODE: "deterministic",
    ITINERARY_PLACES_DISCOVERY: "disabled", JWT_SECRET: signingFixture, PROVIDER_TIMEOUT_MS: 5000,
    ORS_API_KEY: "fixture-ors", TICKETMASTER_API_KEY: "fixture-ticketmaster", ...extra,
  });
}

test("Open-Meteo coalesces only concurrent identical calls, survives one caller aborting, and cancels expired calls", async (t) => {
  settings(t, { PROVIDER_TIMEOUT_MS: 75 });
  const { calls, release } = mockQuota(t);
  let wasAborted = false;
  const get = t.mock.method(axios, "get", async (_url, { signal, params }) => {
    signal.addEventListener("abort", () => { wasAborted = true; });
    await delay(params.slow ? 2000 : 10, null, { signal });
    return { data: {} };
  });
  const url = "https://api.open-meteo.com/v1/forecast";
  const cancel = new AbortController();
  const first = providerHttp.get(url, { params: { latitude: 0 }, signal: cancel.signal });
  const second = providerHttp.get(url, { params: { latitude: 0 } });
  cancel.abort();
  await assert.rejects(first, { code: "provider_timeout" });
  await second;
  assert.equal(get.mock.callCount(), 1);
  assert.equal(wasAborted, false);
  await assert.rejects(providerHttp.get(url, { params: { slow: true } }), { code: "provider_timeout" });
  assert.equal(wasAborted, true);
  await delay(10);
  assert.deepEqual(calls, ["open_meteo", "open_meteo"]);
  assert.equal(release.mock.callCount(), 2);
});

test("OpenTripMap enrichment is bounded, preserves listings when details fail and suppresses unverified preview images", async (t) => {
  settings(t);
  let active = 0;
  let peak = 0;
  let detailCalls = 0;
  const get = async (url) => {
    if (url.endsWith("/radius")) return { data: { features: Array.from({ length: 6 }, (_, id) => ({
      properties: { xid: "place" + id, name: "Fixture attraction " + id, dist: id }, geometry: { coordinates: [0, id] },
    })) } };
    detailCalls++;
    peak = Math.max(peak, ++active);
    await delay(5);
    active--;
    if (url.endsWith("place0")) throw new Error("unavailable detail");
    return { data: { address: { city: "Fixture city" }, preview: { source: "https://example.test/fixture-image" } } };
  };
  const options = { key: () => "fixture-otm", http: { get } };
  const rows = await searchOpenTripMap({ lat: 0, lon: 0, enrich: true }, options);
  assert.equal(detailCalls, 4);
  assert.equal(peak, 2);
  assert.equal(rows.length, 6);
  assert.ok(rows.every((row) => row.image === undefined && row.attribution.includes("OpenStreetMap")));
  assert.equal(rows[0].name, "Fixture attraction 0");
  const base = await searchOpenTripMap({ lat: 0, lon: 0, limit: 3 }, options);
  assert.equal(base.length, 3);
  assert.equal(detailCalls, 4);
});

test("zero-cost planner and comparison share provider admission in direct and MCP modes, preserve partial results, and save without refetching", async (t) => {
  settings(t, { TRIP_PLANNER_EXECUTION: "direct" });
  let quotaRejected = false;
  const { calls } = mockQuota(t, (scope) => quotaRejected && scope === "openrouteservice");
  const offsets = [1, 2, 3].map((n) => new Date(Date.now() + 86400000 * n).toISOString().slice(0, 10));
  const places = new Map([["Origin", [0, 0]], ["Destination", [0.2, 0.1]], ["Other", [0.4, 0.2]]]);
  const get = t.mock.method(axios, "get", async (url, { params }) => {
    if (url.endsWith("/search")) {
      const [latitude, longitude] = places.get(params.name);
      return { data: { results: [{ name: params.name, country_code: "IN", latitude, longitude }] } };
    }
    if (url.endsWith("/forecast")) return { data: forecast(offsets) };
    assert.ok(url.endsWith("/events.json"));
    return { data: { _embedded: { events: [{
      id: "fixture", name: "Fixture listing", dates: { start: { localDate: offsets[0] } },
    }] } } };
  });
  const send = t.mock.method(axios, "post", async (url) => {
    assert.ok(url.startsWith("https://api.heigit.org/openrouteservice/v2/directions/"));
    return { data: { routes: [orsResponse()] } };
  });
  const noEvents = { sort: () => noEvents, limit: () => noEvents, maxTimeMS: () => noEvents, setOptions: async () => [] };
  t.mock.method(Event, "find", () => noEvents);
  const saved = new Map();
  t.mock.method(Itinerary, "create", async (row) => { saved.set(row._id, row); });
  t.mock.method(Itinerary, "findOne", async ({ _id, user }) => saved.get(_id)?.user === user ? saved.get(_id) : null);
  const userAdmission = t.mock.fn(async () => 1);
  const root = await listen(t, createApp({ rateStore: userAdmission }));
  const shared = { origin: { name: "Origin" }, startDate: offsets[0], endDate: offsets[2], travellerCount: 2,
    transportModes: ["DRIVE"], currency: "INR" };
  const trip = { ...shared, destination: { name: "Destination" }, timeZone: "Asia/Kolkata",
    budgetOptions: { journeyDirection: "one_way", lodgingNotNeeded: true } };
  const endpoint = "/trip/plan?view=planner&snapshot=1";
  let baseline;
  for (const mode of ["direct", "mcp"]) {
    process.env.TRIP_PLANNER_EXECUTION = mode;
    calls.length = 0;
    const response = await post(root, endpoint, trip, bearer(mode === "direct" ? userA : userB));
    const plan = await response.json();
    assert.equal(response.status, 200, JSON.stringify(plan));
    assert.equal(plan.planner.execution.protocolVersion, mode === "mcp" ? "2026-07-28" : null);
    assert.equal(plan.planner.execution.mcpInvocations, mode === "mcp" ? 4 : 0);
    assert.deepEqual(calls.sort(), ["open_meteo", "open_meteo", "open_meteo", "openrouteservice", "ticketmaster"]);
    assert.equal(plan.snapshot.results.events.reason.code, "listing_retention");
    assert.equal(plan.planner.travelEvidence.events.data.events[0].name, "Fixture listing");
    assert.equal(plan.snapshot.results.budget.data?.details.candidates[0]?.totalMinor ?? null, null);
    const comparable = plan.snapshot.results.maps.data.alternatives.map(({ id, distanceMeters }) => [id, distanceMeters]);
    if (mode === "direct") baseline = comparable;
    else assert.deepEqual(comparable, baseline);
    const count = get.mock.callCount() + send.mock.callCount();
    const savedResponse = await post(root, "/itinerary/save-plan", { snapshot: plan.snapshot, idempotencyKey: randomUUID() }, bearer());
    assert.equal(savedResponse.status, 201);
    const { id } = await savedResponse.json();
    const reopen = await fetch(root + "/itinerary/" + id, { headers: { Authorization: bearer() } });
    assert.equal(reopen.status, 200);
    assert.deepEqual((await reopen.json()).snapshot, plan.snapshot);
    assert.equal(get.mock.callCount() + send.mock.callCount(), count);
  }
  calls.length = 0;
  const compared = await post(root, "/trip/compare", { ...shared,
    destinations: [{ location: { name: "Destination" } }, { location: { name: "Other" } }] }, bearer());
  assert.equal(compared.status, 200);
  assert.equal((await compared.json()).comparison.execution.mcpInvocations, 8);
  assert.equal(userAdmission.mock.calls.at(-1).arguments.at(-1).weight, 2);
  assert.deepEqual(calls.sort(), [
    "open_meteo", "open_meteo", "open_meteo", "open_meteo", "open_meteo",
    "openrouteservice", "openrouteservice", "ticketmaster", "ticketmaster",
  ]);
  quotaRejected = true;
  const count = send.mock.callCount();
  const partial = await (await post(root, endpoint, trip, bearer())).json();
  assert.equal(partial.partial, true);
  assert.equal(partial.snapshot.results.maps.reason.code, "provider_quota_exhausted");
  assert.equal(send.mock.callCount(), count);
});

test("the undated itinerary accepts a typed place in the zero-cost profile and excludes source-restricted visits when saved", async (t) => {
  settings(t, { OPENTRIP_API_KEY: "fixture-otm" });
  const { calls } = mockQuota(t);
  t.mock.method(axios, "get", async (url) => ({ data: url.endsWith("/search")
    ? { results: [{ name: "City", country_code: "IN", latitude: 0, longitude: 0 }] }
    : { features: [{ properties: { name: "Fixture museum", xid: "fixture_id" }, geometry: { coordinates: [0, 0] } }] }
  }));
  const saved = t.mock.method(Itinerary, "create", async () => ({ _id: userA }));
  const root = await listen(t, createApp({ rateStore: async () => 1 }));
  const result = await post(root, "/itinerary/generate", { destination: { name: "City, IN" }, days: 1 }, bearer());
  assert.equal(result.status, 200);
  const plan = await result.json();
  assert.equal(plan.itinerary[0].morning_visits[0].source.provider, "OpenTripMap");
  assert.match(plan.attribution, /OpenStreetMap/);
  assert.deepEqual(calls, ["open_meteo", "opentripmap"]);
  const response = await post(root, "/itinerary/save", { destinationName: "City", itineraryData: plan.itinerary }, bearer());
  assert.equal(response.status, 201);
  assert.deepEqual(saved.mock.calls[0].arguments[0].itineraryData[0].morning_visits, []);
});
