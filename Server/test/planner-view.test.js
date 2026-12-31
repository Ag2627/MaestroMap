import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { createApp } from "../app.js";
import Event from "../models/Event.js";
import { plannerActivity } from "../../Client/src/lib/planner.js";
import { bearer, listen, post, setEnv, signingFixture } from "../test-support/http.js";

const date = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const basic = {
  origin: { name: "Fixture Origin", coordinates: { latitude: 0, longitude: 0 } },
  destination: { name: "Fixture City", coordinates: { latitude: 0, longitude: 1 } },
  startDate: date, endDate: date, currency: "INR", transportModes: ["DRIVE"], travellerCount: 1,
};
const integrated = { ...basic, timeZone: "UTC",
  budgetOptions: { journeyDirection: "one_way", lodgingNotNeeded: true },
  itineraryOptions: { candidates: [{ id: "museum", title: "Fixture museum", kind: "attraction" }] },
};
const route = "/trip/plan?snapshot=1&view=planner";
const authorization = { Authorization: bearer() };

function scenario(t, options = {}) {
  setEnv(t, {
    JWT_SECRET: signingFixture, TRIP_PLANNER_EXECUTION: "direct", PROVIDER_TIMEOUT_MS: 5000,
    OPENWEATHER_API_KEY: "fixture-weather", GOOGLE_MAPS_API_KEY: "fixture-places",
    TICKETMASTER_API_KEY: "fixture-events", GEMINI_API_KEY: undefined,
    ITINERARY_AI_MODE: "assisted", ITINERARY_PLACES_DISCOVERY: "disabled",
  });
  const unavailable = () => { throw new Error("private provider diagnostic"); };
  const get = t.mock.method(axios, "get", async (url) => {
    if (options.failed) unavailable();
    if (url.endsWith("/forecast/daily")) return { data: { list: [{
      dt: Date.parse(date + "T12:00:00Z") / 1000, temp: { min: 10, max: 20 }, weather: [{ description: "Fixture rain" }],
    }] } };
    assert.ok(url.endsWith("/events.json"));
    return { data: options.emptyEvents ? {} : { _embedded: { events: [{
      id: "concert", name: "Fixture concert", dates: { start: { localDate: date } },
      url: "https://events.example.test/concert?ref=private-fixture-token",
    }] } } };
  });
  const send = t.mock.method(axios, "post", async (url) => {
    if (options.failed) unavailable();
    assert.ok(url.endsWith(":computeRoutes"));
    return { data: { routes: [{ distanceMeters: 3000, duration: "400s", polyline: { encodedPolyline: "????" } }] } };
  });
  const query = { sort: () => query, limit: () => query, maxTimeMS: () => query, setOptions: async () => [] };
  t.mock.method(Event, "find", () => query);
  return { get, send };
}

test("protected planner capabilities are policy hints and consume no provider admission", async (t) => {
  const { get, send } = scenario(t);
  const rate = t.mock.fn(async () => 1);
  const root = await listen(t, createApp({ rateStore: rate }));
  const url = root + "/trip/planner-capabilities";
  assert.equal((await fetch(url)).status, 401);
  const first = await fetch(url, { headers: authorization });
  assert.equal(first.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await first.json(), { aiAssistance: false, placesDiscovery: false });
  process.env.GEMINI_API_KEY = "fixture-ai-key";
  process.env.ITINERARY_PLACES_DISCOVERY = "enabled";
  assert.deepEqual(await (await fetch(url, { headers: authorization })).json(), { aiAssistance: true, placesDiscovery: true });
  assert.deepEqual([get.mock.callCount(), send.mock.callCount(), rate.mock.callCount()], [0, 0, 0]);
});

test("optional planner view reports five actual agent statuses and direct versus genuine MCP execution", async (t) => {
  const { get, send } = scenario(t);
  const root = await listen(t, createApp({ rateStore: async () => 1 }));
  for (const mode of ["direct", "mcp"]) {
    process.env.TRIP_PLANNER_EXECUTION = mode;
    const response = await post(root, route, integrated, bearer());
    assert.equal(response.status, 200);
    const plan = await response.json();
    const { planner, snapshot } = plan;
    assert.equal(snapshot.schemaVersion, 2);
    assert.equal(planner.execution.mode, mode);
    assert.equal(planner.execution.runId, snapshot.runId);
    assert.equal(planner.execution.mcpInvocations, mode === "mcp" ? 5 : 0);
    assert.equal(planner.execution.protocolVersion, mode === "mcp" ? "2026-07-28" : null);
    assert.equal(plannerActivity(planner, snapshot.results, integrated).usedMcp, mode === "mcp");
    assert.equal(planner.agents.budget.status, snapshot.results.budget.status);
    assert.equal(planner.agents.itinerary.status, snapshot.results.itinerary.status);
    assert.equal(planner.agents.weather.status, "success");
    assert.equal(planner.routeGeometry[0].id, planner.travelEvidence.maps.data.alternatives[0].id);
    assert.equal(snapshot.results.maps.reason.code, "listing_retention");
    assert.equal(planner.routeGeometry[0].geometry.value, "????");
    assert.deepEqual(planner.eventLinks, ["https://events.example.test/concert"]);
    assert.doesNotMatch(JSON.stringify(planner), /private-fixture-token|fixture-places|startedAt|closed/);
  }
  assert.deepEqual([get.mock.callCount(), send.mock.callCount()], [4, 2]);
});

test("basic plan leaves budget and itinerary unrequested and preserves a successful empty events response", async (t) => {
  scenario(t, { emptyEvents: true });
  const root = await listen(t, createApp({ rateStore: async () => 1 }));
  const plan = await (await post(root, route, basic, bearer())).json();
  assert.equal(plan.planner.agents.budget.status, "not_requested");
  assert.equal(plan.planner.agents.itinerary.status, "not_requested");
  assert.equal(plan.planner.agents.events.status, "empty");
  const unchanged = await (await post(root, "/trip/plan", basic, bearer())).json();
  assert.equal(unchanged.planner, undefined);
  assert.equal(unchanged.snapshot, undefined);
});

test("an all-provider failure includes safe verified planner statuses while keeping the existing error code", async (t) => {
  scenario(t, { failed: true });
  const root = await listen(t, createApp({ rateStore: async () => 1 }));
  const response = await post(root, route, basic, bearer());
  assert.equal(response.status, 502);
  const plan = await response.json();
  assert.equal(plan.code, "provider_failure");
  assert.equal(plan.planner.agents.weather.status, "failure");
  assert.equal(plan.planner.agents.maps.status, "failure");
  assert.equal(plan.planner.agents.events.status, "failure");
  assert.equal(plan.snapshot, undefined);
  assert.doesNotMatch(JSON.stringify(plan), /private provider diagnostic/);
});
