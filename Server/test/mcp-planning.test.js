import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import mongoose from "mongoose";
import { McpServer } from "@modelcontextprotocol/server";
import { createApp } from "../app.js";
import { readTripPlannerExecution } from "../config/env.js";
import { startLocalApp } from "../config/startup.js";
import { createTravelServer } from "../mcp/server.js";
import { openMcpPlan } from "../mcp/planExecution.js";
import { inputContract, outputContract, tools } from "../mcp/contracts.js";
import Event from "../models/Event.js";
import RateBucket from "../models/RateBucket.js";
import serverlessApp from "../server.js";
import { planTripContext } from "../services/planTrip.js";
import { bearer, listen, post, setEnv, signingFixture, userA, userB } from "../test-support/http.js";

const day = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const nextDay = new Date(Date.now() + 172800000).toISOString().slice(0, 10);
const city = { name: "Fixture City", coordinates: { latitude: 0, longitude: 0 } };
const plan = { origin: "Fixture Origin", destination: city, startDate: day, endDate: nextDay, timeZone: "UTC" };
const source = { provider: "Fixture", dataset: "isolated", collectedAt: "2027-01-01T12:00:00.000Z" };
const routeData = { data: { routes: [{ distanceMeters: 1200, duration: "180s", polyline: { encodedPolyline: "????" } }] } };
const forecastData = { data: { list: [{
  dt: Date.parse(day + "T12:00:00Z") / 1000, temp: { min: 8, max: 18 }, weather: [{ description: "Fixture clear" }],
}] } };
const eventsData = { data: { _embedded: { events: [{ name: "Fixture concert", dates: { start: { localDate: day } } }] } } };
const missing = () => { throw new Error("private upstream fixture diagnostic"); };

function settings(t, overrides = {}) {
  setEnv(t, {
    JWT_SECRET: signingFixture, TRIP_PLANNER_EXECUTION: "mcp", PROVIDER_TIMEOUT_MS: 4000,
    OPENWEATHER_API_KEY: "weather-test-credential", GOOGLE_MAPS_API_KEY: "maps-test-credential",
    TICKETMASTER_API_KEY: "events-test-credential", RATE_LIMIT_PROVIDER_MAX: 20, ...overrides,
  });
}

function providers(t, { geo, weather, events, maps, local = async () => [] } = {}) {
  const calls = [];
  t.mock.method(axios, "get", async (url, options) => {
    if (url.endsWith("/direct")) {
      calls.push(["geo", options.params.q]);
      return geo ? geo(options) : { data: [{ name: options.params.q, lat: 0, lon: 0, country: "IN" }] };
    }
    if (url.endsWith("/forecast/daily")) {
      calls.push(["weather", options.params.lat, options.params.lon]);
      return weather ? weather(options) : forecastData;
    }
    assert.ok(url.endsWith("/events.json"), "Unexpected provider request");
    calls.push(["events", options.params.latlong]);
    return events ? events(options) : eventsData;
  });
  t.mock.method(axios, "post", async (_url, body, options) => {
    calls.push(["maps", body.destination]);
    return maps ? maps(body, options) : routeData;
  });
  const query = { sort: () => query, limit: () => query, maxTimeMS: () => query, setOptions: local };
  const db = t.mock.method(Event, "find", () => query);
  return { calls, db };
}

function baseUrl(t, rateStore = async () => 1) {
  return listen(t, createApp({ rateStore }));
}

const names = (calls) => calls.map(([name]) => name).sort();
const succeeded = (response) => assert.equal(response.status, 200);

test("an authenticated plan discovers and invokes all three MCP tools with concurrent independent work", { timeout: 12000 }, async (t) => {
  settings(t);
  const { promise: geoDone, resolve: finishGeo } = Promise.withResolvers();
  const { promise: mapsDone, resolve: finishMaps } = Promise.withResolvers();
  const { promise: mapsStarted, resolve: beginMaps } = Promise.withResolvers();
  const { promise: weatherStarted, resolve: beginWeather } = Promise.withResolvers();
  const { promise: eventsStarted, resolve: beginEvents } = Promise.withResolvers();
  const { promise: dependentDone, resolve: finishDependent } = Promise.withResolvers();
  const { calls, db } = providers(t, {
    geo: () => geoDone,
    maps: () => { beginMaps(); return mapsDone; },
    weather: () => { beginWeather(); return dependentDone.then(() => forecastData); },
    events: () => { beginEvents(); return dependentDone.then(() => eventsData); },
  });
  let admissions = 0;
  const base = await baseUrl(t, async () => ++admissions);
  const pending = post(base, "/trip/plan", { ...plan, destination: city.name }, bearer());
  try {
    await mapsStarted;
    assert.ok(!calls.some(([name]) => name === "weather" || name === "events"));
    finishGeo({ data: [{ name: city.name, lat: 0, lon: 0, country: "IN" }] });
    await Promise.all([weatherStarted, eventsStarted]);
    assert.deepEqual(names(calls), ["events", "geo", "maps", "weather"]);
    assert.ok(calls.some(([name, target]) => name === "maps" && target.address === city.name));
    assert.ok(calls.some(([name, latitude, longitude]) => name === "weather" && latitude === 0 && longitude === 0));
    assert.ok(calls.some(([name, coordinate]) => name === "events" && coordinate === "0,0"));
  } finally {
    finishGeo({ data: [] });
    finishMaps(routeData);
    finishDependent();
  }

  const response = await pending;
  succeeded(response);
  assert.equal(response.headers.get("X-Trip-Execution-Mode"), "mcp");
  assert.match(response.headers.get("X-Trip-Run-Id"), /^[0-9a-f-]{36}$/);
  assert.equal(response.headers.get("X-Trip-Mcp-Protocol"), "2026-07-28");
  assert.equal(response.headers.get("X-Trip-Mcp-Invocations"), "3");
  assert.equal(response.headers.get("X-Trip-Data-Availability"), "available");
  const body = await response.json();
  assert.equal(body.tripPlan.agents.weather.description, "Fixture clear");
  assert.equal(body.tripPlan.agents.events[0].name, "Fixture concert");
  assert.equal(body.tripPlan.agents.map[0].duration, "3 min");
  assert.equal(body.execution, undefined);
  assert.equal(admissions, 1);
  assert.equal(db.mock.callCount(), 0);
  assert.equal((await fetch(base + "/mcp")).status, 404);
});

test("confirmed tool schemas, provenance, measured statuses and safe trace survive the private MCP boundary", async (t) => {
  settings(t);
  const { calls } = providers(t, { geo: () => ({ data: [{ name: "Provider label", lat: 0, lon: 0, country: "IN" }] }) });
  t.mock.method(globalThis, "fetch", () => assert.fail("The virtual MCP endpoint must never use global fetch."));
  const wireArgs = {};
  const context = await planTripContext({ ...plan, destination: city.name }, {
    ownerId: userA,
    openMcp: (options) => openMcpPlan({
      ...options, createServer: ({ services, ...config }) => createTravelServer({
        ...config, services: Object.fromEntries(Object.entries(services).map(([agent, run]) => [agent, (args, options) => {
          wireArgs[agent] = args;
          return run(args, options);
        }])),
      }),
    }),
  });
  assert.deepEqual(wireArgs.weather.destination, city);
  assert.deepEqual(wireArgs.events.destination, city);
  assert.deepEqual(wireArgs.maps.destination, { name: city.name });
  assert.equal(context.locations.destination.name, "Provider label");
  assert.equal(context.results.weather.resolvedDestination.source.dataset, "geocoding");
  assert.deepEqual(context.results.weather.resolvedDestination, context.results.events.resolvedDestination);
  assert.ok(context.warnings.some((warning) => warning.includes("different place name")));
  assert.deepEqual(context.results.weather.data.missingDates, [nextDay]);
  assert.equal(context.results.budget, null);
  assert.equal(context.results.itinerary, null);
  assert.deepEqual(names(calls), ["events", "geo", "maps", "weather"]);
  const trace = context.execution;
  assert.equal(trace.runId, context.runId);
  assert.equal(trace.protocolVersion, "2026-07-28");
  assert.equal(trace.discoveryStatus, "ready");
  assert.deepEqual(trace.discoveredTools.toSorted(), ["generate_itinerary", "get_events", "get_routes", "get_weather", "optimise_budget"]);
  assert.equal(trace.calls.length, 3);
  assert.equal(trace.closed, true);
  assert.equal(trace.calls[0].status, "partial");
  assert.equal(trace.calls[0].code, "incomplete_weather");
  for (const call of trace.calls) {
    assert.ok(call.mcpInvoked && call.durationMs >= 0);
    assert.ok(Date.parse(call.completedAt) >= Date.parse(call.startedAt));
  }
  assert.doesNotMatch(JSON.stringify(trace), new RegExp(
    [userA, signingFixture, city.name, "credential", "Provider label", "Fixture clear", "Fixture concert"].join("|"),
  ));
});

test("default direct and opt-in MCP return equivalent legacy results with the same provider calls", async (t) => {
  settings(t, { TRIP_PLANNER_EXECUTION: undefined, TICKETMASTER_API_KEY: undefined });
  const local = { name: "Fixture local event", startDate: new Date(day), venue: { city: city.name } };
  const { calls, db } = providers(t, { local: async () => [local] });
  const base = await baseUrl(t);
  const request = { ...plan, destination: city.name };
  const direct = await post(base, "/trip/plan", request, bearer());
  succeeded(direct);
  assert.equal(direct.headers.get("X-Trip-Execution-Mode"), "direct");
  assert.equal(direct.headers.get("X-Trip-Mcp-Invocations"), "0");
  assert.equal(direct.headers.get("X-Trip-Mcp-Protocol"), null);
  const directBody = await direct.json();
  const directCalls = calls.splice(0);

  process.env.TRIP_PLANNER_EXECUTION = "mcp";
  const privatePlan = await post(base, "/trip/plan", request, bearer());
  succeeded(privatePlan);
  const privateBody = await privatePlan.json();
  for (const { tripPlan } of [directBody, privateBody]) delete tripPlan.createdAt;
  assert.deepEqual(privateBody, directBody);
  assert.equal(privateBody.tripPlan.agents.events[0].name, local.name);
  assert.deepEqual(names(calls), names(directCalls));
  assert.deepEqual(names(calls), ["geo", "maps", "weather"]);
  assert.equal(db.mock.callCount(), 2);
  assert.equal(privatePlan.headers.get("X-Trip-Mcp-Invocations"), "3");
});

test("both modes authenticate and charge one user quota slot before executing any travel tools", async (t) => {
  settings(t, { RATE_LIMIT_PROVIDER_MAX: 2 });
  const { calls } = providers(t);
  const buckets = new Map();
  const base = await baseUrl(t, async ({ key }) => {
    const next = (buckets.get(key) ?? 0) + 1;
    buckets.set(key, next);
    return next;
  });
  for (const mode of ["direct", "mcp"]) {
    process.env.TRIP_PLANNER_EXECUTION = mode;
    const before = calls.length;
    assert.equal((await post(base, "/trip/plan", plan)).status, 401);
    assert.equal((await post(base, "/trip/plan", { ...plan, mode, ownerId: userB }, bearer())).status, 400);
    assert.equal(calls.length, before);
    succeeded(await post(base, "/trip/plan", plan, bearer()));
    assert.equal((await post(base, "/trip/plan", plan, bearer())).status, 429);
    buckets.clear();
  }
  assert.equal(calls.length, 6);
});

test("concurrent authenticated runs keep different users and travel data isolated", async (t) => {
  settings(t, { RATE_LIMIT_PROVIDER_MAX: 1 });
  const { calls } = providers(t, {
    geo: ({ params }) => ({ data: [{ name: params.q, lat: params.q === "City A" ? 1 : 2, lon: 0 }] }),
    weather: ({ params }) => ({
      data: { list: [{ ...forecastData.data.list[0], weather: [{ description: "Latitude " + params.lat }] }] },
    }),
  });
  const buckets = new Map();
  const base = await baseUrl(t, async ({ key }) => {
    const next = (buckets.get(key) ?? 0) + 1;
    buckets.set(key, next);
    return next;
  });
  const responses = await Promise.all([
    post(base, "/trip/plan", { ...plan, destination: "City A" }, bearer(userA)),
    post(base, "/trip/plan", { ...plan, destination: "City B" }, bearer(userB)),
  ]);
  responses.forEach(succeeded);
  assert.notEqual(responses[0].headers.get("X-Trip-Run-Id"), responses[1].headers.get("X-Trip-Run-Id"));
  const [first, second] = await Promise.all(responses.map((result) => result.json()));
  assert.equal(first.tripPlan.agents.weather.description, "Latitude 1");
  assert.equal(second.tripPlan.agents.weather.description, "Latitude 2");
  assert.equal(buckets.size, 2);
  assert.deepEqual(names(calls), ["events", "events", "geo", "geo", "maps", "maps", "weather", "weather"]);
});

test("a geocoder failure leaves Maps and the local event inventory usable through MCP", async (t) => {
  settings(t);
  const { calls, db } = providers(t, {
    geo: missing, local: async () => [{ name: "Fixture local fallback", startDate: new Date(day) }],
  });
  const base = await baseUrl(t);
  const response = await post(base, "/trip/plan", { ...plan, destination: city.name }, bearer());
  succeeded(response);
  const body = await response.json();
  assert.equal(body.partial, true);
  assert.equal(body.tripPlan.agentStatuses.weather.code, "provider_failure");
  assert.equal(body.tripPlan.agents.events[0].name, "Fixture local fallback");
  assert.doesNotMatch(JSON.stringify(body), /private upstream fixture diagnostic/);
  assert.equal(response.headers.get("X-Trip-Mcp-Invocations"), "3");
  assert.equal(db.mock.callCount(), 1);
  assert.deepEqual(names(calls), ["geo", "maps"]);
});

test("provider errors and valid empty results remain distinguishable and an all-failed MCP plan returns 502", async (t) => {
  settings(t);
  let failAll = false;
  const { calls } = providers(t, {
    weather: missing,
    maps: () => failAll ? missing() : routeData,
    events: () => failAll ? missing() : { data: {} },
  });
  const base = await baseUrl(t);
  const partial = await post(base, "/trip/plan", plan, bearer());
  succeeded(partial);
  const body = await partial.json();
  assert.equal(body.partial, true);
  assert.equal(body.tripPlan.agentStatuses.weather.code, "provider_failure");
  assert.equal(body.tripPlan.agentStatuses.events.status, "success");
  assert.deepEqual(body.tripPlan.agents.events, []);
  failAll = true;
  const failed = await post(base, "/trip/plan", plan, bearer());
  assert.equal(failed.status, 502);
  const broken = await failed.json();
  assert.equal(broken.success, false);
  assert.ok(Object.values(broken.agentStatuses).every((status) => status.status === "error"));
  assert.equal(failed.headers.get("X-Trip-Mcp-Invocations"), "3");
  assert.equal(failed.headers.get("X-Trip-Data-Availability"), "unavailable");
  assert.doesNotMatch(JSON.stringify(broken), /private upstream fixture diagnostic/);
  assert.equal(calls.length, 6);
});

test("real MCP discovery and invocation distinguish a missing tool from malformed structured output", async (t) => {
  settings(t);
  const { calls } = providers(t);
  const context = await planTripContext(plan, {
    ownerId: userA,
    openMcp: (options) => openMcpPlan({
      ...options, createServer: ({ services }) => {
        const server = new McpServer({ name: "test-filtered-catalogue", version: "1.0.0" });
        server.registerTool("get_weather", {
          inputSchema: inputContract(tools.get_weather.input), outputSchema: outputContract("weather"),
        }, () => ({ isError: true, content: [], structuredContent: { agent: "weather", status: "failure", raw: signingFixture } }));
        server.registerTool("get_routes", {
          inputSchema: inputContract(tools.get_routes.input), outputSchema: outputContract("maps"),
        }, async (input, { mcpReq }) => ({
          content: [], structuredContent: await services.maps(input, { signal: mcpReq.signal }),
        }));
        return server;
      },
    }),
  });
  assert.equal(context.results.weather.reason.code, "invalid_service_result");
  assert.equal(context.results.events.reason.code, "mcp_tool_missing");
  assert.equal(context.results.maps.status, "success");
  assert.equal(context.execution.discoveryStatus, "partial");
  assert.deepEqual(context.execution.invokedTools.toSorted(), ["get_routes", "get_weather"]);
  assert.equal(context.execution.calls.find(({ tool }) => tool === "get_events").mcpInvoked, false);
  assert.equal(context.execution.closed, true);
  assert.doesNotMatch(JSON.stringify(context.execution), new RegExp(signingFixture));
  assert.deepEqual(names(calls), ["maps"]);
});

test("a private MCP connection failure never retries with direct calls or starts geocoding", async (t) => {
  settings(t);
  const { calls } = providers(t);
  const context = await planTripContext({ ...plan, destination: city.name }, {
    ownerId: userA,
    openMcp: (options) => openMcpPlan({ ...options, createServer: missing }),
  });
  assert.equal(context.execution.mode, "mcp");
  assert.equal(context.execution.discoveryStatus, "failure");
  assert.equal(context.execution.discoveryCode, "mcp_connection_failed");
  assert.equal(context.execution.closed, true);
  assert.deepEqual(context.execution.invokedTools, []);
  assert.equal(context.locationResolution.destination, "skipped");
  for (const agent of ["weather", "maps", "events"]) assert.equal(context.results[agent].reason.code, "mcp_connection_failed");
  assert.deepEqual(calls, []);
});

test("each private run admits at most three simultaneous distinct tools and rejects duplicates before provider execution", async (t) => {
  settings(t);
  const active = new Set();
  const { promise: allStarted, resolve: started } = Promise.withResolvers();
  const { promise: allSettled, resolve: complete } = Promise.withResolvers();
  const trace = { invokedTools: [] };
  const dated = { destination: city, startDate: day, endDate: nextDay };
  const services = Object.fromEntries(["weather", "maps", "events"].map((agent) => [agent, async () => {
    active.add(agent);
    if (active.size === 3) started();
    await allSettled;
    return {
      agent, status: "empty", collectedAt: source.collectedAt, sources: [source],
      reason: { code: "no_data", message: "No fixture data." },
      data: { [{ weather: "days", maps: "alternatives", events: "events" }[agent]]: [] },
    };
  }]));
  const execution = await openMcpPlan({ ownerId: userA, signal: AbortSignal.timeout(5000), trace, timeoutMs: 5000, services });
  t.after(() => execution.close());
  const tasks = [
    execution.execute("get_weather", dated),
    execution.execute("get_routes", { origin: plan.origin, destination: city }),
    execution.execute("get_events", dated),
  ];
  try {
    await allStarted;
    await assert.rejects(execution.execute("get_weather", dated), { code: "tool_limit" });
    await assert.rejects(execution.execute("get_budget", {}), { code: "mcp_tool_missing" });
    assert.equal(active.size, 3);
  } finally {
    complete();
    assert.ok((await Promise.all(tasks)).every(({ status }) => status === "empty"));
    await execution.close();
  }
  assert.equal(trace.closed, true);
  assert.deepEqual(trace.invokedTools.toSorted(), ["get_events", "get_routes", "get_weather"]);
});

test("the overall deadline cancels active MCP provider work and keeps completed results", { timeout: 10000 }, async (t) => {
  settings(t, { PROVIDER_TIMEOUT_MS: 2000 });
  let aborted = false;
  const { calls } = providers(t, { weather: ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => { aborted = true; reject(signal.reason); }, { once: true });
  }) });
  const base = await baseUrl(t);
  const response = await post(base, "/trip/plan", plan, bearer());
  succeeded(response);
  const body = await response.json();
  assert.equal(aborted, true);
  assert.equal(body.partial, true);
  assert.equal(body.tripPlan.agentStatuses.weather.code, "provider_timeout");
  assert.equal(body.tripPlan.agents.events[0].name, "Fixture concert");
  assert.deepEqual(names(calls), ["events", "maps", "weather"]);
});

test("disconnecting an authenticated HTTP client cancels its active MCP provider work", { timeout: 12000 }, async (t) => {
  settings(t);
  const { promise: started, resolve: ready } = Promise.withResolvers();
  const { promise: stopped, resolve: done } = Promise.withResolvers();
  providers(t, { weather: ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => { done(); reject(signal.reason); }, { once: true });
    ready();
  }) });
  const base = await baseUrl(t);
  const cancellation = new AbortController();
  const response = fetch(base + "/trip/plan", {
    method: "POST", signal: cancellation.signal,
    headers: { "Content-Type": "application/json", Authorization: bearer() }, body: JSON.stringify(plan),
  });
  const rejected = assert.rejects(response, { name: "AbortError" });
  await started;
  cancellation.abort();
  await rejected;
  await stopped;
});

test("configuration defaults to direct and rejects invalid execution modes before local startup", async () => {
  assert.equal(readTripPlannerExecution({}), "direct");
  assert.equal(readTripPlannerExecution({ TRIP_PLANNER_EXECUTION: "mcp" }), "mcp");
  assert.throws(() => readTripPlannerExecution({ TRIP_PLANNER_EXECUTION: "private-config-value" }),
    { message: "TRIP_PLANNER_EXECUTION must be direct or mcp." });
  await assert.rejects(startLocalApp({ listen: () => assert.fail("Unexpected listener") }, {
    env: { TRIP_PLANNER_EXECUTION: "unknown" }, connect: () => assert.fail("Unexpected database connection"),
  }), { name: "ConfigurationError" });
});

test("the serverless export serves authenticated MCP planning locally with a mocked database and quota store", async (t) => {
  settings(t, { MONGO_URI: "mongodb://127.0.0.1/test_fixture_only" });
  providers(t);
  const connect = t.mock.method(mongoose, "connect", async () => mongoose);
  t.mock.method(RateBucket, "init", async () => {});
  const consume = t.mock.method(RateBucket.collection, "findOneAndUpdate", async () => ({ count: 1 }));
  const base = await listen(t, serverlessApp);
  const response = await post(base, "/trip/plan", plan, bearer());
  succeeded(response);
  assert.equal(response.headers.get("X-Trip-Mcp-Protocol"), "2026-07-28");
  assert.equal(response.headers.get("X-Trip-Mcp-Invocations"), "3");
  assert.equal(connect.mock.callCount(), 1);
  assert.equal(consume.mock.callCount(), 1);
});

test("a protocol-level discovery failure is sanitized and never starts a provider", async (t) => {
  settings(t);
  const { calls } = providers(t);
  const context = await planTripContext(plan, {
    ownerId: userA,
    openMcp: (options) => openMcpPlan({
      ...options, createServer: () => {
        const server = new McpServer({ name: "test-discovery-error", version: "1.0.0" }, { capabilities: { tools: {} } });
        server.server.setRequestHandler("tools/list", missing);
        return server;
      },
    }),
  });
  assert.equal(context.execution.protocolVersion, "2026-07-28");
  assert.equal(context.execution.discoveryCode, "mcp_discovery_failed");
  assert.equal(context.execution.closed, true);
  assert.deepEqual(context.execution.invokedTools, []);
  assert.doesNotMatch(JSON.stringify(context), /private upstream fixture diagnostic/);
  assert.deepEqual(calls, []);
});

test("the planner traces a skipped route without issuing a tools/call for it", async (t) => {
  settings(t);
  const { calls } = providers(t);
  const { origin, ...destinationOnly } = plan;
  const context = await planTripContext(destinationOnly, { ownerId: userA });
  assert.equal(context.results.maps.reason.code, "origin_required");
  assert.deepEqual(context.execution.invokedTools.toSorted(), ["get_events", "get_weather"]);
  assert.equal(context.execution.calls.find(({ tool }) => tool === "get_routes").mcpInvoked, false);
  assert.deepEqual(names(calls), ["events", "weather"]);
});

test("an all-empty MCP plan signals empty availability and retains its legacy result shape", async (t) => {
  settings(t);
  const { calls } = providers(t, {
    weather: () => ({ data: { list: [] } }), events: () => ({ data: {} }), maps: () => ({ data: {} }),
  });
  const base = await baseUrl(t);
  const response = await post(base, "/trip/plan", plan, bearer());
  succeeded(response);
  assert.equal(response.headers.get("X-Trip-Data-Availability"), "empty");
  const body = await response.json();
  assert.equal(body.partial, false);
  assert.deepEqual(body.tripPlan.agents, { weather: null, events: [], map: [] });
  assert.deepEqual(names(calls), ["events", "maps", "weather"]);
});
