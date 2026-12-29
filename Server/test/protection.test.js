import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { createApp } from "../app.js";
import { createRateLimiter } from "../middlewares/rateLimit.js";
import { readRatePolicies } from "../config/protection.js";
import Itinerary from "../models/Itinerary.js";
import Event from "../models/Event.js";
import { bearer, listen, post, setEnv, signingFixture, userA, userB } from "../test-support/http.js";

const draft = { origin: "A", destination: "B", startDate: "2027-01-01", endDate: "2027-01-03" };
const openTestApp = async (t, options = {}) => {
  setEnv(t, { JWT_SECRET: signingFixture });
  return listen(t, createApp({ rateStore: async () => 1, ...options }));
};

test("missing, invalid, expired and malformed-subject tokens share a safe 401", async (t) => {
  const base = await openTestApp(t);
  const restrictions = [null, "Bearer broken", bearer(userA, -1), bearer("wrong-id"), "Bearer" + bearer().slice(7)];
  for (const authorization of restrictions) {
    const response = await post(base, "/trip/plan", draft, authorization);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("WWW-Authenticate"), "Bearer");
    assert.equal((await response.json()).code, "authentication_required");
  }
});

test("provider routes reject anonymous requests before provider execution", async (t) => {
  const get = t.mock.method(axios, "get", () => assert.fail("Provider GET executed"));
  const send = t.mock.method(axios, "post", () => assert.fail("Provider POST executed"));
  const base = await openTestApp(t);
  for (const path of ["/plan", "/weather", "/events", "/find", "/topplaces", "/opentripplaces",
    "/googleplaces", "/city-code", "/top-hotel-price-range", "/plan-trip", "/test-flight"]) {
    assert.equal((await post(base, "/trip" + path, {})).status, 401, path);
  }
  assert.equal((await post(base, "/itinerary/generate", {})).status, 401);
  assert.equal(get.mock.callCount() + send.mock.callCount(), 0);
});

test("public event writes are removed even with a regular account JWT", async (t) => {
  const write = t.mock.method(Event, "create", () => assert.fail("Unexpected event write"));
  const base = await openTestApp(t);
  assert.equal((await post(base, "/myApi", { name: "Event" })).status, 405);
  assert.equal((await post(base, "/myApi", { name: "Event", role: "admin" }, bearer())).status, 405);
  assert.equal(write.mock.callCount(), 0);
});

test("saved itinerary reads, deletes and writes derive ownership from the JWT", async (t) => {
  const tripId = "65a000000000000000000080";
  const row = { _id: tripId, user: userA, destinationName: "Test" };
  const ownershipQuery = ({ _id, user }) => _id === tripId && user === userA ? row : null;
  const find = t.mock.method(Itinerary, "findOne", ownershipQuery);
  const remove = t.mock.method(Itinerary, "findOneAndDelete", ownershipQuery);
  const create = t.mock.method(Itinerary, "create", async (value) => value);
  const base = await openTestApp(t);
  const url = base + "/itinerary/" + tripId;
  assert.equal((await fetch(url, { headers: { Authorization: bearer(userB) } })).status, 404);
  assert.equal((await fetch(url, { method: "DELETE", headers: { Authorization: bearer(userB) } })).status, 404);
  assert.equal((await fetch(url, { headers: { Authorization: bearer(userA) } })).status, 200);
  assert.equal((await fetch(url, { method: "DELETE", headers: { Authorization: bearer(userA) } })).status, 200);
  assert.equal(find.mock.callCount(), 2);
  assert.equal(remove.mock.callCount(), 2);
  const data = { destinationName: "Test", itineraryData: [{ day_number: 1 }] };
  assert.equal((await post(base, "/itinerary/save", { ...data, user: userB }, bearer())).status, 400);
  assert.equal((await post(base, "/itinerary/save", data, bearer())).status, 201);
  assert.equal(create.mock.calls[0].arguments[0].user, userA);
});

test("validation rejects malformed dates, reversed dates and excessive input before providers", async (t) => {
  const get = t.mock.method(axios, "get", () => assert.fail("Unexpected provider call"));
  const send = t.mock.method(axios, "post", () => assert.fail("Unexpected provider call"));
  const base = await openTestApp(t);
  for (const body of [
    { ...draft, startDate: "2027-02-29" }, { ...draft, endDate: "2026-12-31" },
    { ...draft, endDate: "2027-04-01" }, { ...draft, destination: { city: "B" } },
  ]) {
    const response = await post(base, "/trip/plan", body, bearer());
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "validation_error");
  }
  for (const [path, body] of [
    ["/trip/googleplaces", { destination: { lat: 91, lon: 0 } }],
    ["/trip/googleplaces", { destination: { lat: 0, lon: 0 }, radius: 50001 }],
    ["/trip/opentripplaces", { destination: { lat: 0, lon: 0 }, limit: 101 }],
    ["/itinerary/generate", { destination: { name: "Zero", lat: 0, lng: 0 }, days: 8 }],
    ["/trip/find", { origin: "A", destination: "B", travelMode: "BOAT" }],
    ["/auth/signin", { email: { value: "a" }, password: "pass" }],
  ]) assert.equal((await post(base, path, body, bearer())).status, 400, path);

  const large = await post(base, "/trip/plan", { ...draft, destination: "x".repeat(33000) }, bearer());
  assert.equal(large.status, 413);
  assert.equal((await large.json()).code, "body_too_large");
  assert.equal(get.mock.callCount() + send.mock.callCount(), 0);
});

test("zero-valued coordinates reach the provider and successful empty results are preserved", async (t) => {
  setEnv(t, { GOOGLE_MAPS_API_KEY: "maps-fixture" });
  const get = t.mock.method(axios, "get", async (url, options) => {
    assert.equal(options.params.location, "0,0");
    assert.ok(options.signal instanceof AbortSignal);
    return { data: { status: "ZERO_RESULTS", results: [] } };
  });
  const base = await openTestApp(t);
  const response = await post(base, "/trip/googleplaces", { destination: { lat: 0, lon: 0 } }, bearer());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), []);
  assert.equal(get.mock.callCount(), 1);
});

test("public event city filtering treats metacharacters literally and bounds results", async (t) => {
  const sequence = {
    sort: () => sequence,
    limit: (value) => { assert.equal(value, 5); return sequence; },
    maxTimeMS: () => sequence,
    setOptions: () => Promise.resolve([]),
  };
  const find = t.mock.method(Event, "find", (query) => {
    assert.equal(query["venue.city"].test("Madrid"), false);
    assert.equal(query["venue.city"].test(".*"), true);
    return sequence;
  });
  const base = await openTestApp(t);
  assert.equal((await fetch(base + "/myApi/events?city=.*&limit=5")).status, 200);
  assert.equal((await fetch(base + "/myApi/events?limit=101")).status, 400);
  assert.equal(find.mock.callCount(), 1);
});

test("limits reset by window, ignore forged forwarding headers, and separate user budgets", async (t) => {
  const counts = new Map();
  const consume = async ({ key }) => {
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count;
  };
  let clock = 500;
  const ratePolicies = readRatePolicies({
    RATE_LIMIT_WINDOW_SECONDS: "1", RATE_LIMIT_AUTH_MAX: "1", RATE_LIMIT_PROVIDER_MAX: "1",
  });
  const base = await openTestApp(t, { rateStore: consume, ratePolicies, rateClock: () => clock });
  const verify = (ip) => fetch(base + "/auth/verify-email", { headers: { "X-Forwarded-For": ip } });
  assert.equal((await verify("192.0.2.1")).status, 400);
  const limited = await verify("192.0.2.2");
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("Retry-After"), "1");
  assert.equal((await limited.json()).retryAfter, 1);
  assert.equal((await post(base, "/trip/plan", {}, bearer(userA))).status, 400);
  assert.equal((await post(base, "/trip/plan", {}, bearer(userA))).status, 429);
  assert.equal((await post(base, "/trip/plan", {}, bearer(userB))).status, 400);
  clock = 1000;
  assert.equal((await verify("192.0.2.3")).status, 400);
  assert.equal((await post(base, "/trip/plan", {}, bearer(userA))).status, 400);
});

test("limiter storage failures fail closed with a sanitized response", async (t) => {
  const base = await openTestApp(t, { rateStore: async () => { throw new Error("private storage details"); } });
  const response = await post(base, "/trip/plan", draft, bearer());
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.code, "rate_limit_unavailable");
  assert.doesNotMatch(JSON.stringify(body), /private storage details/);
});

test("IPv4-mapped IPv6 and IPv4 peers share one public bucket", async () => {
  const keys = [];
  const limit = createRateLimiter(readRatePolicies({}), {
    consume: async ({ key }) => { keys.push(key); return 1; },
    now: () => 1000,
  })("public");
  await limit({ ip: "127.0.0.1" }, {}, () => {});
  await limit({ ip: "::ffff:127.0.0.1" }, {}, () => {});
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
});
