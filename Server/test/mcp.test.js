import assert from "node:assert/strict";
import test from "node:test";
import { Client, InMemoryTransport, PROTOCOL_VERSION_META_KEY } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { getEvents } from "../agents/Events.js";
import { getMaps } from "../agents/MapAgent.js";
import { getWeather } from "../agents/Weather.js";
import { datedDestinationSchema, routeLookupSchema } from "../domain/trip/request.js";
import { resultSchemas } from "../domain/trip/results.js";
import { connectTravelClient, createTravelStdioTransport } from "../mcp/client.js";
import { outputContract } from "../mcp/contracts.js";
import { fixtureServices } from "../mcp/fixtures.js";
import { createTravelServer } from "../mcp/server.js";

const date = "2030-01-03";
const endDate = "2030-01-04";
const collectedAt = "2030-01-02T12:00:00.000Z";
const source = { provider: "Fixture", dataset: "events", collectedAt };
const destination = { name: "Fixture City", coordinates: { latitude: 0, longitude: 0 } };
const dates = { destination, startDate: date, endDate, timeZone: "UTC" };
const routes = { origin: "Fixture A", destination, transportMode: "WALK" };
const key = () => "isolated-test-fixture";
const emptyEvents = {
  agent: "events", status: "empty", sources: [source], collectedAt,
  data: { events: [] }, reason: { code: "no_events", message: "No fixture events for those dates." },
};

async function memory(t, options = {}, spy) {
  const [transport, serverTransport] = InMemoryTransport.createLinkedPair();
  if (spy) {
    const send = transport.send.bind(transport);
    t.mock.method(transport, "send", (message, ...args) => {
      if (message.method) spy.push([message.method, message.params?._meta?.[PROTOCOL_VERSION_META_KEY]]);
      return send(message, ...args);
    });
  }
  const server = serveStdio(() => createTravelServer({
    ...options, services: { ...fixtureServices, ...options.services },
  }), { transport: serverTransport });
  t.after(() => server.close());
  const client = await connectTravelClient({ transport });
  t.after(() => client.close());
  return { client, server };
}

test("official in-memory transports negotiate the modern revision and discover exactly five restrictive tools", async (t) => {
  const traffic = [];
  const { client } = await memory(t, {}, traffic);
  assert.equal(client.protocolEra, "modern");
  assert.equal(client.protocolVersion, "2026-07-28");
  assert.ok(client.capabilities.tools);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(({ name }) => name).sort(), ["generate_itinerary", "get_events", "get_routes", "get_weather", "optimise_budget"]);
  assert.equal(traffic[0][0], "server/discover");
  assert.ok(traffic.some(([method, version]) => method === "tools/list" && version === client.protocolVersion));
  assert.equal(traffic.some(([method]) => method === "initialize"), false);
  for (const tool of tools) {
    assert.ok(tool.description.length > 40);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.outputSchema.additionalProperties, false);
    assert.ok(tool.outputSchema.properties.sources);
  }
  const route = tools.find((tool) => tool.name === "get_routes");
  assert.deepEqual(route.inputSchema.properties.transportMode.enum, ["DRIVE", "BICYCLE", "WALK", "TWO_WHEELER", "TRANSIT"]);
  assert.equal(route.outputSchema.properties.data.properties.alternatives.items.properties.durationSeconds.type[0], "number");
  const weather = tools.find((tool) => tool.name === "get_weather");
  assert.equal(weather.outputSchema.properties.data.properties.days.items.properties.forecastForAt.format, "date-time");
});

test("a legacy official SDK client still completes initialize and receives structured and text results", async (t) => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = serveStdio(() => createTravelServer({ services: fixtureServices }), { transport: serverTransport });
  const client = new Client({ name: "legacy-interop-test", version: "1.0.0" });
  t.after(() => server.close());
  t.after(() => client.close());
  await client.connect(clientTransport);
  assert.equal(client.getProtocolEra(), "legacy");
  assert.equal(client.getNegotiatedProtocolVersion(), "2025-11-25");
  assert.equal((await client.listTools()).tools.length, 5);
  const result = await client.callTool({ name: "get_weather", arguments: dates });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.equal(result.structuredContent.status, "partial");
});

test("all three tools execute existing services through tools/call without duplicate provider or geocoding calls", async (t) => {
  const traffic = [];
  const calls = [];
  const http = {
    async get(url, { params }) {
      if (url.endsWith("/forecast/daily")) {
        calls.push("weather");
        assert.deepEqual([params.lat, params.lon], [0, 0]);
        return { data: { list: [{ dt: Date.parse(date) / 1000, temp: { min: 8, max: 16 }, weather: [{ description: "Fixture" }] }] } };
      }
      assert.ok(url.endsWith("/events.json"), "a geocode or extra provider fetch was attempted");
      calls.push("events");
      assert.equal(params.latlong, "0,0");
      return { data: { _embedded: { events: [{ name: "Fixture concert", dates: { start: { localDate: date } } }] } } };
    },
    async post(_url, body) {
      calls.push("maps");
      assert.equal(body.travelMode, "WALK");
      return { data: { routes: [{ distanceMeters: 300, duration: "120s", polyline: { encodedPolyline: "????" } }] } };
    },
  };
  const never = () => assert.fail("An independent geocode or local lookup was unnecessary.");
  const { client } = await memory(t, { services: {
    weather: (input, options) => getWeather(input, { ...options, getKey: key, http, now: () => Date.parse(collectedAt) }),
    maps: (input, options) => getMaps(input, { ...options, getKey: key, http }),
    events: (input, options) => getEvents(input, { ...options, getKey: key, http, findLocal: never }),
  } }, traffic);
  await client.listTools();
  const weather = await client.callTool("get_weather", dates);
  assert.equal(weather.result.status, "partial");
  assert.equal(weather.result.data.days[0].kind, "forecast");
  assert.deepEqual(weather.result.data.missingDates, [endDate]);
  assert.equal(weather.result.resolvedDestination.source.provider, "user");
  const maps = await client.callTool("get_routes", routes);
  assert.equal(maps.result.data.alternatives[0].distanceMeters, 300);
  assert.equal(maps.result.data.alternatives[0].durationSeconds, 120);
  assert.equal(maps.result.data.alternatives[0].geometry.value, "????");
  const events = await client.callTool("get_events", dates);
  assert.equal(events.result.data.events[0].source.provider, "Ticketmaster");
  assert.deepEqual(calls, ["weather", "maps", "events"]);
  assert.equal(traffic.filter(([method]) => method === "tools/call").length, 3);
});

test("MCP input agrees with Joi on dates, timezone, travel mode and coordinates before any service call", async (t) => {
  const hit = { weather: 0, maps: 0, events: 0 };
  const services = Object.fromEntries(Object.entries(fixtureServices).map(([name, service]) => [name, (...args) => {
    hit[name]++;
    return service(...args);
  }]));
  const { client } = await memory(t, { services });
  const invalidDates = [
    { ...dates, startDate: "2030-02-30", endDate: "2030-03-01" },
    { ...dates, endDate: "2030-01-02" },
    { ...dates, endDate: "2030-03-01" },
    { ...dates, timeZone: "Invalid/Zone" },
    { ...dates, destination: { name: "City", coordinates: { latitude: "0", longitude: 0 } } },
    { ...dates, destination: { name: "City", coordinates: { latitude: 0, longitude: 181 } } },
    { ...dates, providerUrl: "https://example.invalid" },
  ];
  for (const input of invalidDates) {
    assert.ok(datedDestinationSchema.validate(input).error);
    for (const name of ["get_weather", "get_events"]) {
      await assert.rejects(client.callTool(name, input), { code: "tool_error" });
    }
  }
  const invalidRoute = { ...routes, transportMode: "FLIGHT" };
  assert.ok(routeLookupSchema.validate(invalidRoute).error);
  await assert.rejects(client.callTool("get_routes", invalidRoute), { code: "tool_error" });
  assert.deepEqual(hit, { weather: 0, maps: 0, events: 0 });
  assert.ok(!datedDestinationSchema.validate(dates).error);
  assert.ok(!routeLookupSchema.validate(routes).error);
  assert.equal((await client.callTool("get_weather", dates)).result.status, "partial");
  assert.equal((await client.callTool("get_routes", { origin: routes.origin, destination })).result.data.alternatives[0].transportMode, "DRIVE");
  assert.deepEqual(hit, { weather: 1, maps: 1, events: 0 });
});

test("unregistered tools fail at protocol level and the connection stays usable", async (t) => {
  const { client } = await memory(t);
  await assert.rejects(client.callTool("get_budget", {}), { code: "protocol_error" });
  assert.equal((await client.listTools()).tools.length, 5);
});

test("provider failure, successful empty events and a historical weather estimate remain distinct", async (t) => {
  const { client } = await memory(t, { services: {
    events: (input, options) => getEvents(input, {
      ...options, getKey: key, findLocal: null,
      http: { get: async () => {
        if (input.startDate === date) return { data: {} };
        throw new Error("private provider diagnostic");
      } },
    }),
    weather: (input, options) => getWeather(input, {
      ...options, getKey: key, now: () => Date.parse(collectedAt),
      http: { get: async () => ({ data: { list: [{ month: 2, temp: { average_min: 3, average_max: 10 } }] } }) },
    }),
  } });
  const empty = await client.callTool("get_events", dates);
  assert.equal(empty.isError, false);
  assert.equal(empty.result.status, "empty");
  assert.deepEqual(empty.result.data.events, []);
  assert.match(empty.result.limitations[0], /inventory is disabled/);
  const failure = await client.callTool("get_events", { ...dates, startDate: endDate });
  assert.equal(failure.isError, true);
  assert.equal(failure.result.reason.code, "provider_failure");
  assert.equal(failure.result.data, undefined);
  assert.doesNotMatch(JSON.stringify(failure), /private provider diagnostic/);
  const climate = await client.callTool("get_weather", { ...dates, startDate: "2030-02-03", endDate: "2030-02-03" });
  assert.equal(climate.result.status, "partial");
  assert.equal(climate.result.data.days[0].kind, "climate_estimate");
  assert.equal(climate.result.data.days[0].forecastForAt, undefined);
});

test("the tool rejects malformed or secret-bearing service output and sanitizes thrown failures", async (t) => {
  const secret = "non-production-test-secret";
  const malformed = { ...emptyEvents, status: "success", reason: undefined };
  assert.ok(resultSchemas.events.validate(malformed, { convert: false }).error);
  const { client } = await memory(t, { secretValues: [secret], services: {
    weather: () => { throw new Error(secret); },
    events: (input) => input.startDate === date ? malformed : { ...emptyEvents, warnings: [secret] },
  } });
  for (const startDate of [date, endDate]) {
    const result = await client.callTool("get_events", { ...dates, startDate });
    assert.equal(result.isError, true);
    assert.equal(result.result.reason.code, "invalid_service_result");
    assert.doesNotMatch(JSON.stringify(result), /non-production-test-secret/);
  }
  const failure = await client.callTool("get_weather", dates);
  assert.equal(failure.result.reason.code, "provider_failure");
  assert.doesNotMatch(JSON.stringify(failure), /non-production-test-secret/);
});

test("the reusable client also rejects structured tool errors that violate the domain contract", async (t) => {
  const [transport, incoming] = InMemoryTransport.createLinkedPair();
  const server = serveStdio(() => {
    const testServer = new McpServer({ name: "untrusted-fixture", version: "1.0.0" });
    testServer.registerTool("get_events", { outputSchema: outputContract("events") }, () => ({
      content: [], isError: true, structuredContent: { agent: "events", status: "failure", raw: "private" },
    }));
    return testServer;
  }, { transport: incoming });
  t.after(() => server.close());
  const client = await connectTravelClient({ transport });
  t.after(() => client.close());
  await assert.rejects(client.callTool("get_events", {}), { code: "invalid_result" });
});

function cancellableService() {
  const { promise: started, resolve: enter } = Promise.withResolvers();
  const { promise: stopped, resolve: abort } = Promise.withResolvers();
  return { started, stopped, weather: (_input, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => { abort(signal); reject(signal.reason); }, { once: true });
    enter();
  }) };
}

test("client invocation timeout and explicit cancellation propagate to active provider requests", { timeout: 5000 }, async (t) => {
  const slow = cancellableService();
  const cancelled = cancellableService();
  const traffic = [];
  const { client } = await memory(t, { services: {
    weather: (input, options) => (input.startDate === date ? slow : cancelled).weather(input, options),
  } }, traffic);
  await client.listTools();
  const pending = client.callTool("get_weather", dates, { timeout: 120 });
  await assert.rejects(pending, { code: "timeout" });
  assert.equal((await slow.stopped).aborted, true);

  const abort = new AbortController();
  const request = client.callTool("get_weather", { ...dates, startDate: endDate }, { signal: abort.signal });
  await cancelled.started;
  abort.abort();
  await assert.rejects(request, { code: "cancelled" });
  assert.equal((await cancelled.stopped).aborted, true);
  assert.equal(traffic.filter(([method]) => method === "notifications/cancelled").length, 2);
});

test("server-side provider deadline returns a structured timeout and ends active work", { timeout: 5000 }, async (t) => {
  const slow = cancellableService();
  const { client } = await memory(t, { services: { weather: slow.weather }, timeoutMs: 50 });
  const response = await client.callTool("get_weather", dates);
  assert.equal(response.isError, true);
  assert.equal(response.result.reason.code, "provider_timeout");
  assert.equal((await slow.stopped).aborted, true);
});

test("the server enforces its connection call budget before provider execution", async (t) => {
  let calls = 0;
  const { client } = await memory(t, { services: { events: () => { calls++; return emptyEvents; } } });
  await client.listTools();
  for (let index = 0; index < 100; index++) {
    assert.equal((await client.callTool("get_events", dates)).isError, false);
  }
  const rejected = await client.callTool("get_events", dates);
  assert.equal(rejected.result.reason.code, "tool_limit");
  assert.equal(calls, 100);
});

test("concurrent tool work is bounded before another provider request starts", { timeout: 5000 }, async (t) => {
  let active = 0;
  const { promise: allActive, resolve: allStarted } = Promise.withResolvers();
  const { promise: done, resolve: complete } = Promise.withResolvers();
  const { client } = await memory(t, { services: {
    events: async () => {
      if (++active === 4) allStarted();
      await done;
      return emptyEvents;
    },
  } });
  await client.listTools();
  const inFlight = Array.from({ length: 4 }, () => client.callTool("get_events", dates));
  try {
    await allActive;
    assert.equal((await client.callTool("get_events", dates)).result.reason.code, "tool_limit");
    assert.equal(active, 4);
  } finally {
    complete();
    await Promise.all(inFlight);
  }
});

test("transport disconnect and idempotent close are handled explicitly", async (t) => {
  const { client, server } = await memory(t);
  await server.close();
  await assert.rejects(client.listTools(), { code: "connection_closed" });
  await client.close();
  await client.close();
});

test("an actual stdio process serves fixtures over MCP and exits when the client closes", { timeout: 18000 }, async (t) => {
  const transport = createTravelStdioTransport({ environment: {
    MONGO_URI: "invalid-production-db-sentinel", JWT_SECRET: "unpassed-secret-sentinel",
  } });
  const client = await connectTravelClient({ transport });
  t.after(() => client.close());
  const pid = transport.pid;
  assert.ok(pid && pid !== process.pid);
  assert.equal(client.protocolVersion, "2026-07-28");
  assert.equal((await client.listTools()).tools.length, 5);
  for (const [name, input] of [["get_weather", dates], ["get_routes", routes], ["get_events", dates]]) {
    const { result, isError } = await client.callTool(name, input);
    assert.equal(isError, false);
    assert.match(result.warnings.at(-1), /Offline fixture/);
    assert.ok(result.sources.some((entry) => entry.provider === "MaestroMap offline fixture"));
  }
  await assert.rejects(client.callTool("get_weather", { ...dates, endDate: "2030-01-01" }), { code: "tool_error" });
  await client.close();
  assert.equal(transport.pid, null);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});
