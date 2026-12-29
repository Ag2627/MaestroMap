import assert from "node:assert/strict";
import test from "node:test";
import { createTripContext, incorporateAgentResult } from "../domain/trip/context.js";
import { normalizeTripRequest, tripPlanInputSchema, tripRequestSchema } from "../domain/trip/request.js";
import { moneySchema, validateAgentResult } from "../domain/trip/results.js";
import { normalizeMaps } from "../domain/trip/providerResults.js";

const example = {
  origin: { name: "Origin", coordinates: { latitude: 0, longitude: 0 } },
  destination: { name: "Destination", coordinates: { latitude: 90, longitude: -180 } },
  startDate: "2028-02-28",
  endDate: "2028-03-01",
  travellerCount: 2,
  currency: "INR",
  transportModes: ["DRIVE", "FLIGHT"],
  totalBudget: { amountMinor: 2500000 },
  preferences: { interests: ["museums", "food"], accommodationStyle: "budget hotel", notes: "Prefer quieter streets" },
  timeZone: "Asia/Kolkata",
};

test("canonical request retains supplied zero coordinates, dates, money and travel preferences", () => {
  assert.deepEqual(tripRequestSchema.validate(example).value, example);
  const context = createTripContext(example);
  assert.deepEqual(context.request, example);
  assert.deepEqual(context.locations.origin.coordinates, { latitude: 0, longitude: 0 });
  assert.equal(context.durationDays, 3);
  assert.ok(Object.values(context.inputSources).every((source) => source === "provided"));
  assert.equal(context.locations.destination.source.provider, "user");
  assert.deepEqual(JSON.parse(JSON.stringify(context)), context);
  assert.notEqual(createTripContext(example).runId, context.runId);
});

test("legacy location names and a date alias map to the canonical request with explicit defaults", () => {
  const validated = tripPlanInputSchema.validate({ destination: " City ", date: "2028-02-29" });
  assert.ifError(validated.error);
  const { request, inputSources } = normalizeTripRequest(validated.value);
  assert.deepEqual(request, {
    destination: { name: "City" }, startDate: "2028-02-29", endDate: "2028-02-29",
    currency: "INR", transportModes: ["DRIVE"],
  });
  assert.deepEqual(inputSources, {
    destination: "provided", startDate: "legacy_alias", endDate: "legacy_alias", currency: "default", transportModes: "default",
  });
  assert.equal(createTripContext(validated.value).durationDays, 1);
  assert.equal(createTripContext(validated.value).locations.destination, null);

  const mixed = tripPlanInputSchema.validate({ destination: "B", startDate: "2028-02-28", date: "2028-02-29" });
  assert.ifError(mixed.error);
  assert.equal(createTripContext(mixed.value).inputSources.startDate, "provided");
  assert.equal(createTripContext(mixed.value).inputSources.endDate, "legacy_alias");
});

test("canonical dates are real date-only values, ordered and bounded to 31 inclusive days", () => {
  for (const fields of [
    { startDate: "2027-02-29" }, { endDate: "2028-03-01T00:00:00Z" }, { startDate: "2028-2-28" },
    { startDate: "2028-03-02" }, { startDate: "2028-01-01", endDate: "2028-02-01" },
  ]) assert.ok(tripRequestSchema.validate({ ...example, ...fields }).error, JSON.stringify(fields));
  const days = { ...example, startDate: "2028-01-01", endDate: "2028-01-31" };
  assert.ifError(tripRequestSchema.validate(days).error);
  assert.equal(createTripContext(days).durationDays, 31);
  assert.ok(tripPlanInputSchema.validate({ destination: "B", endDate: "2028-03-01" }).error);
});

test("canonical inputs reject invalid coordinate pairs, budgets, currencies, modes and traveller counts", () => {
  for (const patch of [
    { destination: { name: "B", coordinates: { latitude: 91, longitude: 0 } } },
    { destination: { name: "B", coordinates: { latitude: 0, longitude: -181 } } },
    { destination: { name: "B", coordinates: { latitude: 0 } } },
    { destination: { name: "B", coordinates: { latitude: "0", longitude: 0 } } },
    { travellerCount: 0 }, { travellerCount: 51 }, { travellerCount: 2.5 }, { travellerCount: "2" },
    { totalBudget: { amountMinor: -1 } }, { totalBudget: { amountMinor: 1.5 } },
    { totalBudget: { amountMinor: "200" } }, { totalBudget: { amountMinor: Number.MAX_SAFE_INTEGER + 1 } },
    { currency: "XYZ" }, { timeZone: "Not/AZone" },
    { transportModes: [] }, { transportModes: ["DRIVE", "DRIVE"] }, { transportModes: ["BOAT"] },
  ]) assert.ok(tripRequestSchema.validate({ ...example, ...patch }).error, JSON.stringify(patch));

  const { travellerCount, totalBudget, preferences, timeZone, ...required } = example;
  assert.ifError(tripRequestSchema.validate(required).error);
  assert.ifError(tripRequestSchema.validate({ ...required, totalBudget: { amountMinor: 0 }, currency: "USD" }).error);
  assert.equal(Object.hasOwn(createTripContext(required).request, "travellerCount"), false);
});

const stamp = "2028-02-27T10:00:00.000Z";
const source = { provider: "Example service", dataset: "test_data", collectedAt: stamp };
const zero = { amountMinor: 0, currency: "INR", priceType: "quote", scope: "per_traveller" };

test("context validates agent results, records all five agent slots and keeps zero distinct from unpriced items", () => {
  const context = createTripContext(example);
  assert.deepEqual(context.agentStatuses, {
    weather: "pending", maps: "pending", events: "pending", budget: "not_run", itinerary: "not_run",
  });
  assert.ok(Object.values(context.results).every((result) => result === null));

  const budget = {
    agent: "budget", status: "partial", collectedAt: stamp, sources: [source],
    reason: { code: "cost_missing", message: "One item lacks a price." },
    data: { items: [{ label: "Free transfer", price: zero }, { label: "Lodging", price: null }], total: null },
  };
  const withBudget = incorporateAgentResult(context, budget);
  const withItinerary = incorporateAgentResult(withBudget, {
    agent: "itinerary", status: "success", collectedAt: stamp, sources: [source],
    data: { days: [{ date: "2028-02-28", activities: [{ title: "Museum", price: zero }] }] },
  });
  assert.equal(context.results.budget, null);
  assert.equal(withItinerary.results.budget.data.items[0].price.amountMinor, 0);
  assert.equal(withItinerary.results.budget.data.items[1].price, null);
  assert.equal(withItinerary.agentStatuses.itinerary, "success");
  assert.deepEqual(JSON.parse(JSON.stringify(withItinerary)), withItinerary);

  assert.ok(moneySchema.validate({ ...zero, priceType: "confirmed_without_source" }).error);
  assert.ok(moneySchema.validate({ ...zero, scope: "per_vehicle" }).error);
  assert.throws(() => incorporateAgentResult(context, { ...budget, reason: undefined }), /reason/i);
  assert.throws(() => incorporateAgentResult(context, { ...budget, status: "empty" }));
});

test("route alternatives retain metric units, geometry and missing fields without fabricating segments", () => {
  const googleRoutes = [
    { distanceMeters: 12345, duration: "360.5s", polyline: { encodedPolyline: "_abc?" }, extra: "do not retain" },
    { distanceMeters: 0, duration: "0s" },
    { distanceMeters: -1, duration: "12s" },
  ];
  const result = validateAgentResult(normalizeMaps({ status: "success", data: { routes: googleRoutes } }, "DRIVE"));
  assert.equal(result.status, "partial");
  const [first, zeroRoute, incomplete] = result.data.alternatives;
  assert.equal(first.id, "route-1");
  assert.equal(first.distanceMeters, 12345);
  assert.equal(first.durationSeconds, 360.5);
  assert.equal(first.geometry.value, "_abc?");
  assert.equal(first.source.provider, "Google Maps");
  assert.equal(first.transportMode, "DRIVE");
  assert.equal(Object.hasOwn(first, "segments"), false);
  assert.equal(Object.hasOwn(first, "extra"), false);
  assert.equal(zeroRoute.distanceMeters, 0);
  assert.equal(zeroRoute.durationSeconds, 0);
  assert.equal(incomplete.availability, "partial");
  assert.equal(incomplete.distanceMeters, null);
});

test("agent contracts distinguish valid empty results from provider failure", () => {
  const context = createTripContext(example);
  const empty = {
    agent: "events", status: "empty", collectedAt: stamp, sources: [source],
    reason: { code: "no_events", message: "No events matched." }, data: { events: [] },
  };
  const failed = {
    agent: "events", status: "failure", collectedAt: stamp, sources: [],
    reason: { code: "provider_timeout", message: "Travel provider timed out." },
  };
  assert.deepEqual(incorporateAgentResult(context, empty).results.events.data.events, []);
  assert.equal(incorporateAgentResult(context, failed).results.events.data, undefined);
  assert.throws(() => validateAgentResult({ ...failed, data: empty.data }), /data/i);
  assert.throws(() => validateAgentResult({ ...empty, status: "success", reason: undefined }));
  assert.throws(() => validateAgentResult({ ...empty, sources: [] }), /sources/i);
});
