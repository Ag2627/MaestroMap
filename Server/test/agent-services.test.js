import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { getWeather } from "../agents/Weather.js";
import { getMaps, getRoutes } from "../agents/MapAgent.js";
import { getEvents } from "../agents/Events.js";
import { findEvents } from "../models/findEvents.js";
import Event from "../models/Event.js";

const zero = { name: "City", coordinates: { latitude: 0, longitude: 0 } };
const now = () => Date.parse("2030-01-02T12:00:00Z");
const weatherInput = { destination: zero, startDate: "2030-01-03", endDate: "2030-01-04" };
const daily = (timestamp) => ({
  dt: Date.parse(timestamp) / 1000, temp: { min: 10, max: 20 }, weather: [{ description: "Clear" }],
});

test("daily forecast rows use the provider UTC offset, report missing days, and keep their actual timestamps", async () => {
  const result = await getWeather(weatherInput, {
    now, getKey: () => "test-weather-key",
    http: { get: async (url, { params }) => {
      assert.ok(url.endsWith("/forecast/daily"));
      assert.equal(params.lat, 0);
      assert.equal(params.lon, 0);
      return { data: { city: { timezone: 19800 }, list: [
        daily("2030-01-02T20:00:00Z"), daily("2030-01-04T20:00:00Z"),
      ] } };
    } },
  });
  assert.equal(result.status, "partial");
  assert.equal(result.data.dayBoundary, "provider_offset");
  assert.deepEqual(result.data.missingDates, ["2030-01-04"]);
  assert.deepEqual(result.data.days.map((row) => [row.date, row.kind, row.forecastForAt]), [
    ["2030-01-03", "forecast", "2030-01-02T20:00:00.000Z"],
  ]);
});

test("destination IANA zone handles DST and actual coverage for trips that start before today", async () => {
  const result = await getWeather({
    destination: zero, startDate: "2027-03-13", endDate: "2027-03-15", timeZone: "America/New_York",
  }, {
    now: () => Date.parse("2027-03-14T12:00:00Z"), getKey: () => "test-weather-key",
    http: { get: async (url) => {
      assert.ok(url.endsWith("/forecast/daily"));
      return { data: { timezone: -18000, list: [
        daily("2027-03-14T12:00:00Z"), daily("2027-03-15T04:30:00Z"),
      ] } };
    } },
  });
  assert.equal(result.data.dayBoundary, "time_zone");
  assert.deepEqual(result.data.days.map((day) => day.date), ["2027-03-14", "2027-03-15"]);
  assert.deepEqual(result.data.missingDates, ["2027-03-13"]);
  assert.equal(result.status, "partial");
});

test("monthly averages use explicit month numbers across a year boundary and remain climate estimates", async () => {
  const result = await getWeather({ destination: zero, startDate: "2030-12-31", endDate: "2031-01-02" }, {
    now, getKey: () => "test-weather-key",
    http: { get: async (url) => {
      assert.ok(url.endsWith("/climate/month"));
      return { data: { list: [
        { month: 1, temp: { average_min: 2, average_max: 9 } },
        { month: 12, temp: { average_min: 7, average_max: 15 } },
      ] } };
    } },
  });
  assert.equal(result.status, "partial");
  assert.equal(result.reason.code, "climate_estimate_only");
  assert.deepEqual(result.data.days.map(({ date, climateMonth, temperatureMinC, kind }) => [
    date, climateMonth, temperatureMinC, kind,
  ]), [["2030-12-31", 12, 7, "climate_estimate"], ["2031-01-01", 1, 2, "climate_estimate"], ["2031-01-02", 1, 2, "climate_estimate"]]);
  assert.deepEqual(result.data.missingDates, []);
});

test("weather differentiates missing configuration, product access, upstream errors and genuine empty coverage", async (t) => {
  const disabled = await getWeather(weatherInput, { getKey: () => undefined, http: { get: () => assert.fail("Unexpected request") } });
  assert.equal(disabled.reason.code, "configuration_missing");
  let responseStatus;
  t.mock.method(axios, "get", async () => {
    if (responseStatus) {
      const error = new Error("private upstream details");
      if (responseStatus !== "network") error.response = { status: responseStatus };
      throw error;
    }
    return { data: { list: [] } };
  });
  for (const [status, code] of [[404, "weather_product_unsupported"], [401, "weather_access_denied"], ["network", "provider_failure"]]) {
    responseStatus = status;
    const result = await getWeather(weatherInput, { now, getKey: () => "test-weather-key" });
    assert.equal(result.status, "failure");
    assert.equal(result.reason.code, code);
    assert.doesNotMatch(JSON.stringify(result), /private upstream details|test-weather-key/);
  }
  responseStatus = undefined;
  const empty = await getWeather(weatherInput, { now, getKey: () => "test-weather-key" });
  assert.equal(empty.status, "empty");
  assert.deepEqual(empty.data.missingDates, ["2030-01-03", "2030-01-04"]);
});

test("provider requests receive cancellation after destination coordinates are available", async (t) => {
  const controller = new AbortController();
  let seen;
  t.mock.method(axios, "get", async (_url, { signal }) => {
    seen = signal;
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const pending = getWeather(weatherInput, { now, signal: controller.signal, getKey: () => "test-weather-key" });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  const result = await pending;
  assert.ok(seen?.aborted);
  assert.equal(result.reason.code, "provider_timeout");
});

test("Maps honours mode, keeps alternatives independent and uses geometry-stable IDs", async () => {
  const one = { distanceMeters: 1300, duration: "36.25s", polyline: { encodedPolyline: "_one?" } };
  const two = { distanceMeters: 2700, duration: "80s", polyline: { encodedPolyline: "_two?" } };
  let reverse = false;
  let calls = 0;
  const options = {
    getKey: () => "test-maps-key",
    http: { post: async (_url, request) => {
      calls++;
      assert.equal(request.travelMode, "BICYCLE");
      assert.deepEqual(request.origin, { address: "A" });
      assert.deepEqual(request.destination, { location: { latLng: { latitude: 0, longitude: 0 } } });
      return { data: { routes: reverse ? [two, one] : [one, two] } };
    } },
  };
  const input = { origin: "A", destination: zero, transportMode: "BICYCLE" };
  const first = await getMaps(input, options);
  reverse = true;
  const second = await getMaps(input, options);
  assert.deepEqual(first.data.alternatives.map((route) => route.distanceMeters), [1300, 2700]);
  assert.equal(first.data.alternatives[0].durationSeconds, 36.25);
  assert.equal(first.data.alternatives[0].geometry.value, "_one?");
  assert.equal(first.data.alternatives[0].id, second.data.alternatives[1].id);
  assert.notEqual(first.data.alternatives[0].id, first.data.alternatives[1].id);
  assert.ok(first.data.alternatives.every((route) => route.transportMode === "BICYCLE"));

  const unsupported = await getMaps({ ...input, transportMode: "FLIGHT" }, options);
  assert.equal(unsupported.status, "skipped");
  assert.equal(unsupported.reason.code, "transport_mode_unavailable");
  assert.equal(calls, 2);
});

test("Maps empty results stay empty and legacy unsupported modes reject before making requests", async () => {
  const result = await getMaps({ origin: "A", destination: "B", transportMode: "TRANSIT" }, {
    getKey: () => "test-maps-key", http: { post: async () => ({ data: {} }) },
  });
  assert.equal(result.status, "empty");
  assert.deepEqual(result.data.alternatives, []);
  await assert.rejects(getRoutes("A", "B", "FLIGHT"), { status: 400, code: "transport_mode_unavailable" });
});

test("Ticketmaster applies destination-local overlap and deduplicates only the same occurrence", async () => {
  const record = (id, time, end, day, name = "Festival") => ({
    id, name, dates: {
      timezone: "America/New_York",
      start: { dateTime: time, localDate: day },
      end: end ? { dateTime: end } : undefined,
    },
  });
  const overlap = record("series", "2027-03-14T03:00:00Z", "2027-03-14T06:00:00Z", "2027-03-13");
  const later = record("series", "2027-03-14T23:00:00Z", undefined, "2027-03-14");
  const expired = record("expired", "2027-03-14T03:00:00Z", "2027-03-14T05:00:00Z", "2027-03-13");
  const future = record("future", "2027-03-15T04:00:00Z", undefined, "2027-03-15");
  const result = await getEvents({
    destination: zero, startDate: "2027-03-14", endDate: "2027-03-14", timeZone: "America/New_York",
  }, {
    getKey: () => "test-ticketmaster-key",
    findLocal: () => assert.fail("Fallback is unnecessary"),
    http: { get: async (_url, { params }) => {
      assert.equal(params.latlong, "0,0");
      assert.equal(params.startDateTime, "2027-03-07T05:00:00Z");
      assert.equal(params.endDateTime, "2027-03-15T03:59:59Z");
      assert.equal(params.size, 50);
      return { data: { _embedded: { events: [overlap, overlap, later, expired, future] } } };
    } },
  });
  assert.equal(result.status, "success");
  assert.deepEqual(result.data.events.map((row) => [row.id, row.date]), [["series", "2027-03-13"], ["series", "2027-03-14"]]);
  assert.equal(result.data.events[0].endsAt, "2027-03-14T06:00:00.000Z");
  assert.ok(result.data.events.every((row) => row.source.provider === "Ticketmaster"));
});

test("Mongo fallback accepts overlaps and optional fields, excludes distant venues and retains local provenance", async () => {
  const accepted = { name: "Local multi-day event", startDate: new Date("2027-03-14T03:00:00Z"), endDate: new Date("2027-03-14T06:00:00Z") };
  const tooFar = { name: "Distant event", startDate: new Date("2027-03-14T08:00:00Z"), venue: { lat: 2, lon: 2 } };
  const result = await getEvents({
    destination: zero, startDate: "2027-03-14", endDate: "2027-03-14", timeZone: "America/New_York",
  }, {
    getKey: () => "test-ticketmaster-key",
    http: { get: async () => { throw new Error("private upstream diagnostic"); } },
    findLocal: async ({ city, exactCity, startsAfter, endsBefore, limit, signal }) => {
      assert.equal(city, "City");
      assert.equal(exactCity, true);
      assert.equal(startsAfter.toISOString(), "2027-03-14T05:00:00.000Z");
      assert.equal(endsBefore.toISOString(), "2027-03-15T04:00:00.000Z");
      assert.equal(limit, 50);
      assert.ok(signal instanceof AbortSignal);
      return [accepted, tooFar, null];
    },
  });
  assert.equal(result.status, "partial");
  assert.deepEqual(result.data.events.map((event) => event.name), ["Local multi-day event"]);
  assert.ok(result.data.events.every((row) => row.source.dataset === "local_events"));
  assert.doesNotMatch(JSON.stringify(result), /private upstream diagnostic/);
});

test("Mongo searches use a bounded, escaped query with an overlap branch", async (t) => {
  const from = new Date("2030-01-01T01:00:00Z");
  const until = new Date("2030-01-03T01:00:00Z");
  const abort = new AbortController();
  const query = {
    sort: () => query,
    limit: (bound) => { assert.equal(bound, 50); return query; },
    maxTimeMS: (time) => { assert.equal(time, 4000); return query; },
    setOptions: ({ signal }) => { assert.equal(signal, abort.signal); return Promise.resolve([]); },
  };
  const find = t.mock.method(Event, "find", (filter) => {
    assert.equal(filter["venue.city"].test("A.*"), true);
    assert.equal(filter["venue.city"].test("A city"), false);
    assert.deepEqual(filter.startDate, { $lt: until });
    assert.deepEqual(filter.$or, [
      { startDate: { $gte: from } }, { startDate: { $lt: from }, endDate: { $gt: from } },
    ]);
    return query;
  });
  await findEvents({ city: "A.*", exactCity: true, startsAfter: from, endsBefore: until, signal: abort.signal });
  assert.equal(find.mock.callCount(), 1);
});


test("local fallback searches a qualified city without accepting a different known region", async () => {
  const startDate = "2030-01-03";
  const entry = (name, venue) => ({ name, startDate: new Date(startDate), venue });
  const result = await getEvents({ destination: "Springfield, Illinois, US", startDate, endDate: startDate }, {
    getKey: () => undefined,
    resolve: () => assert.fail("Local fallback does not need a geocoder"),
    findLocal: async ({ city }) => {
      assert.equal(city, "Springfield");
      return [
        entry("In Illinois", { state: "Illinois", country: "United States" }),
        entry("In Missouri", { state: "Missouri", country: "US" }),
        entry("No region known", {}),
      ];
    },
  });
  assert.deepEqual(result.data.events.map((event) => event.name), ["In Illinois"]);
});


test("an unlabeled partial monthly response cannot be treated as a historical January average", async () => {
  const result = await getWeather({ destination: zero, startDate: "2031-01-01", endDate: "2031-01-02" }, {
    now, getKey: () => "test-weather-key",
    http: { get: async () => ({ data: { list: [{ temp: { average_min: 7, average_max: 15 } }] } }) },
  });
  assert.equal(result.status, "failure");
  assert.equal(result.reason.code, "weather_product_unsupported");
});
