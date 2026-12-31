import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import { createApp } from "../app.js";
import { getBudget } from "../agents/Budget.js";
import { budgetToolInputSchema } from "../domain/trip/budgetContracts.js";
import { validateAgentResult } from "../domain/trip/results.js";
import { estimateDrivingCost, multiplyMinor } from "../services/travelCost.js";
import { planTripContext } from "../services/planTrip.js";
import { connectTravelClient } from "../mcp/client.js";
import { createTravelServer } from "../mcp/server.js";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { bearer, listen, post, setEnv, signingFixture, userA, userB } from "../test-support/http.js";

const startDate = "2030-01-03";
const endDate = "2030-01-05";
const now = () => Date.parse("2030-01-01T12:00:00Z");
const source = { provider: "Fixture supplier", dataset: "fixture-prices", collectedAt: "2030-01-01T11:00:00.000Z" };
const money = (amountMinor, scope = "party", currency = "INR") => ({ amountMinor, scope, currency });
const assumptions = {
  currency: "INR", fuelMinorPerLitre: 10000, mileageMetresPerLitre: 20000, vehicles: 1, additionalMinorPerVehicleJourney: 0,
};
const expense = (category, amountMinor, scope) => ({ category, price: money(amountMinor, scope) });
const commonExpenses = [
  expense("local_transport", 10000), expense("food", 20000, "per_traveller"), expense("activities", 0), expense("other", 0),
];
const transport = (id, amount, extra = {}) => ({
  id, label: id, departureDate: startDate, direction: "one_way", mode: "TRANSIT", price: money(amount, "per_traveller"),
  ...extra,
});
const accommodation = (id, amount, extra = {}) => ({
  id, label: id, checkIn: startDate, checkOut: endDate, rooms: 1, occupancyPerRoom: 2,
  price: money(amount, "per_room_per_night"), taxesIncluded: true, ...extra,
});
const trip = (budgetOptions, extra = {}) => ({
  startDate, endDate, travellerCount: 2, currency: "INR", transportModes: ["DRIVE", "TRANSIT"],
  totalBudget: { amountMinor: 250000 }, budgetOptions, ...extra,
});
const route = (id, distanceMeters) => ({
  id, transportMode: "DRIVE", distanceMeters, durationSeconds: 3600, availability: "available", source,
});
const mapResult = (...alternatives) => ({
  agent: "maps", status: "success", sources: [source], collectedAt: source.collectedAt, data: { alternatives },
});
const line = (candidate, category) => candidate.breakdown.find((item) => item.category === category);
const result = (options, extra = {}) => getBudget(trip(options), { now, ...extra }).data.details;

test("driving calculations round once in integer minor units and detect unsupported numeric totals", () => {
  assert.equal(estimateDrivingCost(1000, "one_way", { ...assumptions, fuelMinorPerLitre: 1, mileageMetresPerLitre: 2000 }).fuelMinor, 1);
  assert.equal(estimateDrivingCost(1000, "return", {
    ...assumptions, fuelMinorPerLitre: 1, mileageMetresPerLitre: 3000, vehicles: 2,
  }).fuelMinor, 1);
  assert.equal(multiplyMinor(Number.MAX_SAFE_INTEGER, 2), null);
  assert.equal(estimateDrivingCost(Number.MAX_SAFE_INTEGER, "return", assumptions).fuelMinor, Number.MAX_SAFE_INTEGER);
  assert.equal(estimateDrivingCost(Number.MAX_SAFE_INTEGER, "return", { ...assumptions, vehicles: 2 }).fuelMinor, null);
});

test("driving alternatives remain independent and party totals respect return legs, vehicles and charges", () => {
  const details = result({
    journeyDirection: "return",
    driving: { ...assumptions, vehicles: 2, additionalMinorPerVehicleJourney: 1500 },
    lodgingNotNeeded: true, expenses: commonExpenses,
  }, { mapsResult: mapResult(route("longer", 200000), route("shorter", 100000)) });
  assert.equal(details.evaluatedCount, 2);
  assert.deepEqual(details.candidates.map(({ totalMinor }) => totalMinor), [256000, 456000]);
  const best = details.candidates[0];
  assert.equal(best.direction, "return");
  assert.equal(best.durationSeconds, 7200);
  assert.deepEqual(best.drivingEstimate, {
    distanceMeters: 100000, fuelMinorPerLitre: 10000, mileageMetresPerLitre: 20000, vehicles: 2, journeys: 2,
    fuelMinor: 200000, additionalMinorPerVehicleJourney: 1500, additionalMinor: 6000,
  });
  assert.equal(best.feasibility, "estimated_above_budget");
  assert.equal(best.amountOverMinor, 6000);
  assert.equal(line(best, "intercity_transport").amountMinor, 206000);
  assert.equal(line(best, "food").amountMinor, 40000);
  assert.equal(details.savingsMinor, 200000);
});

test("zero cost remains known and omitted tolls or other expenses leave only a known subtotal", () => {
  const complete = result({
    journeyDirection: "one_way", lodgingNotNeeded: true, expenses: commonExpenses,
    transport: [transport("free", 0)],
  }).candidates[0];
  assert.equal(line(complete, "intercity_transport").amountMinor, 0);
  assert.equal(line(complete, "accommodation").availability, "available");
  assert.equal(complete.totalMinor, 50000);
  assert.equal(complete.remainingMinor, 200000);
  assert.equal(complete.feasibility, "estimated_within_budget");

  const { additionalMinorPerVehicleJourney, ...fuelOnly } = assumptions;
  const partial = result({ journeyDirection: "one_way", lodgingNotNeeded: true, driving: fuelOnly }, {
    mapsResult: mapResult(route("known", 100000)),
  });
  assert.equal(partial.recommendationId, null);
  assert.equal(partial.candidates[0].knownSubtotalMinor, 50000);
  assert.equal(partial.candidates[0].totalMinor, null);
  assert.equal(partial.candidates[0].feasibility, "unknown");
  assert.equal(line(partial.candidates[0], "local_transport").amountMinor, null);
  assert.equal(line(partial.candidates[0], "intercity_transport").availability, "partial");
  const malformed = getBudget(trip({ journeyDirection: "one_way" }), { now });
  malformed.data.details.candidates[0].feasibility = "estimated_within_budget";
  assert.throws(() => validateAgentResult(malformed));
});

test("room nights, room counts, extra fees and equivalent-coverage savings are composed once", () => {
  const details = result({
    journeyDirection: "one_way", expenses: commonExpenses,
    transport: [transport("fast", 40000, { durationSeconds: 3600 }), transport("slow", 20000, { durationSeconds: 5400 })],
    accommodation: [
      accommodation("hotel", 40000, { rooms: 2, occupancyPerRoom: 1 }),
      accommodation("inn", 30000, { rooms: 2, occupancyPerRoom: 1, taxesIncluded: false, extraFeesMinor: 5000 }),
    ],
  });
  assert.equal(details.evaluatedCount, 4);
  const best = details.candidates[0];
  assert.equal(best.nights, 2);
  assert.equal(best.rooms, 2);
  assert.equal(best.totalMinor, 215000);
  assert.equal(best.remainingMinor, 35000);
  assert.equal(best.feasibility, "estimated_within_budget");
  assert.equal(line(best, "accommodation").amountMinor, 125000);
  assert.equal(details.baselineId, "transport=user:fast;stay=user:hotel");
  assert.equal(details.savingsMinor, 75000);
  assert.equal(details.tradeOffs.length, 2);
});

test("invalid inputs fail validation and incompatible dates, preferences, currencies or capacities are rejected", () => {
  const options = {
    journeyDirection: "one_way",
    transport: [
      transport("usd", 1000, { price: money(1000, "party", "USD") }),
      transport("flight", 1000, { mode: "FLIGHT" }),
      transport("wrong_day", 1000, { departureDate: endDate }),
      transport("right", 1000),
    ],
    accommodation: [
      accommodation("small", 1000, { occupancyPerRoom: 1, style: "Hotel" }),
      accommodation("other_style", 1000, { style: "Dorm" }),
      accommodation("other_dates", 1000, { checkOut: "2030-01-06", style: "Hotel" }),
      accommodation("right", 1000, { style: "Hotel" }),
    ],
  };
  assert.ok(budgetToolInputSchema.validate(trip(options, { currency: "ZZZ" })).error);
  const details = getBudget(trip(options, { accommodationStyle: "Hotel" }), { now }).data.details;
  assert.deepEqual(details.rejected.map(({ code }) => code).sort(), [
    "accommodation_style_mismatch", "currency_mismatch", "insufficient_room_capacity",
    "stay_dates_mismatch", "transport_mode_mismatch", "travel_dates_mismatch",
  ]);
  assert.equal(details.recommendationId, "transport=user:right;stay=user:right");
  assert.equal(details.coverage, "partial");
  assert.equal(details.candidates[0].feasibility, "unknown");
});

test("direction and traveller count remain unknown when absent, and road routes do not price transit", () => {
  const unknown = getBudget(trip({
    driving: assumptions, transport: [transport("rail", 1500)],
    accommodation: [accommodation("inn", 9000)],
  }, { travellerCount: undefined, transportModes: ["TRANSIT"] }), { now, mapsResult: mapResult(route("road", 200000)) }).data.details;
  assert.equal(unknown.travellerCount, null);
  assert.equal(unknown.candidates[0].knownSubtotalMinor, null);
  assert.deepEqual(unknown.rejected.map(({ code }) => code), ["journey_direction_mismatch", "traveller_count_required"]);
  const priced = result({ journeyDirection: "return", lodgingNotNeeded: true, expenses: commonExpenses,
    transport: [transport("return", 1200, { direction: "return", returnDate: endDate, price: money(1200, "per_journey") })],
  }).candidates[0];
  assert.equal(line(priced, "intercity_transport").amountMinor, 2400);
});

test("only fresh trusted quotes are usable and admission-only coverage cannot double count an activity total", () => {
  const quote = { source, availability: "available", environment: "live", validUntil: "2030-01-01T13:00:00.000Z" };
  const quotes = {
    transport: [
      { ...transport("fresh", 10000), ...quote },
      { ...transport("expired", 1), ...quote, validUntil: "2030-01-01T10:00:00.000Z" },
      { ...transport("stale", 1), ...quote, source: { ...source, collectedAt: "2029-12-30T10:00:00.000Z" } },
      { ...transport("unavailable", 1), ...quote, availability: "unavailable" },
    ],
    admissions: [{ ...quote, eventId: "event", date: startDate, price: money(4000) }],
  };
  const options = { journeyDirection: "one_way", lodgingNotNeeded: true, eventIds: ["event"], transport: [transport("public", 20000)] };
  const details = result(options, { quotes });
  assert.equal(details.rejected.length, 3);
  const candidate = details.candidates[0];
  assert.equal(candidate.transportId, "quote:fresh");
  assert.equal(line(candidate, "intercity_transport").priceType, "provider_quote");
  assert.equal(line(candidate, "intercity_transport").evidence[0].validUntil, quote.validUntil);
  assert.equal(line(details.candidates[1], "intercity_transport").priceType, "user_provided");
  assert.equal(line(candidate, "activities").amountMinor, 4000);
  assert.equal(line(candidate, "activities").complete, false);
  const withoutDuplicate = result({ ...options, expenses: [expense("activities", 7000)] }, { quotes }).candidates[0];
  assert.equal(line(withoutDuplicate, "activities").amountMinor, 7000);
  assert.throws(() => result(options, { quotes: { transport: [{ ...quotes.transport[0], environment: "test" }] } }));
});

test("enumeration and returned shortlist stay bounded with deterministic ties", () => {
  const modes = { journeyDirection: "one_way", driving: assumptions,
    transport: Array.from({ length: 8 }, (_, i) => transport("user_" + i, 100)),
    accommodation: Array.from({ length: 8 }, (_, i) => accommodation("stay_" + i, 100)),
  };
  const quote = { source, availability: "available", environment: "live" };
  const args = {
    mapsResult: mapResult(...Array.from({ length: 9 }, (_, i) => route("route_" + i, 10000))),
    quotes: {
      transport: Array.from({ length: 8 }, (_, i) => ({ ...transport("verified_" + i, 100), ...quote })),
      accommodation: Array.from({ length: 8 }, (_, i) => ({ ...accommodation("verified_" + i, 100), ...quote })),
    },
  };
  const details = result(modes, args);
  assert.equal(details.evaluatedCount, 320);
  assert.equal(details.candidates.length, 8);
  assert.equal(details.recommendationId, result({ ...modes, transport: [...modes.transport].reverse() }, args).recommendationId);
  assert.ok(details.candidates.some(({ id }) => id === details.baselineId));
});

test("MCP rejects forged provider claims and accepts only caller-supplied price evidence", async (t) => {
  const [transportLink, incoming] = InMemoryTransport.createLinkedPair();
  const server = serveStdio(() => createTravelServer(), { transport: incoming });
  t.after(() => server.close());
  const client = await connectTravelClient({ transport: transportLink });
  t.after(() => client.close());
  const inputs = trip({ journeyDirection: "one_way", lodgingNotNeeded: true, transport: [transport("user", 10000)] });
  const fake = trip({ ...inputs.budgetOptions, transport: [{ ...inputs.budgetOptions.transport[0], source, environment: "live" }] });
  await assert.rejects(client.callTool("optimise_budget", fake), { code: "tool_error" });
  const { result: checked } = await client.callTool("optimise_budget", inputs);
  assert.equal(checked.status, "partial");
  assert.equal(line(checked.data.details.candidates[0], "intercity_transport").priceType, "user_provided");
});

test("MCP returns partial costs with an unknown transport mode and journey direction", async (t) => {
  const [transportLink, incoming] = InMemoryTransport.createLinkedPair();
  const server = serveStdio(() => createTravelServer(), { transport: incoming });
  t.after(() => server.close());
  const client = await connectTravelClient({ transport: transportLink });
  t.after(() => client.close());
  await client.listTools();
  const { result: budget } = await client.callTool("optimise_budget", trip({ expenses: [expense("food", 80000)] }));
  assert.equal(budget.status, "partial");
  const [candidate] = budget.data.details.candidates;
  assert.equal(candidate.transportMode, null);
  assert.equal(candidate.direction, null);
  assert.equal(candidate.knownSubtotalMinor, 80000);
  assert.equal(candidate.totalMinor, null);
  assert.equal(candidate.feasibility, "unknown");
});

function plannerFixture(t) {
  setEnv(t, {
    JWT_SECRET: signingFixture, OPENWEATHER_API_KEY: "weather-fixture-only", GOOGLE_MAPS_API_KEY: "maps-fixture-only",
    TICKETMASTER_API_KEY: "events-fixture-only", TRIP_PLANNER_EXECUTION: "mcp", PROVIDER_TIMEOUT_MS: 6000, RATE_LIMIT_PROVIDER_MAX: 20,
  });
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const get = t.mock.method(axios, "get", async (url) => {
    if (url.endsWith("/forecast/daily")) return { data: { list: [{
      dt: Date.parse(tomorrow + "T12:00:00Z") / 1000, temp: { min: 8, max: 18 }, weather: [{ description: "Fixture" }],
    }] } };
    assert.ok(url.endsWith("/events.json"), "Unexpected provider call");
    return { data: { _embedded: { events: [{ name: "Fixture event", dates: { start: { localDate: tomorrow } } }] } } };
  });
  const maps = t.mock.method(axios, "post", async (url) => {
    assert.ok(url.endsWith(":computeRoutes"));
    return { data: { routes: [{ distanceMeters: 160000, duration: "8000s" }, { distanceMeters: 100000, duration: "5300s" }] } };
  });
  const plan = {
    ...trip({ journeyDirection: "one_way", driving: assumptions, lodgingNotNeeded: true, expenses: commonExpenses }),
    startDate: tomorrow, endDate: tomorrow, origin: "Fixture A",
    destination: { name: "Fixture B", coordinates: { latitude: 0, longitude: 0 } },
  };
  return { plan, get, maps };
}

function scrubTimestamps(value) {
  return JSON.parse(JSON.stringify(value, (key, data) => ["collectedAt", "createdAt"].includes(key) ? undefined : data));
}

test("authenticated MCP planning invokes Budget fourth against trusted Maps data, with direct-mode parity", async (t) => {
  const { plan, get, maps } = plannerFixture(t);
  process.env.RATE_LIMIT_PROVIDER_MAX = "1";
  const charges = new Map();
  const base = await listen(t, createApp({ rateStore: async ({ key }) => {
    const next = (charges.get(key) ?? 0) + 1;
    charges.set(key, next);
    return next;
  } }));
  assert.equal((await post(base, "/trip/plan", plan)).status, 401);
  const response = await post(base, "/trip/plan", plan, bearer());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("X-Trip-Mcp-Protocol"), "2026-07-28");
  assert.equal(response.headers.get("X-Trip-Mcp-Invocations"), "4");
  const { tripPlan } = await response.json();
  assert.equal(tripPlan.estimatedCost, 1920);
  assert.equal(tripPlan.budget.data.total.amountMinor, 100000);
  assert.equal(tripPlan.budget.data.details.savingsMinor, 30000);
  assert.equal(get.mock.callCount(), 2);
  assert.equal(maps.mock.callCount(), 1);
  assert.deepEqual([...charges.values()], [1]);
  assert.equal((await post(base, "/trip/plan", plan, bearer())).status, 429);
  assert.equal(maps.mock.callCount(), 1);

  process.env.TRIP_PLANNER_EXECUTION = "direct";
  const direct = await post(base, "/trip/plan", plan, bearer(userB));
  assert.equal(direct.status, 200);
  assert.equal(direct.headers.get("X-Trip-Mcp-Invocations"), "0");
  assert.deepEqual(scrubTimestamps((await direct.json()).tripPlan), scrubTimestamps(tripPlan));
});

test("private planning trace records the sequential Budget call and isolates its failure from travel results", async (t) => {
  const { plan, maps } = plannerFixture(t);
  const context = await planTripContext(plan, {
    ownerId: userA,
    budgetAgent: (_input, { mapsResult }) => {
      assert.equal(mapsResult.status, "success");
      assert.equal(mapsResult.data.alternatives.length, 2);
      throw new Error("private budget diagnostic");
    },
  });
  assert.equal(context.execution.invokedTools.at(-1), "optimise_budget");
  assert.equal(context.execution.calls.at(-1).mcpInvoked, true);
  assert.ok(context.execution.calls.slice(0, -1).every((call) =>
    Date.parse(call.completedAt) <= Date.parse(context.execution.calls.at(-1).startedAt)));
  assert.equal(context.results.budget.status, "failure");
  assert.equal(context.results.maps.status, "success");
  assert.equal(context.results.events.status, "success");
  assert.equal(maps.mock.callCount(), 1);
  assert.equal(context.execution.closed, true);
  assert.doesNotMatch(JSON.stringify(context), /private budget diagnostic/);
});

test("a disconnected budget calculation observes the shared planning abort signal", async (t) => {
  const { plan } = plannerFixture(t);
  const abort = new AbortController();
  const { promise: entered, resolve: enter } = Promise.withResolvers();
  let observed = false;
  const pending = planTripContext(plan, {
    ownerId: userA, signal: abort.signal,
    budgetAgent: (_input, { signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => { observed = true; reject(signal.reason); }, { once: true });
      enter();
    }),
  });
  await entered;
  abort.abort();
  const context = await pending;
  assert.equal(observed, true);
  assert.equal(context.results.budget.reason.code, "provider_timeout");
  assert.equal(context.results.maps.status, "success");
  assert.equal(context.execution.closed, true);
});
