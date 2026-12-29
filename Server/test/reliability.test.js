import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { createApp } from "../app.js";
import { placePhotoPath } from "../agents/PlacePhoto.js";
import Event from "../models/Event.js";
import { bearer, listen, post, setEnv, signingFixture } from "../test-support/http.js";

const draft = { origin: "A", destination: "B", startDate: "2027-01-01", endDate: "2027-01-02" };

function eventQuery(completion) {
  const query = { sort: () => query, limit: () => query, maxTimeMS: () => query, setOptions: completion };
  return query;
}

test("orchestrated provider timeouts abort active upstream requests and keep successful results", async (t) => {
  setEnv(t, {
    JWT_SECRET: signingFixture, GOOGLE_MAPS_API_KEY: "maps-fixture", OPENWEATHER_API_KEY: "weather-fixture",
    TICKETMASTER_API_KEY: undefined, PROVIDER_TIMEOUT_MS: 100,
  });
  let abortObserved = false;
  t.mock.method(Event, "find", () => eventQuery(async () => [{ name: "Local event", startDate: new Date(draft.startDate) }]));
  t.mock.method(axios, "get", (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => { abortObserved = true; reject(signal.reason); }, { once: true });
  }));
  t.mock.method(axios, "post", async () => ({ data: { routes: [
    { distanceMeters: 10000, duration: "600s" }, { distanceMeters: 15000, duration: "900s" },
  ] } }));
  const base = await listen(t, createApp({ rateStore: async () => 1 }));
  const response = await post(base, "/trip/plan", draft, bearer());
  assert.equal(response.status, 200);
  assert.equal(abortObserved, true);
  const body = await response.json();
  assert.equal(body.partial, true);
  assert.equal(body.tripPlan.agentStatuses.weather.code, "provider_timeout");
  assert.equal(body.tripPlan.agents.events[0].name, "Local event");
  assert.equal(body.tripPlan.agents.map.length, 2);
  assert.equal(body.tripPlan.estimatedCost, 120);
});

test("an all-failed plan has a failure status and carries safe agent statuses", async (t) => {
  setEnv(t, { JWT_SECRET: signingFixture, GOOGLE_MAPS_API_KEY: undefined, OPENWEATHER_API_KEY: undefined, TICKETMASTER_API_KEY: undefined });
  t.mock.method(Event, "find", () => eventQuery(async () => { throw new Error("private database diagnostic"); }));
  const base = await listen(t, createApp({ rateStore: async () => 1 }));
  const response = await post(base, "/trip/plan", draft, bearer());
  assert.equal(response.status, 502);
  const body = await response.json();
  assert.equal(body.success, false);
  assert.equal(body.agentStatuses.weather.code, "configuration_missing");
  assert.equal(body.agentStatuses.events.code, "provider_failure");
  assert.doesNotMatch(JSON.stringify(body), /private database diagnostic/);
});

test("a successful empty plan carries no estimated fare and no failed agent status", async (t) => {
  setEnv(t, { JWT_SECRET: signingFixture, GOOGLE_MAPS_API_KEY: "maps-fixture", OPENWEATHER_API_KEY: "weather-fixture", TICKETMASTER_API_KEY: undefined });
  t.mock.method(Event, "find", () => eventQuery(async () => []));
  t.mock.method(axios, "get", async () => ({ data: [] }));
  t.mock.method(axios, "post", async () => ({ data: {} }));
  const base = await listen(t, createApp({ rateStore: async () => 1 }));
  const response = await post(base, "/trip/plan", draft, bearer());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.partial, false);
  assert.equal(body.tripPlan.estimatedCost, null);
  assert.deepEqual(body.tripPlan.agents, { map: [], weather: null, events: [] });
});

test("empty flight quotes and provider failure have different HTTP outcomes", async (t) => {
  setEnv(t, { JWT_SECRET: signingFixture, TRAVELPAYOUTS_TOKEN: "flight-fixture" });
  let fails = false;
  t.mock.method(axios, "get", async () => {
    if (fails) throw { response: { data: "unredacted provider payload" } };
    return { data: { success: true, data: {} } };
  });
  const base = await listen(t, createApp({ rateStore: async () => 1 }));
  const query = { source: "AAA", destination: "BBB" };
  const empty = await post(base, "/trip/test-flight", query, bearer());
  assert.equal(empty.status, 200);
  assert.equal((await empty.json()).price, null);
  fails = true;
  const failure = await post(base, "/trip/test-flight", query, bearer());
  assert.equal(failure.status, 502);
  const error = await failure.json();
  assert.equal(error.code, "provider_failure");
  assert.doesNotMatch(JSON.stringify(error), /unredacted provider payload|flight-fixture/);
});

test("Places provider failure in a successful HTTP envelope stays a failure", async (t) => {
  setEnv(t, { JWT_SECRET: signingFixture, GOOGLE_MAPS_API_KEY: "maps-fixture" });
  t.mock.method(axios, "get", async () => ({ data: { status: "REQUEST_DENIED", results: [], error_message: "private provider message" } }));
  const base = await listen(t, createApp({ rateStore: async () => 1 }));
  const response = await post(base, "/trip/googleplaces", { destination: { lat: 0, lon: 0 } }, bearer());
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /private provider message/);
});

test("photo capability expires and a valid link cannot proxy an off-domain redirect", async (t) => {
  setEnv(t, { JWT_SECRET: signingFixture, GOOGLE_MAPS_API_KEY: "maps-fixture", PHOTO_TTL_SECONDS: 30 });
  const clock = Date.now();
  const now = t.mock.method(Date, "now", () => clock);
  const photo = placePhotoPath("reference");
  const get = t.mock.method(axios, "get", async () => ({
    status: 302, headers: { location: "https://example.com/cannot-proxy" },
  }));
  const base = await listen(t, createApp({ rateStore: async () => 1 }));
  const redirected = await fetch(base + photo);
  assert.equal(redirected.status, 502);
  assert.equal(redirected.headers.get("Location"), null);
  assert.equal(get.mock.callCount(), 1);
  now.mock.mockImplementation(() => clock + 30000);
  assert.equal((await fetch(base + photo)).status, 403);
  assert.equal(get.mock.callCount(), 1);
});
